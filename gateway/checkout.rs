//! Stripe Checkout is opt-in per deployment and project. The return URL is
//! for navigation only. Balance changes require an authenticated notification
//! or an authenticated server-to-server lookup, and are committed exactly once.
use crate::{
    auth, commerce,
    config::{Config, var},
    crypto::same,
    db::{Store, now},
    error::{Error, Result, text},
    money::MAX,
    server::App,
};
use axum::{
    Json,
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use hmac::{Hmac, Mac};
use rusqlite::params;
use serde_json::{Value as V, json};
use sha2::Sha256;
use std::time::Duration;
use zeroize::Zeroizing;
const API: &str = "https://api.stripe.com/v1/checkout/sessions";
const CENT: i64 = 10_000_000;

pub struct Payment {
    mode: &'static str,
    key: Zeroizing<String>,
    secret: Zeroizing<String>,
    origin: String,
}
pub fn mode(app: &App) -> Option<&'static str> {
    app.checkout.as_ref().map(|p| p.mode)
}
fn unavailable() -> Error {
    Error::new(
        502,
        "checkout_unavailable",
        "暂时未能取得支付状态，请在充值记录中核对原订单，避免重复支付",
    )
}
fn invalid() -> Error {
    Error::new(400, "invalid_notification", "支付通知格式、签名或时间无效")
}
fn mismatch() -> Error {
    Error::new(409, "checkout_mismatch", "凭据与订单不符，未变更余额")
}
fn environment() -> Error {
    Error::new(
        409,
        "wrong_environment",
        "支付环境已变化，请刷新设置或核对原订单",
    )
}
fn final_status(status: &str) -> bool {
    matches!(status, "test" | "settled" | "expired")
}
fn method(mode: &str) -> &'static str {
    if mode == "live" { "stripe" } else { "test" }
}
fn session_id(id: &str, mode: &str) -> bool {
    id.strip_prefix(&format!("cs_{mode}_")).is_some_and(|tail| {
        (8..=240).contains(&tail.len())
            && tail.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}
fn portal(url: &str) -> bool {
    !url.chars().any(char::is_control)
        && !url.contains('\\')
        && url::Url::parse(url).is_ok_and(|u| {
            u.origin().ascii_serialization() == "https://checkout.stripe.com"
                && u.username().is_empty()
                && u.password().is_none()
        })
}
impl Payment {
    pub fn configure(cfg: &Config) -> anyhow::Result<Option<Self>> {
        let raw = var("NICEAPI_STRIPE_MODE");
        let key = Zeroizing::new(var("NICEAPI_STRIPE_KEY").unwrap_or_default());
        let secret = Zeroizing::new(var("NICEAPI_STRIPE_WEBHOOK_SECRET").unwrap_or_default());
        if raw.is_none() && key.is_empty() && secret.is_empty() {
            return Ok(None);
        }
        anyhow::ensure!(!cfg.demo, "演示环境禁止启用外部支付");
        let origin = cfg
            .origin
            .clone()
            .filter(|s| s.starts_with("https://"))
            .ok_or_else(|| anyhow::anyhow!("Stripe 需要 HTTPS 的 NICEAPI_ORIGIN"))?;
        let mode = match raw.as_deref() {
            Some("live") => "live",
            Some("test") => "test",
            _ => anyhow::bail!("请明确指定 NICEAPI_STRIPE_MODE 为 test 或 live"),
        };
        let allowed = |v: &str| {
            v.len() <= 512
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        };
        anyhow::ensure!(
            key.starts_with(&format!("sk_{mode}_")) && key.len() > 20 && allowed(&key),
            "Stripe 服务端密钥缺失或与环境不符"
        );
        anyhow::ensure!(
            secret.starts_with("whsec_") && secret.len() >= 22 && allowed(&secret),
            "Stripe Webhook 签名密钥格式不正确"
        );
        Ok(Some(Self {
            mode,
            key,
            secret,
            origin,
        }))
    }
    async fn request(&self, app: &App, o: &V, admin: bool) -> Result<V> {
        let client = app.net.public_client();
        let id = text(o, "id", 128)?;
        let request = if let Some(remote) = o["remote"].as_str() {
            if !session_id(remote, self.mode) {
                return Err(mismatch());
            }
            client.get(format!("{API}/{remote}"))
        } else {
            let path = if admin { "admin" } else { "work" };
            let back = format!("{}/#/{path}/wallet/{id}", self.origin);
            let cents = (o["amount"].as_i64().ok_or_else(mismatch)? / CENT).to_string();
            let body = url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs([
                    ("mode", "payment"),
                    ("payment_method_types[0]", "card"),
                    ("client_reference_id", id),
                    ("metadata[niceapi_order]", id),
                    ("line_items[0][price_data][currency]", "usd"),
                    ("line_items[0][price_data][unit_amount]", &cents),
                    ("line_items[0][quantity]", "1"),
                    (
                        "line_items[0][price_data][product_data][name]",
                        "NiceAPI project credits",
                    ),
                    ("success_url", &back),
                    ("cancel_url", &back),
                ])
                .finish();
            client
                .post(API)
                .header("idempotency-key", format!("niceapi-{id}"))
                .header("content-type", "application/x-www-form-urlencoded")
                .body(body)
        };
        let mut r = request
            .bearer_auth(self.key.as_str())
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(|_| unavailable())?;
        if !r.status().is_success() {
            return Err(unavailable());
        }
        let mut buf = Vec::new();
        while let Some(chunk) = r.chunk().await.map_err(|_| unavailable())? {
            if buf.len() + chunk.len() > 512 * 1024 {
                return Err(unavailable());
            }
            buf.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&buf).map_err(|_| unavailable())
    }
}
fn signed(secret: &str, header: &str, raw: &[u8], stamp: i64) -> Result<V> {
    let mut fields = header
        .split(',')
        .map(str::trim)
        .filter_map(|f| f.strip_prefix("t="));
    let ts = fields
        .next()
        .filter(|s| s.len() <= 12 && s.bytes().all(|n| n.is_ascii_digit()))
        .ok_or_else(invalid)?;
    if fields.next().is_some() || stamp.abs_diff(ts.parse::<i64>().map_err(|_| invalid())?) > 300 {
        return Err(invalid());
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| invalid())?;
    mac.update(ts.as_bytes());
    mac.update(b".");
    mac.update(raw);
    let tag = format!("{:x}", mac.finalize().into_bytes());
    let mut ok = false;
    for value in header
        .split(',')
        .map(str::trim)
        .filter_map(|v| v.strip_prefix("v1="))
        .filter(|v| v.len() == 64)
    {
        ok |= same(&tag, &value.to_ascii_lowercase())
    }
    if !ok {
        return Err(invalid());
    }
    serde_json::from_slice::<V>(raw)
        .ok()
        .filter(V::is_object)
        .ok_or_else(invalid)
}
fn receipt(db: &Store, o: &V, status: &str, reason: &str) -> Result<V> {
    let id = text(o, "id", 128)?;
    db.execute(
        "UPDATE deposits SET status=?,decision=?,updated=? WHERE id=?",
        params![status, reason, now(), id],
    )?;
    db.audit(
        "checkout",
        &format!("checkout.{status}"),
        id,
        json!({"project":o["project"]}),
    )?;
    Ok(json!({"id":id,"status":status}))
}
fn apply(
    db: &Store,
    mode: &str,
    id: &str,
    s: &V,
    failed: bool,
    review: Option<&crate::backup::PaymentReview>,
) -> Result<V> {
    let o = db.one("SELECT * FROM deposits WHERE id=?", [id])?;
    if o["method"] != method(mode) {
        return Err(environment());
    }
    let remote = s["id"]
        .as_str()
        .filter(|s| session_id(s, mode))
        .ok_or_else(mismatch)?;
    let cents = s["amount_total"]
        .as_i64()
        .and_then(|v| v.checked_mul(CENT))
        .ok_or_else(mismatch)?;
    if s["livemode"] != (mode == "live")
        || s["mode"] != "payment"
        || s["client_reference_id"] != id
        || s["metadata"]["niceapi_order"] != id
        || (!o["remote"].is_null() && o["remote"] != remote)
        || s["currency"] != "usd"
        || o["amount"] != cents
        || cents <= 0
    {
        return Err(mismatch());
    }
    if final_status(text(&o, "status", 32)?) {
        return Ok(json!({"id":id,"status":o["status"]}));
    }
    if o["remote"].is_null() {
        if db.exists("SELECT 1 FROM deposits WHERE remote=?", [remote])? {
            return Err(mismatch());
        }
        db.execute(
            "UPDATE deposits SET remote=?,updated=? WHERE id=?",
            params![remote, now(), id],
        )?;
    }
    if s["status"] == "complete" && s["payment_status"] == "paid" {
        if mode == "test" {
            return receipt(db, &o, "test", "测试支付完成，余额不变");
        }
        let p = text(&o, "project", 128)?;
        if !db.exists("SELECT 1 FROM wallets w JOIN project_rules r ON r.project=w.project JOIN projects p ON p.id=w.project WHERE w.project=? AND p.enabled=1 AND r.prepaid=1 AND (r.expires IS NULL OR r.expires>?) AND w.balance<=?",params![p,now(),MAX-cents])?{
            if o["status"]=="review"{return Ok(json!({"id":id,"status":"review"}))}
            return receipt(db,&o,"review","已支付，项目已停用、已过期或余额超限，请管理员核对")
        }
        if !crate::backup::PaymentReview::can_credit(db, &o, review)? {
            return receipt(
                db,
                &o,
                "review",
                "收到支付成功通知，等待管理员复核旧站流水后入账。",
            );
        }
        commerce::post(db, "checkout", p, "deposit", cents, id, "Stripe 充值")?;
        return receipt(db, &o, "settled", "");
    }
    if o["status"] == "review" {
        if review.is_some() && s["status"] == "expired" {
            return receipt(db, &o, "expired", "已核对原支付页，支付已失效");
        }
        return Ok(json!({"id":id,"status":"review"}));
    }
    if s["status"] == "expired" || failed {
        return receipt(db, &o, "expired", "支付已失效");
    }
    let mut v = json!({"id":id,"status":"checkout"});
    if s["status"] == "open" && s["url"].as_str().is_some_and(portal) {
        v["url"] = s["url"].clone()
    }
    Ok(v)
}
fn event(db: &Store, mode: &str, e: &V) -> Result<()> {
    let kind = e["type"].as_str().ok_or_else(invalid)?;
    if !matches!(
        kind,
        "checkout.session.completed"
            | "checkout.session.expired"
            | "checkout.session.async_payment_succeeded"
            | "checkout.session.async_payment_failed"
    ) {
        return Ok(());
    }
    let s = &e["data"]["object"];
    let Some(id) = s["metadata"]["niceapi_order"]
        .as_str()
        .filter(|v| v.starts_with("nco_") && v.len() <= 128)
    else {
        return Ok(());
    };
    if !db.exists("SELECT 1 FROM deposits WHERE id=?", [id])? {
        return Ok(());
    }
    if !e["livemode"].is_null() && e["livemode"] != (mode == "live") {
        return Err(environment());
    }
    apply(
        db,
        mode,
        id,
        s,
        kind == "checkout.session.async_payment_failed",
        None,
    )?;
    Ok(())
}
pub async fn notify(app: &App, header: &str, raw: Bytes) -> Result<Response> {
    let p = app.checkout.as_ref().ok_or_else(Error::missing)?;
    let event_body = signed(p.secret.as_str(), header, &raw, now() / 1000)?;
    let mode = p.mode;
    app.db.write(move |db| event(db, mode, &event_body)).await?;
    Ok(Json(json!({"received":true})).into_response())
}
pub async fn resolve(app: App, key: String, csrf: String, d: V, start: bool) -> Result<V> {
    let provider = app.checkout.as_ref().ok_or_else(Error::missing)?;
    let mode = provider.mode;
    let (order, admin, own, review) = app
        .db
        .write(move |db| {
            let s = auth::require(db, &key, Some(&csrf))?;
            s.edit()?;
            let id = if start {
                if d["provider"] != mode {
                    return Err(environment());
                }
                commerce::deposit(db, &s, &d, Some(mode))?["id"].clone()
            } else {
                json!(text(&d, "id", 128)?)
            };
            let mut o = db
                .find("SELECT * FROM deposits WHERE id=?", [id.as_str()])?
                .ok_or_else(Error::forbidden)?;
            let p = text(&o, "project", 128)?;
            let own = o["applicant"] == s.id;
            if !s.is_admin() && (!own || s.project() != p) {
                return Err(Error::forbidden());
            }
            if o["method"] != method(mode) {
                return Err(environment());
            }
            let review = crate::backup::PaymentReview::prepare(db, &s, &o, &d, start)?;
            if review.is_some() && o["remote"].is_null() {
                let checkout = text(&d, "checkout", 250)?;
                if !session_id(checkout, mode) {
                    return Err(mismatch());
                }
                // This untrusted lookup is never persisted until the returned
                // session matches the order id, both metadata fields and price.
                o["remote"] = json!(checkout);
            }
            if o["remote"].is_null() && !final_status(text(&o, "status", 32)?) {
                let p = text(&o, "project", 128)?;
                if !own {
                    return Err(Error::new(
                        409,
                        "manual_review",
                        "支付页尚未生成，请由申请人核对",
                    ));
                }
                if o["created"]
                    .as_i64()
                    .is_none_or(|t| t < now() - 23 * 3600000)
                {
                    return Err(Error::new(
                        409,
                        "manual_review",
                        "已超过重试期限，请联系管理员核对原订单",
                    ));
                }
                let policy = commerce::policy(db, p)?;
                if policy["provider"] != mode || policy["checkout"] != true {
                    return Err(environment());
                }
                commerce::usable(db, p)?;
            }
            Ok((o, s.is_admin(), own, review))
        })
        .await?;
    if final_status(text(&order, "status", 32)?) {
        return Ok(json!({"id":order["id"],"status":order["status"]}));
    }
    let response = provider.request(&app, &order, admin).await?;
    if !order["remote"].is_null() && order["remote"] != response["id"] {
        return Err(mismatch());
    }
    app.db
        .write(move |db| {
            let mut v = apply(
                db,
                mode,
                text(&order, "id", 128)?,
                &response,
                false,
                review.as_ref(),
            )?;
            if !own {
                v.as_object_mut().ok_or_else(Error::internal)?.remove("url");
            }
            Ok(v)
        })
        .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_signed_bytes_and_fresh_time() {
        let raw = br#"{"type": "example"}"#;
        let mut mac = Hmac::<Sha256>::new_from_slice(b"local test material").unwrap();
        mac.update(b"1710000012.");
        mac.update(raw);
        let sig = format!("t=1710000012,v0=old,v1={:x}", mac.finalize().into_bytes());
        assert!(signed("local test material", &sig, raw, 1710000012).is_ok());
        assert!(signed("local test material", &sig, b"{}", 1710000012).is_err());
        assert!(signed("local test material", &sig, raw, 1710000313).is_err());
        assert!(!portal("https://example.com/checkout"));
        assert!(portal("https://checkout.stripe.com/c/pay/example"));
    }
    #[test]
    fn verified_notifications_only_credit_live_once() {
        let db = Store::demo("UTC").unwrap();
        db.execute_batch("INSERT INTO project_rules(project,models,rpm,parallel,prepaid) VALUES('default','[]',0,0,1);
            INSERT INTO wallets(project) VALUES('default');
            INSERT INTO users VALUES('uid','guest','none','member','default',1,1);").unwrap();
        for mode in ["test", "live"] {
            let id = format!("nco_{mode}");
            db.execute("INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note) VALUES(?1,'default','uid',?1,1,1,5500000000,?2,'checkout','')",params![id,method(mode)]).unwrap();
            let mut e = json!({"type":"checkout.session.completed","data":{"object":{"id":format!("cs_{mode}_testcase20"),"client_reference_id":id,"livemode":mode=="live","mode":"payment","currency":"usd","status":"complete","payment_status":"paid","amount_total":505,"metadata":{"niceapi_order":id}}}});
            assert!(db.tx(|db| event(db, mode, &e)).is_err());
            e["data"]["object"]["amount_total"] = json!(550);
            if mode == "live" {
                db.execute("UPDATE projects SET enabled=0", []).unwrap();
                db.tx(|db| event(db, mode, &e)).unwrap();
                assert_eq!(
                    db.scalar("SELECT count(*) FROM deposits WHERE status='review'", [])
                        .unwrap(),
                    1
                );
                db.execute("UPDATE projects SET enabled=1", []).unwrap();
            }
            for _ in 0..2 {
                db.tx(|db| event(db, mode, &e)).unwrap();
            }
            assert_eq!(
                db.scalar("SELECT balance FROM wallets", []).unwrap(),
                if mode == "test" { 0 } else { 5500000000 }
            );
        }
        assert_eq!(db.scalar("SELECT count(*) FROM movements", []).unwrap(), 1);
    }

    #[test]
    fn restored_payment_needs_a_live_operator_and_matching_amount_then_settles_once() {
        use crate::backup::PaymentReview;
        let db = Store::demo("UTC").unwrap();
        db.execute_batch("INSERT INTO project_rules(project,models,rpm,parallel,prepaid) VALUES('default','[]',0,0,1);
              INSERT INTO wallets(project) VALUES('default');
              INSERT INTO users VALUES('u1','owner','none','admin','default',1,1);
              INSERT INTO deposits(id,project,applicant,intent,created,updated,amount,method,status,note)
                VALUES('nco_hold','default','u1','test',1,1,5500000000,'stripe','review','');
              INSERT INTO config VALUES ('backup:payment:nco_hold',json_object('status','checkout','project','default','amount',5500000000,'method','stripe'));").unwrap();
        let hash = "b".repeat(64);
        let login = |key: &str| {
            db.execute(
                "INSERT INTO sessions VALUES(?,'u1','csrf',?)",
                params![key, now() + 60_000],
            )
            .unwrap()
        };
        login(&hash);
        let actor = auth::require(&db, &hash, Some("csrf")).unwrap();
        let payment = json!({"id":"cs_live_local8888","client_reference_id":"nco_hold","livemode":true,"mode":"payment","currency":"usd","status":"complete","payment_status":"paid","amount_total":550,"metadata":{"niceapi_order":"nco_hold"}});
        let settle = |operator: Option<&PaymentReview>| {
            db.tx(|db| apply(db, "live", "nco_hold", &payment, false, operator))
        };
        assert_eq!(settle(None).unwrap()["status"], "review");
        let o = db
            .one("SELECT * FROM deposits WHERE id='nco_hold'", [])
            .unwrap();
        let wrong = json!({"confirmRecovery":true,"expected":1});
        assert!(PaymentReview::prepare(&db, &actor, &o, &wrong, false).is_err());
        let confirm = json!({"confirmRecovery":true,"expected":5500000000_i64});
        assert!(PaymentReview::prepare(&db, &actor, &o, &confirm, true).is_err());
        let review = PaymentReview::prepare(&db, &actor, &o, &confirm, false)
            .unwrap()
            .unwrap();
        db.execute("DELETE FROM sessions", []).unwrap();
        assert!(settle(Some(&review)).is_err());
        assert_eq!(db.scalar("SELECT balance FROM wallets", []).unwrap(), 0);
        let fresh = "d".repeat(64);
        login(&fresh);
        let actor = auth::require(&db, &fresh, Some("csrf")).unwrap();
        let review = PaymentReview::prepare(&db, &actor, &o, &confirm, false)
            .unwrap()
            .unwrap();
        for _ in 0..2 {
            assert_eq!(settle(Some(&review)).unwrap()["status"], "settled");
        }
        assert_eq!(db.scalar("SELECT count(*) FROM movements", []).unwrap(), 1);
        assert_eq!(
            db.scalar("SELECT balance FROM wallets", []).unwrap(),
            5_500_000_000
        );
        assert_eq!(
            db.scalar(
                "SELECT count(*) FROM audit WHERE action='backup.payment.approve'",
                []
            )
            .unwrap(),
            1
        );
    }
}
