//! Opt-in Creem one-time hosted checkouts. Treat redirects as navigation
//! only. Trust a verified notification or a server-side checkout lookup.
use crate::{
    auth::{self, Session},
    config::{Config, var},
    db::Store,
    error::{Error, Result, text},
    server::App,
};
use axum::{
    Json,
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use serde_json::{Value as V, json};
use std::time::Duration;
use zeroize::Zeroizing;

#[cfg(test)]
#[path = "finance_creem_tests.rs"]
mod tests;

#[path = "finance_creem_events.rs"]
mod events;
#[path = "finance_creem_orders.rs"]
mod orders;

pub struct Payment {
    mode: &'static str,
    key: Zeroizing<String>,
    secret: Zeroizing<String>,
    origin: String,
}
fn environment() -> Error {
    Error::new(
        409,
        "creem_environment",
        "Creem 支付环境或充值档位已变更，请刷新核对",
    )
}
fn unavailable() -> Error {
    Error::new(
        502,
        "creem_unavailable",
        "暂时无法确认支付状态，请先在充值记录中核对原订单，避免重复支付",
    )
}
fn mismatch() -> Error {
    Error::new(409, "creem_mismatch", "Creem 凭据与订单不符，未变更余额")
}
fn method(mode: &str) -> &'static str {
    if mode == "live" {
        "creem"
    } else {
        "creem_test"
    }
}
fn matches_mode(mode: &str, actual: &V) -> bool {
    matches!(
        (mode, actual.as_str()),
        ("live", Some("prod")) | ("test", Some("test" | "sandbox"))
    )
}
fn identifier(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 128
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn product_id(key: &str) -> bool {
    identifier(key) && key.starts_with("prod_") && key.len() > 5
}
fn checkout_id(key: &str) -> bool {
    identifier(key) && (key.starts_with("ch_") || key.starts_with("chk_")) && key.len() > 4
}
fn portal(raw: &str) -> bool {
    if raw.len() > 4096
        || !raw.starts_with("https://")
        || raw.contains('\\')
        || raw.contains(char::is_whitespace)
    {
        return false;
    }
    let Ok(url) = url::Url::parse(raw) else {
        return false;
    };
    if !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let path = url.path();
    let path = path
        .strip_prefix("/test/")
        .unwrap_or_else(|| path.trim_start_matches('/'));
    let route = path
        .strip_prefix("checkout/")
        .or_else(|| path.strip_prefix("payment/"));
    let route_ok = route.is_some_and(|r| !r.is_empty() && r.split('/').all(identifier));
    match url.host_str() {
        Some("checkout.creem.io") => checkout_id(path) || route_ok,
        Some("creem.io" | "www.creem.io") => route_ok,
        _ => false,
    }
}

impl Payment {
    pub fn configure(cfg: &Config) -> anyhow::Result<Option<Self>> {
        let mode = var("NICEAPI_CREEM_MODE");
        let key = Zeroizing::new(var("NICEAPI_CREEM_KEY").unwrap_or_default());
        let secret = Zeroizing::new(var("NICEAPI_CREEM_WEBHOOK_SECRET").unwrap_or_default());
        if mode.is_none() && key.is_empty() && secret.is_empty() {
            return Ok(None);
        }
        anyhow::ensure!(!cfg.demo, "演示环境禁止启用外部支付");
        let origin = cfg
            .origin
            .clone()
            .filter(|v| v.starts_with("https://"))
            .ok_or_else(|| anyhow::anyhow!("Creem 需要 HTTPS 的 NICEAPI_ORIGIN"))?;
        let mode = match mode.as_deref() {
            Some("test") => "test",
            Some("live") => "live",
            _ => anyhow::bail!("请明确指定 NICEAPI_CREEM_MODE 为 test 或 live"),
        };
        let valid =
            |s: &str| (16..=512).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic());
        anyhow::ensure!(
            valid(&key)
                && key.starts_with("creem_")
                && key.starts_with("creem_test_") == (mode == "test"),
            "Creem API 密钥缺失或与环境不符"
        );
        anyhow::ensure!(
            valid(&secret) && secret.as_str() != key.as_str(),
            "Creem Webhook 签名密钥缺失或格式错误"
        );
        Ok(Some(Self {
            mode,
            key,
            secret,
            origin,
        }))
    }
    fn api(&self) -> &'static str {
        if self.mode == "test" {
            "https://test-api.creem.io/v1"
        } else {
            "https://api.creem.io/v1"
        }
    }
    async fn request(&self, request: reqwest::RequestBuilder) -> Result<V> {
        let mut r = request
            .header("x-api-key", self.key.as_str())
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(|_| unavailable())?;
        if !r.status().is_success() {
            return Err(unavailable());
        }
        let mut body = Vec::new();
        while let Some(part) = r.chunk().await.map_err(|_| unavailable())? {
            if body.len() + part.len() > 512 * 1024 {
                return Err(unavailable());
            }
            body.extend_from_slice(&part);
        }
        serde_json::from_slice(&body).map_err(|_| unavailable())
    }
    async fn preflight(&self, app: &App, o: &V) -> Result<()> {
        let client = app.net.public_client();
        let product = text(o, "product", 96)?;
        if !product_id(product) {
            return Err(mismatch());
        }
        let info = self
            .request(client.get(format!("{}/products/{product}", self.api())))
            .await?;
        validate_product(o, &info)?;
        let claim = o.clone();
        if !app.db.write(move |db| orders::claim(db, &claim)).await? {
            return Err(Error::new(
                409,
                "checkout_in_progress",
                "支付页面已申请，请核对原订单",
            ));
        }
        Ok(())
    }
    async fn create(&self, app: &App, o: &V, admin: bool) -> Result<V> {
        let client = app.net.public_client();
        let key = text(o, "id", 128)?;
        let product = text(o, "product", 96)?;
        let route = if admin {
            "admin/finance"
        } else {
            "work/wallet"
        };
        let payload = json!({"request_id":key,"product_id":product,"units":1,
      "success_url":format!("{}/#/{route}/{key}",self.origin.trim_end_matches('/')),
      "metadata":{"niceapi_order":key}});
        self.request(
            client
                .post(format!("{}/checkouts", self.api()))
                .header("content-type", "application/json")
                .body(payload.to_string()),
        )
        .await
    }
    async fn query(&self, app: &App, remote: &str) -> Result<V> {
        if !checkout_id(remote) {
            return Err(mismatch());
        }
        self.request(
            app.net
                .public_client()
                .get(format!("{}/checkouts?checkout_id={remote}", self.api())),
        )
        .await
    }
}
fn validate_product(o: &V, product: &V) -> Result<()> {
    if product["id"] != o["product"]
        || product["status"] != "active"
        || product["billing_type"] != "onetime"
        || product["price"] != o["price"]
        || product["currency"] != o["currency"]
        || !matches_mode(text(o, "mode", 16)?, &product["mode"])
    {
        return Err(Error::new(
            409,
            "creem_product_changed",
            "Creem 商品价格、币种、环境或计费类型不匹配，未发起支付",
        ));
    }
    Ok(())
}

