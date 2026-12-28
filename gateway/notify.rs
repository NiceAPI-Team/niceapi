//! Optional signed incident delivery. A change of destination never retargets
//! pending notifications. Private channel exceptions do not apply to webhooks.
use crate::{
    config::{Config, var},
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result, text},
    network::Network,
    server::App,
};
use hmac::{Hmac, Mac};
use rusqlite::params;
use serde_json::{Value as V, json};
use sha2::Sha256;
use std::time::Duration;
use zeroize::Zeroizing;
pub struct Destination {
    url: url::Url,
    secret: Zeroizing<String>,
    scope: String,
}
impl Destination {
    pub fn configure(cfg: &Config) -> anyhow::Result<Option<Self>> {
        let url = var("NICEAPI_ALERT_URL").unwrap_or_default();
        let secret = Zeroizing::new(var("NICEAPI_ALERT_SECRET").unwrap_or_default());
        if url.is_empty() && secret.is_empty() {
            return Ok(None);
        }
        anyhow::ensure!(!cfg.demo, "演示环境禁止外发告警");
        anyhow::ensure!(
            (32..=512).contains(&secret.len()) && secret.trim() == secret.as_str(),
            "请为告警设置独立的签名密钥，长度 32 至 512 字节"
        );
        Network::new("", false)?.normalize(&url)?;
        let url = url::Url::parse(&url)?;
        anyhow::ensure!(url.scheme() == "https", "告警需要公开的 HTTPS 地址");
        Ok(Some(Self {
            scope: sha(url.as_str()),
            url,
            secret,
        }))
    }
}
pub fn reset(db: &Store, dest: Option<&Destination>) -> Result<()> {
    db.execute("UPDATE incident_events SET delivery='skipped',due=NULL WHERE delivery='waiting' AND endpoint IS NOT ?",[dest.map(|d|&d.scope)])?;
    Ok(())
}
pub fn event(
    db: &Store,
    dest: Option<&Destination>,
    incident: &V,
    kind: &str,
    ts: i64,
    actor: Option<&str>,
    minutes: Option<i64>,
) -> Result<()> {
    let target = dest.filter(|_| {
        incident["level"] != "neutral" && matches!(kind, "opened" | "resolved" | "resumed")
    });
    let state = if target.is_some() { "waiting" } else { "local" };
    db.execute("INSERT INTO incident_events(id,incident,at,actor,event,minutes,delivery,endpoint,due) VALUES(?,?,?,?,?,?,?,?,?)",
        params![id("evt"),text(incident,"id",128)?,ts,actor,kind,minutes,state,target.map(|d|&d.scope),target.map(|_|ts)])?;
    Ok(())
}
fn payload(e: &V) -> String {
    json!({"id":e["id"],"type":format!("incident.{}",e["event"].as_str().unwrap_or_default()),"created_ms":e["at"],
        "incident":{"id":e["incident"],"category":e["category"],"severity":e["level"],"opened_ms":e["opened"]}}).to_string()
}
fn signature(key: &str, ts: i64, body: &str) -> Result<String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).map_err(|_| Error::internal())?;
    mac.update(format!("{ts}.").as_bytes());
    mac.update(body.as_bytes());
    Ok(format!("t={ts},v1={:x}", mac.finalize().into_bytes()))
}
const FIFO: &str = "e.delivery='waiting' AND e.endpoint=?1 AND NOT EXISTS (SELECT 1 FROM incident_events o WHERE o.incident=e.incident AND o.seq<e.seq AND o.delivery='waiting')";
fn head(db: &Store, scope: &str, t: i64) -> Result<Option<V>> {
    db.find(&format!("SELECT e.seq,e.id,e.incident,e.at,e.event,e.attempts,i.code AS category,i.level,i.opened FROM incident_events e JOIN incidents i ON i.id=e.incident WHERE {FIFO} AND e.due<=?2 ORDER BY e.due,e.seq LIMIT 1"),params![scope,t])
}
fn delivered(db: &Store, e: &V, code: Option<u16>, t: i64) -> Result<()> {
    let delays = [30000, 120000, 600000, 3600000];
    let retry = code.is_none_or(|code| matches!(code, 408 | 429 | 500..));
    let due = if retry {
        delays
            .get(e["attempts"].as_u64().unwrap_or(4) as usize)
            .map(|delay| t + delay)
    } else {
        None
    };
    let status = if code.is_some_and(|n| (200..300).contains(&n)) {
        "done"
    } else if due.is_some() {
        "waiting"
    } else {
        "failed"
    };
    db.execute("UPDATE incident_events SET delivery=?,attempts=attempts+1,code=?,due=? WHERE seq=? AND delivery='waiting'",params![status,code,due,e["seq"].as_i64()])?;
    Ok(())
}
async fn tick(app: &App, d: &Destination) -> Result<i64> {
    let scope = d.scope.clone();
    let (e, wait) = app
        .db
        .call(move |db| {
            let t = now();
            let e = head(db, &scope, t)?;
            let wait = if e.is_some() {
                0
            } else {
                db.scalar(
                    &format!("SELECT coalesce(min(e.due),?2) FROM incident_events e WHERE {FIFO}"),
                    params![scope, t + 3600000],
                )? - t
            };
            Ok((e, wait))
        })
        .await?;
    let Some(event) = e else {
        return Ok(wait.clamp(0, 3600000));
    };
    let body = payload(&event);
    let sig = signature(&d.secret, now() / 1000, &body)?;
    let code = app
        .net
        .public_client()
        .post(d.url.clone())
        .timeout(Duration::from_secs(5))
        .header("user-agent", "NiceAPI-Notifications/1")
        .header("content-type", "application/json")
        .header("x-niceapi-event", text(&event, "id", 128)?)
        .header("x-niceapi-signature", sig)
        .body(body)
        .send()
        .await
        .ok()
        .map(|v| v.status().as_u16());
    app.db
        .write(move |db| delivered(db, &event, code, now()))
        .await?;
    Ok(0)
}
pub async fn run(app: App) {
    let Some(ref destination) = app.destination else {
        return;
    };
    loop {
        let ms = tick(&app, destination).await.unwrap_or(10000);
        if ms > 0 {
            tokio::select! {
                _=app.delivery.notified()=>{},
                _=tokio::time::sleep(Duration::from_millis(ms as u64))=>{}
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_fields_are_omitted_and_retry_order_is_preserved() {
        let db = Store::demo("UTC").unwrap();
        let dest = Destination {
            url: "https://example.org/".parse().unwrap(),
            scope: "scope".into(),
            secret: Zeroizing::new("test".into()),
        };
        let r = json!({"id":"inc_1","level":"warn"});
        db.execute("INSERT INTO incidents(id,fingerprint,code,level,title,hint,action,value,opened) VALUES('inc_1','uid','review','warn','private','private','logs','private',1)",[]).unwrap();
        for (t, kind) in [(1, "opened"), (2, "resolved")] {
            event(&db, Some(&dest), &r, kind, t, Some("private"), None).unwrap()
        }
        let first = head(&db, "scope", 2).unwrap().unwrap();
        assert!(!payload(&first).contains("private"));
        assert_eq!(first["event"], "opened");
        delivered(&db, &first, Some(429), 2).unwrap();
        assert!(head(&db, "scope", 599).unwrap().is_none());
        let again = head(&db, "scope", 30002).unwrap().unwrap();
        assert_eq!(again["id"], first["id"]);
        delivered(&db, &again, Some(202), 30002).unwrap();
        assert_eq!(
            head(&db, "scope", 30003).unwrap().unwrap()["event"],
            "resolved"
        );
        reset(&db, None).unwrap();
        assert!(head(&db, "scope", 30003).unwrap().is_none());
    }
}
