//! EPay v2 hosted payment. Only a verified platform notification or an
//! authenticated, signed query can advance a checkout to a credit.
use crate::{
    auth::{self, Session},
    catalog::revision,
    commerce,
    config::{Config, var},
    crypto::{self, sha},
    db::{Store, now},
    error::{Error, Result, choice, flag, number, text},
    money::{self, MAX},
    network::{self, Network},
    server::App,
};
use axum::response::{IntoResponse, Response};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{
    rand::SystemRandom,
    signature::{self, KeyPair, RsaKeyPair},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{collections::BTreeMap, time::Duration};
use url::form_urlencoded;
use zeroize::Zeroizing;

#[path = "finance_epay_orders.rs"]
mod orders;
pub use orders::{catalog, manage};
type Fields = BTreeMap<String, String>;
pub struct Payment {
    origin: String,
    gateway: String,
    pid: String,
    mode: String,
    merchant: RsaKeyPair,
    platform: Vec<u8>,
    account: String,
}
fn mismatch() -> Error {
    Error::new(
        409,
        "epay_mismatch",
        "支付凭据与原订单不符，请核对商户、金额和支付方式",
    )
}
fn invalid() -> Error {
    Error::new(400, "epay_invalid", "支付凭据无效或已过期")
}
fn unavailable() -> Error {
    Error::new(
        502,
        "epay_unavailable",
        "支付平台暂未返回可核实的结果，请保留原订单稍后同步，勿重复支付",
    )
}
fn der(s: &str) -> anyhow::Result<Zeroizing<Vec<u8>>> {
    let content = Zeroizing::new(
        s.lines()
            .map(str::trim)
            .filter(|l| !l.starts_with("-----"))
            .collect::<String>(),
    );
    STANDARD
        .decode(content.as_bytes())
        .map(Zeroizing::new)
        .map_err(|_| anyhow::anyhow!("易支付密钥请使用 PEM 或 Base64 DER 格式"))
}
fn signable(fields: &Fields) -> String {
    fields
        .iter()
        .filter(|(k, v)| !matches!(k.as_str(), "sign" | "sign_type") && !v.is_empty())
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}
fn encode(fields: &Fields) -> String {
    form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields)
        .finish()
}
fn insert(fields: &mut Fields, k: &str, v: &str) -> Result<()> {
    if fields.len() >= 64
        || k.is_empty()
        || k.len() > 64
        || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        || v.len() > 4096
        || v.contains(['&', '\u{fffd}'])
        || v.chars().any(char::is_control)
        || fields.insert(k.to_string(), v.to_string()).is_some()
    {
        return Err(invalid());
    }
    Ok(())
}
fn parse(query: &str) -> Result<Fields> {
    if query.len() > 16384 {
        return Err(invalid());
    }
    let mut fields = Fields::new();
    for (k, v) in form_urlencoded::parse(query.as_bytes()) {
        insert(&mut fields, &k, &v)?;
    }
    Ok(fields)
}
fn field<'a>(f: &'a Fields, k: &str) -> Result<&'a str> {
    f.get(k)
        .map(String::as_str)
        .filter(|v| !v.is_empty())
        .ok_or_else(invalid)
}
fn cents(s: &str) -> Result<i64> {
    let (yuan, fen) = s.split_once('.').unwrap_or((s, ""));
    if yuan.is_empty()
        || yuan.len() > 8
        || fen.len() > 2
        || !yuan.bytes().chain(fen.bytes()).all(|b| b.is_ascii_digit())
    {
        return Err(mismatch());
    }
    format!("{yuan}{fen:0<2}").parse().map_err(|_| mismatch())
}
fn identifier(s: &str) -> bool {
    (1..=96).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
impl Payment {
    pub fn configure(cfg: &Config, net: &Network) -> anyhow::Result<Option<Self>> {
        let mode = var("NICEAPI_EPAY_MODE").unwrap_or_default();
        let pid = var("NICEAPI_EPAY_PID").unwrap_or_default();
        let gateway = var("NICEAPI_EPAY_ORIGIN").unwrap_or_default();
        let secret = Zeroizing::new(var("NICEAPI_EPAY_PRIVATE_KEY").unwrap_or_default());
        let public = var("NICEAPI_EPAY_PLATFORM_KEY").unwrap_or_default();
        if mode.is_empty()
            && pid.is_empty()
            && gateway.is_empty()
            && secret.is_empty()
            && public.is_empty()
        {
            return Ok(None);
        }
        anyhow::ensure!(
            !cfg.demo && matches!(mode.as_str(), "live" | "test"),
            "易支付须指定 NICEAPI_EPAY_MODE 为 test 或 live，演示模式不可用"
        );
        let origin = cfg
            .origin
            .clone()
            .filter(|v| v.starts_with("https://"))
            .ok_or_else(|| anyhow::anyhow!("易支付需要 HTTPS 的 NICEAPI_ORIGIN"))?;
        let gateway = network::origin(&gateway)?;
        anyhow::ensure!(
            gateway.starts_with("https://") && gateway != origin,
            "请设置独立的 HTTPS 易支付平台地址"
        );
        net.normalize(&gateway)?;
        anyhow::ensure!(
            pid.len() <= 18
                && !pid.is_empty()
                && !pid.starts_with('0')
                && pid.bytes().all(|b| b.is_ascii_digit()),
            "易支付商户号需为正整数"
        );
        let key = der(&secret)?;
        let merchant = RsaKeyPair::from_pkcs8(&key)
            .or_else(|_| RsaKeyPair::from_der(&key))
            .map_err(|_| anyhow::anyhow!("易支付商户私钥无法读取，请使用 RSA PKCS#8 或 PKCS#1"))?;
        let der = der(&public)?;
        let bytes = match spki::SubjectPublicKeyInfoRef::try_from(der.as_slice()) {
            Ok(spki) => spki
                .subject_public_key
                .as_bytes()
                .ok_or_else(|| anyhow::anyhow!("平台公钥格式无效"))?,
            Err(_) => der.as_slice(),
        };
        let pk = pkcs1::RsaPublicKeyRef::try_from(bytes)
            .map_err(|_| anyhow::anyhow!("易支付平台公钥格式无效"))?;
        anyhow::ensure!(
            (256..=1024).contains(&pk.modulus.as_bytes().len())
                && bytes != merchant.public_key().as_ref(),
            "请使用独立的平台 RSA 公钥，至少 2048 位"
        );
        let account = sha(&format!("{gateway}/{pid}/{mode}"));
        Ok(Some(Self {
            origin,
            gateway,
            pid,
            mode,
            merchant,
            platform: bytes.to_vec(),
            account,
        }))
    }
    fn signed(&self, id: &str, details: Option<(&V, bool)>) -> Result<Fields> {
        let mut f = Fields::from([
            ("pid".into(), self.pid.clone()),
            ("out_trade_no".into(), id.into()),
            ("timestamp".into(), (now() / 1000).to_string()),
            ("sign_type".into(), "RSA".into()),
        ]);
        if let Some((o, admin)) = details {
            let cents = o["price"].as_i64().ok_or_else(mismatch)?;
            let area = if admin { "admin" } else { "work" };
            f.insert("type".into(), text(o, "payType", 12)?.into());
            f.insert("name".into(), "NiceAPI 充值".into());
            f.insert(
                "money".into(),
                format!("{}.{:02}", cents / 100, cents % 100),
            );
            f.insert(
                "notify_url".into(),
                format!("{}/webhooks/epay", self.origin),
            );
            f.insert(
                "return_url".into(),
                format!("{}/payments/epay/{area}/{id}", self.origin),
            );
        }
        let mut buf = vec![0; self.merchant.public().modulus_len()];
        self.merchant
            .sign(
                &signature::RSA_PKCS1_SHA256,
                &SystemRandom::new(),
                signable(&f).as_bytes(),
                &mut buf,
            )
            .map_err(|_| Error::internal())?;
        f.insert("sign".into(), STANDARD.encode(buf));
        Ok(f)
    }
    fn verify(&self, f: &Fields) -> Result<()> {
        let ts = field(f, "timestamp")?
            .parse::<i64>()
            .map_err(|_| invalid())?;
        if field(f, "sign_type")? != "RSA"
            || ts.abs_diff(now() / 1000) > 300
            || field(f, "pid")? != self.pid
        {
            return Err(invalid());
        }
        let sig = STANDARD.decode(field(f, "sign")?).map_err(|_| invalid())?;
        signature::UnparsedPublicKey::new(&signature::RSA_PKCS1_2048_8192_SHA256, &self.platform)
            .verify(signable(f).as_bytes(), &sig)
            .map_err(|_| invalid())?;
        if !identifier(field(f, "out_trade_no")?) || !identifier(field(f, "trade_no")?) {
            return Err(invalid());
        }
        Ok(())
    }
    async fn lookup(&self, app: &App, id: &str) -> Result<Fields> {
        let mut response = app
            .net
            .public_client()
            .post(format!("{}/api/pay/query", self.gateway))
            .header("content-type", "application/x-www-form-urlencoded")
            .body(encode(&self.signed(id, None)?))
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|_| unavailable())?;
        if !response.status().is_success() {
            return Err(unavailable());
        }
        let mut buf = vec![];
        while let Some(part) = response.chunk().await.map_err(|_| unavailable())? {
            if part.len() + buf.len() > 65536 {
                return Err(unavailable());
            }
            buf.extend_from_slice(&part);
        }
        let obj: V = serde_json::from_slice(&buf).map_err(|_| unavailable())?;
        let mut f = Fields::new();
        for (k, v) in obj.as_object().ok_or_else(unavailable)? {
            match v {
                V::String(s) => insert(&mut f, k, s)?,
                V::Number(n) => insert(&mut f, k, &n.to_string())?,
                V::Null => (),
                _ => return Err(unavailable()),
            }
        }
        if field(&f, "code")? != "0" {
            return Err(unavailable());
        }
        self.verify(&f)?;
        if field(&f, "out_trade_no")? != id {
            return Err(mismatch());
        }
        Ok(f)
    }
}
pub async fn resolve(app: App, key: String, csrf: String, d: V, start: bool) -> Result<V> {
    let a = app.clone();
    let (order,admin)=app.db.write(move|db|{
        let s=auth::require(db,&key,Some(&csrf))?;
        s.edit()?;
        let provider=a.epay.as_ref().ok_or_else(Error::missing)?;
        let id=if start{orders::create(db,&s,&d,provider)?}else{text(&d,"id",96)?.to_owned()};
        let order=orders::load(db,&id,provider)?;
        let own=order["applicant"]==s.id;
        if (!s.is_admin()&&(!own||order["project"]!=s.project()))||(start&&!own){return Err(Error::forbidden())}
        if !start {
            if order["lastQuery"].as_i64().unwrap_or(0)>now()-5000{return Err(Error::new(429,"epay_wait","请稍后再同步该订单"))}
            db.execute("UPDATE config SET value=json_set(value,'$.lastQuery',?) WHERE key='epay:order:'||?",params![now(),id])?;
        }
        Ok((order,s.is_admin()))
    }).await?;
    let provider = app.epay.as_ref().ok_or_else(Error::missing)?;
    let id = text(&order, "id", 96)?;
    if start {
        let mut out = json!({"id":id,"status":order["status"]});
        if order["status"] == "checkout"
            && order["created"]
                .as_i64()
                .is_some_and(|v| v > now() - 900000)
        {
            let fields = provider.signed(id, Some((&order, admin)))?;
            out["url"] = json!(format!(
                "{}/api/pay/submit?{}",
                provider.gateway,
                encode(&fields)
            ));
        }
        return Ok(out);
    }
    let fields = provider.lookup(&app, id).await?;
    let a = app.clone();
    app.db
        .write(move |db| {
            orders::apply(
                db,
                a.epay.as_ref().ok_or_else(Error::missing)?,
                &fields,
                false,
            )
        })
        .await
}
pub async fn notify(app: &App, query: &str) -> Result<Response> {
    let f = parse(query)?;
    let provider = app.epay.as_ref().ok_or_else(Error::missing)?;
    provider.verify(&f)?;
    if field(&f, "trade_status")? != "TRADE_SUCCESS" {
        return Err(invalid());
    }
    let a = app.clone();
    app.db
        .write(move |db| orders::apply(db, a.epay.as_ref().ok_or_else(Error::missing)?, &f, true))
        .await?;
    Ok("success".into_response())
}
pub fn back(path: &str) -> Result<Response> {
    let (area, id) = path.split_once('/').ok_or_else(Error::missing)?;
    let route = match area {
        "admin" => "admin/finance",
        "work" => "work/wallet",
        _ => return Err(Error::missing()),
    };
    if !identifier(id) || !id.starts_with("nep") {
        return Err(Error::missing());
    }
    Ok(axum::response::Redirect::to(&format!("/#/{route}/{id}")).into_response())
}