pub fn ensure(db: &Store) -> Result<()> {
    db.execute_batch(
        "
 CREATE TABLE IF NOT EXISTS finance_creem_orders(
   deposit TEXT PRIMARY KEY REFERENCES deposits(id),
   mode TEXT NOT NULL CHECK(mode IN ('test','live')),
   product TEXT NOT NULL,currency TEXT NOT NULL,price INTEGER NOT NULL CHECK(price>0),
   credit INTEGER NOT NULL CHECK(credit>0),bonus INTEGER NOT NULL CHECK(bonus>=0),
   version INTEGER NOT NULL,merchant_order TEXT UNIQUE,txn TEXT UNIQUE,
   paid INTEGER,paid_currency TEXT, tax INTEGER,
   requested INTEGER, state TEXT NOT NULL DEFAULT 'new'
 ) STRICT;
 CREATE TABLE IF NOT EXISTS finance_creem_cases(
   id TEXT PRIMARY KEY,deposit TEXT NOT NULL REFERENCES deposits(id),
   kind TEXT NOT NULL, created INTEGER NOT NULL, amount INTEGER, currency TEXT,
   event TEXT NOT NULL UNIQUE, remote TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
   reviewer TEXT REFERENCES users(id), reviewed INTEGER,decision TEXT,
   UNIQUE(kind,remote)
 ) STRICT;
 CREATE TABLE IF NOT EXISTS finance_creem_early(
   checkout_hash TEXT NOT NULL,event TEXT PRIMARY KEY,kind TEXT NOT NULL,remote TEXT NOT NULL,
   amount INTEGER,currency TEXT,UNIQUE(kind,remote)
 ) STRICT;
 CREATE INDEX IF NOT EXISTS finance_creem_early_hash ON finance_creem_early(checkout_hash);
 CREATE INDEX IF NOT EXISTS finance_creem_case ON finance_creem_cases(deposit,status);
 ",
    )?;
    Ok(())
}

