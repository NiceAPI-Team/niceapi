//! Read-only, single-key usage for clients without a browser session.
//! Keep this projection independent of /v1/usage: the latter also contains
//! shared subscription and capacity information, unsuitable for this screen.
use crate::{
    access::{self, Access},
    admission,
    db::{Store, boundary, date, now},
    error::{Error, Result},
    money::usd,
    plans,
    server::App,
};
use axum::{
    Json,
    http::{Method, request::Parts},
    response::{IntoResponse, Response},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, VecDeque},
    net::IpAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

#[derive(Hash, Eq, PartialEq)]
enum Scope {
    Source(IpAddr),
    Key(String),
}

type Counters = HashMap<Scope, VecDeque<Instant>>;
#[derive(Default, Clone)]
pub struct Limiter(Arc<Mutex<Counters>>);
impl Limiter {
    // Never spend inference RPM or create a billable request for a read.
    // Both spellings share one rolling window, including during key rotation.
    fn check(&self, scope: Scope, limit: usize) -> Result<()> {
        let mut counters = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let recent = |t: &Instant| now.duration_since(*t) < Duration::from_secs(60);
        if counters.len() >= 4096 && !counters.contains_key(&scope) {
            counters.retain(|_, q| q.back().is_some_and(recent));
            if counters.len() >= 4096 {
                return Err(Error::busy());
            }
        }
        let hits = counters.entry(scope).or_default();
        while hits.front().is_some_and(|t| !recent(t)) {
            hits.pop_front();
        }
        if hits.len() >= limit {
            return Err(Error::new(
                429,
                "usage_rate_limit",
                "查询过于频繁，稍后再试。",
            ));
        }
        hits.push_back(now);
        Ok(())
    }
}

pub fn matches(path: &str) -> bool {
    matches!(
        path,
        "/v1/usage/key" | "/api/usage/token" | "/api/usage/token/"
    )
}

pub async fn handle(app: &App, remote: IpAddr, parts: &Parts) -> Result<Response> {
    let legacy = parts.uri.path().starts_with("/api/");
    match read(app, remote, parts, legacy).await {
        Ok(value) => Ok(Json(value).into_response()),
        Err(e) if legacy => Ok((
            e.status,
            Json(json!({"code":false,"success":false,"message":e.message})),
        )
            .into_response()),
        Err(e) => Err(e),
    }
}

async fn read(app: &App, remote: IpAddr, parts: &Parts, legacy: bool) -> Result<V> {
    if parts.method != Method::GET {
        return Err(Error::new(
            405,
            "method_not_allowed",
            "密钥用量仅接受 GET 请求。",
        ));
    }
    let h = &parts.headers;
    if parts.uri.query().is_some()
        || h.contains_key("transfer-encoding")
        || h.get("content-length").is_some_and(|n| n != "0")
        || h.contains_key("x-api-key")
        || h.contains_key("x-goog-api-key")
        || h.get_all("authorization").iter().count() > 1
    {
        return Err(Error::invalid(
            "请仅用 Authorization Bearer 请求头传入密钥，不要附加查询参数或请求体。",
        ));
    }
    let limiter = app.key_usage.clone();
    limiter.check(Scope::Source(remote), 90)?;
    let who = admission::identity(h, parts.uri.path(), &[])?;
    app.db
        .report(move |db| {
            let k = access::authorize(db, &who, remote)?;
            let limit = [k.record["rpm"].as_u64(), k.rules["rpm"].as_u64()]
                .into_iter()
                .flatten()
                .filter(|n| *n > 0)
                .fold(30, u64::min);
            limiter.check(Scope::Key(k.id.clone()), limit as usize)?;
            snapshot(db, &k, legacy)
        })
        .await
}

#[derive(Clone, Copy)]
struct Meter {
    spent: i64,
    held: i64,
    limit: Option<i64>,
}

impl Meter {
    fn remaining(&self) -> Option<i64> {
        self.limit.map(|n| {
            n.saturating_sub(self.spent)
                .saturating_sub(self.held)
                .max(0)
        })
    }
    fn json(&self) -> V {
        json!({"spent":usd(self.spent),"held":usd(self.held),"limit":self.limit.map(usd),"remaining":self.remaining().map(usd)})
    }
}

