//! Public status is projected from aggregated final outcomes, never from
//! attempts or billing rows. The database actor also serializes cache fills.
use crate::{
    api, catalog,
    crypto::sha,
    db::{Store, date, now},
    error::{Error, Result, choice, flag, number, strings, text},
    protect,
    server::App,
};
use axum::{
    Json,
    response::{IntoResponse, Redirect, Response},
};
use chrono::{DateTime, Duration, Utc};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};
#[path = "status_external.rs"]
pub mod external;
const MINIMUM: i64 = 10;
const DAY: i64 = 86400000;
const SEVERITY: [&str; 5] = [
    "operational",
    "unknown",
    "maintenance",
    "degraded",
    "unavailable",
];
#[derive(Default)]
pub struct Cache(Mutex<Option<V>>, Mutex<external::Staging>);

pub fn settings(db: &Store) -> Result<V> {
    let mut s = current(db)?;
    s["external"] = external::admin(&s, now());
    Ok(s)
}
fn current(db: &Store) -> Result<V> {
    let mut old = db.setting("statusPage")?;
    if old["enabled"] != true && old.is_object() {
        // Restored backups must never revive a previously opted-in watcher.
        old["external"] = V::Null;
    }
    Ok(if old.is_null() {
        json!({"version":0,"enabled":false,"title":"NiceAPI","intro":"","support":"","timing":true,"services":[],"notices":[],"updated":0})
    } else {
        old
    })
}
pub fn clean(v: &str, max: usize) -> Result<&str> {
    let t = v.trim();
    if t.chars().count() > max
        || t.chars()
            .any(|c| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
    {
        return Err(Error::invalid("公开文本过长或含有控制字符"));
    }
    protect::apply(
        &json!({"secrets":"block","contact":"off"}),
        "status",
        &mut json!({"text":t}),
    )?;
    Ok(t)
}
fn required<'a>(c: &'a V, k: &str, max: usize) -> Result<&'a str> {
    clean(text(c, k, max)?, max)
}
fn page(db: &Store, c: &V, s: &mut V) -> Result<()> {
    let enabled = flag(c, "enabled", false)?;
    let support = clean(c["support"].as_str().unwrap_or(""), 320)?;
    if !support.is_empty() {
        let bad = || Error::invalid("帮助地址需为不含参数或账号信息的 HTTPS 地址");
        let u = url::Url::parse(support).map_err(|_| bad())?;
        if u.scheme() != "https"
            || !u.username().is_empty()
            || u.password().is_some()
            || u.query().is_some()
            || u.fragment().is_some()
        {
            return Err(bad());
        }
    }
    let defs = c["services"]
        .as_array()
        .filter(|x| x.len() <= 24 && (!enabled || !x.is_empty()))
        .ok_or_else(|| Error::invalid("启用状态页时请选择 1 至 24 项服务"))?;
    let mut names = HashSet::new();
    let mut labels = HashSet::new();
    let mut services = vec![];
    for item in defs {
        let model = catalog::model_name(text(item, "model", 160)?)?;
        let label = required(item, "label", 64)?;
        if !names.insert(model) || !labels.insert(label.to_lowercase()) {
            return Err(Error::invalid("对外服务名和模型不能重复"));
        }
        if enabled && !db.exists("SELECT 1 FROM models WHERE name=? AND archived=0", [model])? {
            return Err(Error::invalid("模型已被归档"));
        }
        services.push(json!({"model":model,"label":label}))
    }
    let services = json!(services);
    external::prune(s, &services, enabled);
    s["services"] = services;
    s["enabled"] = json!(enabled);
    s["timing"] = json!(flag(c, "timing", false)?);
    s["title"] = json!(required(c, "title", 48)?);
    s["intro"] = json!(clean(c["intro"].as_str().unwrap_or(""), 180)?);
    s["support"] = json!(support);
    Ok(())
}
fn notice(s: &mut V, c: &V, action: &str, rev: &str, t: i64) -> Result<()> {
    let mut notices = s["notices"].as_array().cloned().unwrap_or_default();
    if action == "post" {
        if notices.len() >= 40 {
            return Err(Error::invalid("最多保留 40 条公告"));
        }
        let kind = choice(text(c, "kind", 12)?, &["incident", "maintenance", "notice"])?;
        let title = required(c, "title", 80)?;
        let message = required(c, "message", 800)?;
        let services = s["services"].as_array().ok_or_else(Error::internal)?;
        let targets = strings(&c["targets"], services.len())?;
        if targets
            .iter()
            .any(|m| !services.iter().any(|d| d["model"] == *m))
        {
            return Err(Error::invalid("只能关联已展示的服务"));
        }
        let (severity, stage, start, end) = match kind {
            "incident" => (
                json!(choice(
                    text(c, "severity", 15)?,
                    &["degraded", "unavailable"]
                )?),
                "investigating",
                t,
                V::Null,
            ),
            "maintenance" => {
                let start = number(c, "start", t, t - DAY, t + 180 * DAY)?;
                let end = number(c, "end", 0, (t + 1000).max(start + 60000), start + 30 * DAY)?;
                if end <= start {
                    return Err(Error::invalid("维护结束时间早于开始时间"));
                }
                (json!("maintenance"), "scheduled", start, json!(end))
            }
            _ => (V::Null, "published", t, V::Null),
        };
        notices.insert(0,json!({"id":format!("post_{}",&rev[..20]),"kind":kind,"title":title,"targets":targets,"severity":severity,"start":start,"end":end,"created":t,"updated":t,"stage":stage,"updates":[{"at":t,"stage":stage,"message":message}]}));
    } else {
        let id = text(c, "id", 64)?;
        let pos = notices
            .iter()
            .position(|n| n["id"] == id)
            .ok_or_else(Error::missing)?;
        let mut n = notices.remove(pos);
        if action == "update" {
            if matches!(n["stage"].as_str(), Some("resolved" | "cancelled")) {
                return Err(Error::conflict());
            }
            let stages: &[&str] = match n["kind"].as_str() {
                Some("incident") => &["investigating", "identified", "monitoring", "resolved"],
                Some("maintenance") => &["scheduled", "resolved", "cancelled"],
                _ => &["published"],
            };
            let stage = choice(text(c, "stage", 24)?, stages)?;
            let updates = n["updates"].as_array_mut().ok_or_else(Error::internal)?;
            if updates.len() >= 24 {
                return Err(Error::invalid("每条公告最多 24 次更新"));
            }
            updates.insert(
                0,
                json!({"at":t,"stage":stage,"message":required(c,"message",800)?}),
            );
            n["updated"] = json!(t);
            n["stage"] = json!(stage);
            notices.insert(0, n)
        }
    }
    s["notices"] = json!(notices);
    Ok(())
}
pub fn change(db: &Store, app: &App, actor: &str, d: &V, preview: bool) -> Result<V> {
    let mut next = current(db)?;
    catalog::revision(&next, d)?;
    let c = &d["change"];
    let action = choice(
        text(c, "action", 16)?,
        &["settings", "post", "remove", "update", "external"],
    )?;
    let rev = sha(&json!([next["version"], c]).to_string());
    let t = now();
    if action == "settings" {
        page(db, c, &mut next)?
    } else if action == "external" {
        external::configure(app, actor, &mut next, c, t)?
    } else {
        notice(&mut next, c, action, &rev, t)?
    }
    next["updated"] = json!(t);
    next["version"] = json!(next["version"].as_i64().unwrap_or(0) + 1);
    if next.to_string().len() > 196608 {
        return Err(Error::invalid("公告存储达到上限，请先撤下旧公告"));
    }
    if preview {
        return Ok(
            json!({"revision":rev,"enabled":next["enabled"],"snapshot":project(db,app,&next,t)?}),
        );
    }
    if d["revision"] != rev {
        return Err(Error::conflict());
    }
    if next["enabled"] == true && d["confirmed"] != true {
        return Err(Error::invalid("请确认本次内容可以公开"));
    }
    db.set("statusPage", &next)?;
    db.audit(
        actor,
        &format!("status.{action}"),
        "status-page",
        json!({"version":next["version"],"enabled":next["enabled"]}),
    )?;
    *app.status.0.lock().unwrap_or_else(|p| p.into_inner()) = None;
    Ok(json!({"version":next["version"],"enabled":next["enabled"]}))
}
fn public_notice(n: &V, labels: &HashMap<&str, &str>, t: i64) -> Option<V> {
    let targets = n["targets"].as_array()?;
    let visible: Vec<_> = targets
        .iter()
        .filter_map(|v| labels.get(v.as_str()?))
        .collect();
    if !targets.is_empty() && visible.is_empty() {
        return None;
    }
    let mut stage = n["stage"].as_str()?;
    if stage == "scheduled" && n["start"].as_i64()? <= t {
        stage = if t < n["end"].as_i64()? {
            "maintaining"
        } else {
            "resolved"
        }
    }
    let ongoing = !matches!(stage, "published" | "resolved" | "cancelled" | "scheduled");
    let updates = n["updates"]
        .as_array()?
        .iter()
        .map(|u| json!({"at":u["at"],"stage":u["stage"],"message":u["message"]}))
        .collect::<Vec<_>>();
    Some(
        json!({"id":n["id"],"kind":n["kind"],"title":n["title"],"start":n["start"],"end":n["end"],"created":n["created"],"updated":n["updated"],"stage":stage,"severity":n["severity"],"labels":visible,"ongoing":ongoing,"updates":updates}),
    )
}
fn pct(n: i64, ok: i64) -> Option<f64> {
    (n >= MINIMUM).then(|| ((ok as i128 * 10000) / (n as i128)) as f64 / 100.0)
}
fn project(db: &Store, app: &App, s: &V, t: i64) -> Result<V> {
    let defs = s["services"].as_array().ok_or_else(Error::internal)?;
    let labels = defs
        .iter()
        .filter_map(|v| Some((v["model"].as_str()?, v["label"].as_str()?)))
        .collect::<HashMap<_, _>>();
    let notices = s["notices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|n| public_notice(n, &labels, t))
        .collect::<Vec<_>>();
    let today = DateTime::from_timestamp_millis(t)
        .ok_or_else(Error::internal)?
        .with_timezone(&db.zone)
        .date_naive();
    let dates = (0..30)
        .rev()
        .map(|offset| (today - Duration::days(offset)).to_string())
        .collect::<Vec<_>>();
    let mut services = vec![];
    let observations = external::views(s, t);
    let mut overall = if defs.is_empty() { 1 } else { 0 };
    for def in defs {
        let model = def["model"].as_str().ok_or_else(Error::internal)?;
        let label = &def["label"];
        let mut totals = HashMap::new();
        for row in db.all(
            "SELECT accountDay,n,ok FROM service_daily WHERE model=? AND accountDay>=?",
            params![model, t - 32 * DAY],
        )? {
            totals.insert(
                date(row["accountDay"].as_i64().unwrap_or(0), db.zone),
                (
                    row["n"].as_i64().unwrap_or(0),
                    row["ok"].as_i64().unwrap_or(0),
                ),
            );
        }
        let mut n = 0;
        let mut ok = 0;
        let history = dates
            .iter()
            .map(|day| {
                let (num, pass) = totals.get(day).copied().unwrap_or_default();
                n += num;
                ok += pass;
                pct(num, pass)
            })
            .collect::<Vec<_>>();
        let rows=db.all("SELECT outcome,ttft,stream FROM (SELECT outcome,ttft,stream,endpoint,http FROM requests WHERE model=? AND started BETWEEN ? AND ? ORDER BY started DESC LIMIT 200) WHERE endpoint NOT IN ('countMessages','countGenerate','countResponses') AND (outcome IN ('ok','partial') OR (outcome='failed' AND (http>=500 OR http IN (408,429))))",params![model,t-7200000,t])?;
        let good = rows
            .iter()
            .filter(|r| r["outcome"] == "ok")
            .collect::<Vec<_>>();
        let recent = pct(rows.len() as i64, good.len() as i64);
        let mut first = good
            .iter()
            .filter(|r| r["stream"] == 1)
            .filter_map(|r| r["ttft"].as_i64())
            .collect::<Vec<_>>();
        first.sort_unstable();
        let p90 = (s["timing"] == true && first.len() >= MINIMUM as usize)
            .then(|| (first[(first.len() * 9).div_ceil(10) - 1] + 9) / 10 * 10);
        let live = if let Ok(m) = catalog::get(db, model)
            && m["enabled"] == true
        {
            let stream = matches!(
                m["kind"].as_str(),
                Some("chat" | "responses" | "completion")
            );
            api::simulate(db, app, &json!({"model":model,"stream":stream}))
                .is_ok_and(|v| v["selected"].is_string())
        } else {
            false
        };
        let mut severity = if !live {
            4
        } else {
            match recent {
                None => 1,
                Some(r) if r < 50.0 => 4,
                Some(r) if r < 98.0 => 3,
                _ => 0,
            }
        };
        let mut manual = 0;
        for notice in &notices {
            if notice["ongoing"] != true
                || notice["labels"]
                    .as_array()
                    .is_some_and(|a| !a.is_empty() && !a.contains(label))
            {
                continue;
            }
            if notice["kind"] == "maintenance" {
                severity = 2
            } else if notice["kind"] == "incident" {
                manual = manual.max(if notice["severity"] == "unavailable" {
                    4
                } else {
                    3
                })
            }
        }
        severity = severity.max(manual);
        overall = overall.max(severity);
        let mut view = json!({"label":label,"status":SEVERITY[severity],"success":pct(n,ok),"history":history,"recent":recent,"ttft_p90_ms":p90});
        if let Some(ext) = &observations {
            view["external"] = ext[model].clone()
        }
        services.push(view)
    }
    Ok(
        json!({"title":s["title"],"intro":s["intro"],"support":s["support"],"timing":s["timing"],"zone":db.zone.name(),"status":SEVERITY[overall],"generated":t,"changed":s["updated"],"sample_minimum":MINIMUM,"dates":dates,"services":services,"notices":notices}),
    )
}
pub fn public(db: &Store, app: &App) -> Result<V> {
    let mut cache = app.status.0.lock().unwrap_or_else(|v| v.into_inner());
    let t = now();
    if let Some(v) = cache.as_ref()
        && v["generated"]
            .as_i64()
            .is_some_and(|g| (0..15_000).contains(&(t - g)))
    {
        return Ok(v.clone());
    }
    let config = current(db)?;
    if config["enabled"] != true {
        return Err(Error::missing());
    }
    let data = project(db, app, &config, t)?;
    *cache = Some(data.clone());
    Ok(data)
}
fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
fn iso(v: &V) -> String {
    DateTime::<Utc>::from_timestamp_millis(v.as_i64().unwrap_or_default())
        .unwrap_or_default()
        .to_rfc3339()
}
fn atom(data: &V, origin: &str) -> String {
    let url = format!("{}/status", xml(origin));
    let title = xml(data["title"].as_str().unwrap_or(""));
    let mut feed = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>{title} · 服务动态</title><id>{url}.atom</id><author><name>{title}</name></author><updated>{}</updated><link rel="self" href="{url}.atom"/>"#,
        iso(&data["changed"])
    );
    for post in data["notices"].as_array().into_iter().flatten() {
        let body = post["updates"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|u| format!("{} {}", iso(&u["at"]), u["message"].as_str().unwrap_or("")))
            .collect::<Vec<_>>()
            .join("\n");
        feed += &format!(
            r#"<entry><id>{url}#{}</id><title>{}</title><link href="{url}"/><published>{}</published><updated>{}</updated><content type="text">{}</content></entry>"#,
            xml(post["id"].as_str().unwrap_or("")),
            xml(post["title"].as_str().unwrap_or("")),
            iso(&post["created"]),
            iso(&post["updated"]),
            xml(&body)
        );
    }
    feed += "</feed>";
    feed
}
pub async fn serve(app: &App, path: &str, origin: &str) -> Result<Response> {
    let a = app.clone();
    let data = app.db.call(move |db| public(db, &a)).await?;
    Ok(match path {
        "/status" => Redirect::temporary("/#/status").into_response(),
        "/status.atom" => (
            [("content-type", "application/atom+xml; charset=utf-8")],
            atom(&data, origin),
        )
            .into_response(),
        _ => Json(data).into_response(),
    })
}
