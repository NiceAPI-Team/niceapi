//! Incidents and notification events share the same durable transaction.
//! Identical conditions reuse the open incident until recovery.
use crate::{
    catalog,
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result, choice, number, text},
    notify, operations,
    server::{App, Query},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, HashSet},
    sync::atomic::{AtomicI64, Ordering},
    time::Duration,
};
const VISIBLE: &str = "id,code,level,title,hint,action,value,opened,resolved,owner,muted,version";
#[derive(Default)]
pub struct Scan {
    last: AtomicI64,
    failure: AtomicI64,
    prune: AtomicI64,
}
impl Scan {
    pub fn healthy(&self) -> bool {
        self.failure.load(Ordering::Relaxed) == 0
    }
}
fn state(r: &V) -> &'static str {
    if r["resolved"].is_i64() {
        "resolved"
    } else if r["muted"].is_i64() {
        "muted"
    } else if r["owner"].is_string() {
        "ack"
    } else {
        "open"
    }
}
fn sync(db: &Store, app: &App, t: i64) -> Result<()> {
    if !db.exists("SELECT 1 FROM users LIMIT 1", [])? {
        return Ok(());
    }
    let dest = app.destination.as_ref();
    let signals = operations::signals(db, app, t)?;
    let mut active = HashMap::new();
    for r in db.all("SELECT * FROM incidents WHERE resolved IS NULL", [])? {
        active.insert(text(&r, "fingerprint", 128)?.to_owned(), r);
    }
    let mut seen = HashSet::new();
    for mut signal in signals {
        let key = sha(&json!([signal["code"], signal["subject"]]).to_string());
        if !seen.insert(key.clone()) {
            continue;
        }
        if let Some(mut old) = active.remove(&key) {
            let id = text(&old, "id", 128)?.to_owned();
            if ["level", "title", "hint", "action", "value"]
                .iter()
                .any(|k| old[*k] != signal[*k])
            {
                db.execute(
                    "UPDATE incidents SET level=?,title=?,hint=?,action=?,value=? WHERE id=?",
                    params![
                        signal["level"].as_str(),
                        signal["title"].as_str(),
                        signal["hint"].as_str(),
                        signal["action"].as_str(),
                        signal["value"].as_str(),
                        id
                    ],
                )?;
                old["level"] = signal["level"].clone()
            }
            if old["muted"].as_i64().is_some_and(|m| m <= t) {
                db.execute(
                    "UPDATE incidents SET muted=NULL,owner=NULL,version=version+1 WHERE id=?",
                    [id],
                )?;
                notify::event(db, dest, &old, "resumed", t, None, None)?;
            }
        } else {
            signal["id"] = json!(id("inc"));
            db.execute("INSERT INTO incidents(id,fingerprint,code,level,title,hint,action,value,opened) VALUES(?,?,?,?,?,?,?,?,?)",
                params![signal["id"].as_str(),key,signal["code"].as_str(),signal["level"].as_str(),signal["title"].as_str(),signal["hint"].as_str(),signal["action"].as_str(),signal["value"].as_str(),t])?;
            notify::event(db, dest, &signal, "opened", t, None, None)?;
        }
    }
    for old in active.into_values() {
        db.execute(
            "UPDATE incidents SET resolved=?,muted=NULL,version=version+1 WHERE id=?",
            params![t, old["id"].as_str()],
        )?;
        notify::event(db, dest, &old, "resolved", t, None, None)?;
    }
    Ok(())
}
fn refresh(db: &Store, app: &App, force: bool) -> Result<()> {
    let clock = &app.alerts;
    let t = now();
    if !force && t - clock.last.load(Ordering::Relaxed) < 55000 {
        return Ok(());
    }
    let prune = t - clock.prune.load(Ordering::Relaxed) >= 3600000;
    let result=db.tx(|db|{
        sync(db,app,t)?;
        if prune{
            db.execute("DELETE FROM incidents WHERE id IN (SELECT id FROM incidents WHERE resolved IS NOT NULL AND resolved<? LIMIT 1000)",[t-30*86_400_000_i64])?;
            db.execute("DELETE FROM response_links WHERE digest IN (SELECT digest FROM response_links WHERE expires<=? LIMIT 512)",[t])?;
            db.execute("DELETE FROM sessions WHERE expires<=?",[t])?;
            db.execute("DELETE FROM key_grace WHERE expires<=?",[t])?;
        }
        Ok(())
    });
    if result.is_err() {
        clock.failure.store(t, Ordering::Relaxed);
        return result;
    }
    if prune {
        clock.prune.store(t, Ordering::Relaxed)
    }
    clock.failure.store(0, Ordering::Relaxed);
    clock.last.store(t, Ordering::Relaxed);
    if app.destination.is_some() {
        app.delivery.notify_one()
    }
    Ok(())
}
pub fn history(db: &Store, app: &App, q: &Query) -> Result<V> {
    // Recompute on an explicit admin refresh. Reuse a recent scan during
    // pagination and repeated requests for the badges.
    let force = q.get("refresh").is_some_and(|x| x == "1")
        || now() - app.alerts.last.load(Ordering::Relaxed) > 5000;
    refresh(db, app, force)?;
    let filter = q.get("state").map(String::as_str).unwrap_or("all");
    let condition = match filter {
        "all" => "1",
        "open" => "resolved IS NULL AND owner IS NULL AND muted IS NULL",
        "quiet" => "resolved IS NULL AND (owner IS NOT NULL OR muted IS NOT NULL)",
        "resolved" => "resolved IS NOT NULL",
        "active" => "resolved IS NULL",
        "failed" => {
            "EXISTS(SELECT 1 FROM incident_events e WHERE e.incident=incidents.id AND e.delivery='failed')"
        }
        _ => return Err(Error::invalid("事件筛选无效")),
    };
    let size = |k: &str, default: i64, max: i64| {
        q.get(k)
            .map(|v| {
                v.parse::<i64>()
                    .ok()
                    .filter(|v| (1..=max).contains(v))
                    .ok_or_else(|| Error::invalid("页码或条数无效"))
            })
            .unwrap_or(Ok(default))
    };
    let page = size("page", 1, 100000)?;
    let limit = size("limit", 30, 100)?;
    let total = db.scalar(
        &format!("SELECT count(*) FROM incidents WHERE {condition}"),
        [],
    )?;
    let mut items=db.all(&format!("SELECT {VISIBLE} FROM incidents WHERE {condition} ORDER BY resolved IS NULL DESC,owner IS NULL DESC,CASE level WHEN 'bad' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END,opened DESC,id DESC LIMIT ? OFFSET ?"),params![limit,(page-1)*limit])?;
    for r in &mut items {
        r["state"] = json!(state(r))
    }
    let delivery=db.one("SELECT count(*) FILTER (WHERE delivery='waiting') waiting,count(*) FILTER (WHERE delivery='failed') failed FROM incident_events",[])?;
    let counts=db.one("SELECT count(*) FILTER (WHERE owner IS NULL AND muted IS NULL) AS opened,count(*) FILTER (WHERE owner IS NOT NULL OR muted IS NOT NULL) AS quiet FROM incidents WHERE resolved IS NULL",[])?;
    Ok(
        json!({"total":total,"items":items,"page":page,"size":limit,"state":filter,"counts":counts,"signed":app.destination.is_some(),"delivery":delivery,"sampled":app.alerts.last.load(Ordering::Relaxed)}),
    )
}
pub fn detail(db: &Store, id: &str) -> Result<V> {
    let mut r = db.one(&format!("SELECT {VISIBLE} FROM incidents WHERE id=?"), [id])?;
    r["state"] = json!(state(&r));
    r["events"]=json!(db.all("SELECT id,at,actor,event,minutes,delivery,due,attempts,code FROM incident_events WHERE incident=? ORDER BY seq DESC LIMIT 100",[id])?);
    Ok(r)
}
pub fn change(db: &Store, app: &App, actor: &str, d: &V) -> Result<V> {
    let ident = text(d, "id", 128)?;
    let action = choice(text(d, "action", 12)?, &["ack", "mute", "resume"])?;
    let old = db.one("SELECT * FROM incidents WHERE id=?", [ident])?;
    catalog::revision(&old, d)?;
    if old["resolved"].is_i64()
        || action == "ack" && state(&old) == "ack"
        || action == "resume" && state(&old) == "open"
    {
        return Err(Error::conflict());
    }
    let t = now();
    let mut minutes = None;
    let ev = match action {
        "mute" => {
            let n = number(d, "minutes", 0, 60, 1440)?;
            if !matches!(n, 60 | 480 | 1440) {
                return Err(Error::invalid("可静默 1、8 或 24 小时"));
            }
            minutes = Some(n);
            "muted"
        }
        "ack" => "acknowledged",
        _ => "reopened",
    };
    db.execute(
        "UPDATE incidents SET owner=?,muted=?,version=version+1 WHERE id=?",
        params![
            (action != "resume").then_some(actor),
            minutes.map(|n| t + n * 60000),
            ident
        ],
    )?;
    notify::event(
        db,
        app.destination.as_ref(),
        &old,
        ev,
        t,
        Some(actor),
        minutes,
    )?;
    db.audit(
        actor,
        &format!("alert.{action}"),
        ident,
        json!({"code":old["code"],"minutes":minutes}),
    )?;
    detail(db, ident)
}
pub async fn run(app: App) {
    loop {
        let a = app.clone();
        if let Err(e) = app.db.call(move |db| refresh(db, &a, false)).await {
            app.alerts.failure.store(now(), Ordering::Relaxed);
            eprintln!("incident scan: {}", e.code)
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}