struct Window<'a> {
    period: &'a str,
    since: i64,
    reset: Option<i64>,
    meter: Meter,
}

impl<'a> Window<'a> {
    fn load(db: &Store, k: &Access, period: &'a str, ts: i64, limit: Option<i64>) -> Result<Self> {
        let since = boundary(ts, db.zone, period);
        let reset = if period == "lifetime" {
            None
        } else {
            Some(plans::cycle(0, i64::MAX, ts, &json!({"cycle":period}), db.zone)?.1)
        };
        let (spent, held) = db.query_row(
            "SELECT coalesce(sum(charged),0),coalesce(sum(hold),0)
            FROM usage_daily WHERE key=? AND accountDay>=?",
            params![k.id, since],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        Ok(Self {
            period,
            since,
            reset,
            meter: Meter { spent, held, limit },
        })
    }
    fn json(&self) -> V {
        let mut v = self.meter.json();
        v["period"] = json!(self.period);
        v["since_ms"] = json!(self.since);
        v["reset_ms"] = json!(self.reset);
        v
    }
}

fn daily(db: &Store, k: &Access, t: i64) -> Result<Vec<V>> {
    let mut day = boundary(t, db.zone, "day");
    let mut dates = Vec::with_capacity(7);
    for _ in 0..7 {
        dates.push(day);
        // Never subtract 24 hours across a DST or midnight offset change.
        day = boundary(day - 1, db.zone, "day");
    }
    let rows = db.all(
        "SELECT accountDay, sum(charged) spent, sum(hold) held
        FROM usage_daily WHERE key=? AND accountDay BETWEEN ? AND ? GROUP BY accountDay",
        params![k.id, dates[6], dates[0]],
    )?;
    // Per-key financial totals are exact. Count activity separately, with
    // bounded index walks, so a free model can still show meaningful usage.
    // Access only the daily key/time range and numeric columns. The extra
    // row distinguishes an exact 2,048 from a partial day.
    const MAX_PER_DAY: i64 = 2_048;
    let mut recent = db.prepare_cached(
        "SELECT usage IS NOT NULL,input+output FROM requests INDEXED BY request_key
         WHERE key=? AND started>=? AND started<? ORDER BY started DESC LIMIT ?",
    )?;
    let mut until = t + 1;
    let mut days = Vec::with_capacity(7);
    for day in dates {
        let row = rows.iter().find(|r| r["accountDay"] == day);
        let amount = |col: &str| usd(row.and_then(|r| r[col].as_i64()).unwrap_or(0));
        let mut recent_rows = recent.query(params![k.id, day, until, MAX_PER_DAY + 1])?;
        let (mut requests, mut reported, mut tokens, mut truncated) = (0_i64, 0_i64, 0_i64, false);
        while let Some(request) = recent_rows.next()? {
            if requests == MAX_PER_DAY {
                truncated = true;
                break;
            }
            requests += 1;
            if request.get::<_, bool>(0)? {
                reported += 1;
                // Input already includes cache reads and writes.
                tokens += request.get::<_, i64>(1)?;
            }
        }
        days.push(json!({"date":date(day,db.zone),"spent":amount("spent"),"held":amount("held"),
            "requests":requests,"tokens":tokens,"reported_requests":reported,"truncated":truncated}));
        until = day;
    }
    days.reverse();
    Ok(days)
}

// Only aliases that the same bearer can currently see in /v1/models.
// Never expose disabled models, internal lane names, prices, endpoint URLs
// or a historical model name that is no longer authorized.
fn aliases(db: &Store, k: &Access) -> Result<Vec<String>> {
    let catalog = admission::lookup(db, k, "/v1/models", &Default::default(), None)?;
    Ok(catalog["data"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .filter_map(|m| m["id"].as_str().map(str::to_owned))
        .collect())
}

fn caps(db: &Store, k: &Access, since: i64, aliases: &[String]) -> Result<V> {
    let mut result = json!({});
    let Some(caps) = k.record["modelCaps"].as_object().filter(|o| !o.is_empty()) else {
        return Ok(result);
    };
    let spend = db.all(
        "SELECT model,sum(charged) spent,sum(hold) held FROM usage_daily
        WHERE key=? AND accountDay>=? GROUP BY model",
        params![k.id, since],
    )?;
    for name in aliases {
        let Some(limit) = caps.get(name).and_then(V::as_i64) else {
            continue;
        };
        let row = spend.iter().find(|r| r["model"] == *name);
        let amount = |col: &str| row.and_then(|r| r[col].as_i64()).unwrap_or(0);
        result[name] = Meter {
            spent: amount("spent"),
            held: amount("held"),
            limit: Some(limit),
        }
        .json();
    }
    Ok(result)
}

fn compatibility(k: &Access, meter: Meter, expires: Option<i64>, aliases: &[String]) -> V {
    // New API defaults to 500,000 integer quota units per USD. One unit
    // equals 2,000 nano-USD. Round down instead of advertising extra credit.
    const UNIT: i64 = 2_000;
    let restricted = [&k.record["models"], &k.rules["models"]]
        .into_iter()
        .any(|v| v.as_array().is_some_and(|items| !items.is_empty()));
    let mut allowed = json!({});
    if restricted {
        for name in aliases {
            allowed[name] = json!(true);
        }
    }
    json!({"code":true,"success":true,"message":"ok","data":{
        "object":"token_usage","name":"NiceAPI",
        "total_granted":meter.limit.unwrap_or(0)/UNIT,
        "total_used":meter.spent/UNIT,
        "total_available":meter.remaining().unwrap_or(0)/UNIT,
        "unlimited_quota":meter.limit.is_none(),
        "model_limits":allowed,"model_limits_enabled":restricted,
        "expires_at":expires.unwrap_or(0)/1000
    }})
}

fn snapshot(db: &Store, k: &Access, legacy: bool) -> Result<V> {
    let ts = now();
    let primary = k.record["period"].as_str().unwrap_or("month");
    let mut windows = Vec::with_capacity(4);
    for period in access::PERIODS {
        // Match the key-only part of ledger::forecast, without ever reading
        // shared wallet balances, subscription details or project spending.
        let configured = if period == primary {
            k.record["budget"].as_i64()
        } else {
            k.record["windows"][period].as_i64()
        };
        let enforced = k.rules["perKey"][period].as_i64();
        let limit = configured.into_iter().chain(enforced).min();
        if period == primary || limit.is_some() {
            windows.push(Window::load(db, k, period, ts, limit)?);
        }
    }
    let main = windows
        .iter()
        .find(|w| w.period == primary)
        .ok_or_else(Error::internal)?;
    let binding = windows
        .iter()
        .filter_map(|w| w.meter.remaining().map(|n| (n, w)))
        .min_by_key(|(n, _)| *n);
    let expires = k
        .grace
        .into_iter()
        .chain(k.record["expires"].as_i64())
        .min();
    let available = aliases(db, k)?;
    if legacy {
        return Ok(compatibility(
            k,
            binding.map_or(main.meter, |(_, w)| w.meter),
            expires,
            &available,
        ));
    }
    let mut result = main.json();
    let mut extra = json!({
        "object":"key_usage","currency":"USD","zone":db.zone.name(),"as_of":ts,
        "expires":expires,"rotated":k.grace.is_some(),
        "unlimited":binding.is_none(),"effective_remaining":binding.map(|(n,_)|usd(n)),
        "binding_period":binding.map(|(_,w)|w.period),
        "windows":windows.iter().filter(|w|w.meter.limit.is_some()).map(Window::json).collect::<Vec<_>>(),
        "daily":daily(db,k,ts)?,
        "models":caps(db,k,main.since,&available)?,
        "available_models":available
    });
    if let (Some(out), Some(fields)) = (result.as_object_mut(), extra.as_object_mut()) {
        out.append(fields);
    }
    Ok(result)
}