pub fn catalog(db: &Store, app: &App, s: &Session, p: &str) -> Result<V> {
    let mut catalog = orders::catalog(db, s.is_admin(), p, app.creem.as_ref().map(|v| v.mode))?;
    if s.is_admin()
        && let Some(provider) = &app.creem
    {
        catalog["callback"] = json!(format!(
            "{}/webhooks/creem",
            provider.origin.trim_end_matches('/')
        ));
    }
    Ok(catalog)
}
pub fn manage(db: &Store, app: &App, s: &Session, p: &str, d: &V) -> Result<V> {
    s.admin()?;
    match p {
        "creem/catalog" => orders::save(db, s, d, app.creem.as_ref().map(|v| v.mode)),
        "creem/review" => orders::review(db, s, d),
        _ => Err(Error::missing()),
    }
}
pub async fn resolve(app: App, key: String, csrf: String, d: V, start: bool) -> Result<V> {
    let provider = app.creem.as_ref().ok_or_else(Error::missing)?;
    let mode = provider.mode;
    let lookup = d["checkout"].as_str().map(str::to_owned);
    let (order, own, admin, review) = app
        .db
        .write(move |db| {
            let s = auth::require(db, &key, Some(&csrf))?;
            let (o, own) = orders::prepare(db, &s, &d, mode, start)?;
            let review = crate::backup::PaymentReview::prepare(db, &s, &o, &d, start)?;
            Ok((o, own, s.is_admin(), review))
        })
        .await?;
    if order["state"] == "blocked"
        || matches!(
            order["status"].as_str(),
            Some("test" | "settled" | "declined" | "expired")
        )
    {
        return Ok(json!({"id":order["id"],"status":order["status"]}));
    }
    let remote = order["remote"].as_str().or(lookup
        .as_deref()
        .filter(|_| admin && !start && !order["requested"].is_null()));
    let id = text(&order, "id", 128)?.to_owned();
    let (response, created) = if let Some(remote) = remote {
        let checkout = provider.query(&app, remote).await?;
        if checkout["id"] != remote {
            return Err(mismatch());
        }
        (checkout, false)
    } else if review.is_none() && start && own && order["requested"].is_null() {
        if let Err(e) = provider.preflight(&app, &order).await {
            // A concurrent request may already own the remote submit. Only
            // close an order that is still demonstrably unsubmitted.
            app.db
                .write(move |db| events::interrupted(db, &id, false))
                .await?;
            return Err(e);
        }
        match provider.create(&app, &order, admin).await {
            Ok(checkout) => (checkout, true),
            Err(e) => {
                app.db
                    .write(move |db| events::interrupted(db, &id, true))
                    .await?;
                return Err(e);
            }
        }
    } else {
        return Err(Error::new(
            409,
            "creem_unconfirmed",
            "尚未取得支付页编号。若已付款，请管理员在原订单核对 Creem 支付页编号，请勿重复支付。",
        ));
    };
    let result = app
        .db
        .write(move |db| {
            let mut out = events::apply_reviewed(
                db,
                mode,
                text(&order, "id", 128)?,
                &response,
                created,
                review.as_ref(),
            )?;
            if !own {
                out.as_object_mut()
                    .ok_or_else(Error::internal)?
                    .remove("url");
            }
            Ok(out)
        })
        .await;
    if created && result.is_err() {
        app.db
            .write(move |db| events::interrupted(db, &id, true))
            .await?;
    }
    result
}
pub async fn notify(app: &App, header: &str, raw: Bytes) -> Result<Response> {
    let provider = app.creem.as_ref().ok_or_else(Error::missing)?;
    let event = events::signed(&provider.secret, header, &raw)?;
    let mode = provider.mode;
    app.db
        .write(move |db| events::event(db, mode, &event))
        .await?;
    Ok(Json(json!({"received":true})).into_response())
}
