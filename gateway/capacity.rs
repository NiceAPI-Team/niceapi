//! Enforcement shared by a whole project and by one application key.
//! Request counts are admissions (not successful invoices). Concurrent requests
//! spend the same rolling token allowance, even on free routes.
use crate::{
    access::{self, Access, PERIODS},
    auth::Session,
    db::{Store, boundary, now},
    error::{Error, Result, choice, number, strings, text},
};
use chrono::{Datelike, TimeZone, Timelike};
use chrono_tz::Tz;
use rusqlite::params;
use serde_json::{Value as V, json};
use std::net::IpAddr;

pub fn ensure(db: &Store) -> Result<()> {
    // Only retain reservations inside a 60-second rolling window. A restart
    // must not reset active limits. Older installs need no ledger rewrite.
    db.execute_batch("CREATE TABLE IF NOT EXISTS token_holds(request TEXT PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE, at INTEGER NOT NULL, units INTEGER NOT NULL) STRICT; CREATE INDEX IF NOT EXISTS token_holds_at ON token_holds(at);")?;
    sweep(db, now())
}
fn sweep(db: &Store, ts: i64) -> Result<()> {
    db.execute("DELETE FROM token_holds WHERE at<=?", [ts - 60_000])?;
    Ok(())
}

fn minute(value: &V, end: bool) -> Result<u32> {
    let invalid = || Error::invalid("时间请使用 24 小时制，例如 09:30");
    let v = value.as_str().ok_or_else(invalid)?;
    if v == "24:00" && end {
        return Ok(1440);
    }
    if v.len() != 5
        || !v.is_ascii()
        || &v[2..3] != ":"
        || !v[..2]
            .bytes()
            .chain(v[3..].bytes())
            .all(|n| n.is_ascii_digit())
    {
        return Err(invalid());
    }
    let h = v[..2].parse::<u32>().map_err(|_| invalid())?;
    let m = v[3..].parse::<u32>().map_err(|_| invalid())?;
    if h > 23 || m > 59 {
        return Err(invalid());
    }
    Ok(h * 60 + m)
}

fn validate(v: &V, project: bool, zone: Tz) -> Result<V> {
    let mut r = json!({});
    if v.is_null() {
        return Ok(r);
    }
    let fields = v
        .as_object()
        .ok_or_else(|| Error::invalid("调用限制需要对象格式"))?;
    if fields
        .keys()
        .any(|s| !matches!(s.as_str(), "networks" | "calls" | "tpm" | "hours" | "zone"))
    {
        return Err(Error::invalid("存在无法识别的调用限制"));
    }
    let nets = strings(&v["networks"], 80)?;
    if !nets.is_empty() {
        if project {
            return Err(Error::invalid("请在项目防护中设置来源网段"));
        }
        for n in &nets {
            access::network(n)?;
        }
        r["networks"] = json!(nets);
    }
    let tpm = number(v, "tpm", 0, 0, 1_000_000_000)?;
    if tpm > 0 {
        r["tpm"] = json!(tpm)
    }
    if !v["calls"].is_null() {
        for name in v["calls"]
            .as_object()
            .ok_or_else(|| Error::invalid("请按周期填写次数"))?
            .keys()
        {
            choice(name, &PERIODS)?;
            let count = number(&v["calls"], name, 0, 0, 1_000_000_000)?;
            if count > 0 {
                r["calls"][name] = json!(count)
            }
        }
    }
    if !v["hours"].is_null() {
        let windows = v["hours"]
            .as_array()
            .filter(|w| w.len() <= 10)
            .ok_or_else(|| Error::invalid("最多设置 10 个访问时段"))?;
        if !windows.is_empty() {
            let zone = if v.get("zone").is_some() {
                text(v, "zone", 64)?
                    .parse::<Tz>()
                    .map_err(|_| Error::invalid("请选择 IANA 时区"))?
            } else {
                zone
            };
            r["zone"] = json!(zone.name());
            let mut hours = vec![];
            for line in windows {
                let days = line["days"]
                    .as_array()
                    .filter(|v| {
                        !v.is_empty()
                            && v.len() <= 7
                            && v.iter()
                                .all(|n| n.as_u64().is_some_and(|v| (1..=7).contains(&v)))
                    })
                    .ok_or_else(|| Error::invalid("请选择至少一个星期，周一为 1，周日为 7"))?;
                let start = minute(&line["start"], false)?;
                let end = minute(&line["end"], true)?;
                if start == end {
                    return Err(Error::invalid(
                        "开始和结束时间不能相同，全天可选 00:00 到 24:00",
                    ));
                }
                hours.push(json!({"days":days,"start":line["start"],"end":line["end"]}));
            }
            r["hours"] = json!(hours)
        }
    }
    Ok(r)
}

fn in_hours(p: &V, ts: i64) -> Result<bool> {
    let Some(windows) = p["hours"].as_array() else {
        return Ok(true);
    };
    let zone = p["zone"]
        .as_str()
        .and_then(|v| v.parse::<Tz>().ok())
        .ok_or_else(Error::internal)?;
    let dt = zone
        .timestamp_millis_opt(ts)
        .single()
        .ok_or_else(Error::internal)?;
    let today = dt.weekday().number_from_monday();
    let yesterday = dt.weekday().pred().number_from_monday();
    let m = dt.hour() * 60 + dt.minute();
    for line in windows {
        let start = minute(&line["start"], false)?;
        let end = minute(&line["end"], true)?;
        let days = line["days"].as_array().ok_or_else(Error::internal)?;
        let begins = days.iter().any(|d| d == today);
        // After midnight, use the weekday the shift actually started on.
        if if start < end {
            begins && (start..end).contains(&m)
        } else {
            begins && m >= start || m < end && days.iter().any(|d| d == yesterday)
        } {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn save(db: &Store, id: &str, project: bool, data: &V) -> Result<()> {
    if let Some(v) = data.get("capacity") {
        let rules = validate(v, project, db.zone)?;
        let name = setting(id, project);
        if rules.as_object().is_none_or(|v| v.is_empty()) {
            db.execute("DELETE FROM config WHERE key=?", [name])?;
        } else {
            db.set(&name, &rules)?;
        }
    }
    Ok(())
}
fn setting(id: &str, project: bool) -> String {
    format!("capacity:{}:{id}", if project { "project" } else { "key" })
}
pub fn load(db: &Store, id: &str, project: bool) -> Result<V> {
    db.setting(&setting(id, project))
}
pub fn authorize(rules: &V, record: &V, addr: IpAddr) -> Result<()> {
    let ts = now();
    let key = &record["capacity"];
    let nets = strings(&key["networks"], 80)?;
    if !nets.is_empty()
        && !nets
            .iter()
            .any(|n| access::network(n).is_ok_and(|net| net.contains(&addr)))
    {
        return Err(Error::new(
            403,
            "key_source_denied",
            "请求来源不在密钥允许的网段内",
        ));
    }
    if !in_hours(&rules["capacity"], ts)? {
        return Err(Error::new(
            403,
            "project_outside_hours",
            "当前不在项目开放时段内",
        ));
    }
    if !in_hours(key, ts)? {
        return Err(Error::new(
            403,
            "key_outside_hours",
            "当前不在密钥开放时段内",
        ));
    }
    Ok(())
}

fn scope_usage(db: &Store, id: &str, p: &V, project: bool, ts: i64) -> Result<V> {
    if p.is_null() {
        return Ok(V::Null);
    }
    let field = if project { "project" } else { "key" };
    let mut stats = json!({"open":in_hours(p,ts)?});
    if let Some(caps) = p["calls"].as_object() {
        for (period, cap) in caps {
            let start = boundary(ts, db.zone, period);
            let count = db.scalar(
                &format!("SELECT count(*) FROM requests WHERE {field}=? AND started>=?"),
                params![id, start],
            )?;
            let limit = cap.as_i64().ok_or_else(Error::internal)?;
            stats["calls"][period] =
                json!({"used":count,"limit":limit,"remaining":(limit-count).max(0),"since":start});
        }
    }
    if let Some(tpm) = p["tpm"].as_i64() {
        // While switching on a new limit, an unknown in-flight reservation
        // conservatively occupies the window until it ends or ages out.
        let used=db.scalar(&format!("SELECT COALESCE(SUM(CASE WHEN r.status='pending' THEN coalesce(h.units,?3) WHEN r.usage IS NULL AND r.status IN ('ok','review') THEN coalesce(h.units,0) ELSE r.input+r.output END),0) FROM requests r LEFT JOIN token_holds h ON h.request=r.id WHERE r.{field}=?1 AND r.started>?2"),params![id,ts-60000,tpm])?;
        stats["tpm"] = json!({"used":used,"limit":tpm,"remaining":(tpm-used).max(0)});
    }
    Ok(stats)
}
pub fn attach(db: &Store, v: &mut V, project: bool) -> Result<()> {
    let id = text(v, "id", 128)?;
    let limits = load(db, id, project)?;
    if !limits.is_null() {
        let stats = scope_usage(db, id, &limits, project, now())?;
        if !project {
            v["capacity"] = limits;
        }
        v["capacityUsage"] = stats;
    }
    Ok(())
}
pub fn summary(db: &Store, k: &Access, ts: i64) -> Result<V> {
    Ok(
        json!({"key":scope_usage(db,&k.id,&k.record["capacity"],false,ts)?,"project":scope_usage(db,&k.project,&k.rules["capacity"],true,ts)?}),
    )
}

pub fn check(db: &Store, k: &Access, ts: i64, units: i64) -> Result<()> {
    for (project, id, p) in [
        (true, &k.project, &k.rules["capacity"]),
        (false, &k.id, &k.record["capacity"]),
    ] {
        if p["calls"].is_null() && p["tpm"].is_null() {
            continue;
        }
        let label = if project { "项目" } else { "密钥" };
        let snapshot = scope_usage(db, id, p, project, ts)?;
        for (period, name) in [
            ("day", "当日"),
            ("week", "本周"),
            ("month", "本月"),
            ("lifetime", "累计"),
        ] {
            if snapshot["calls"][period]["remaining"] == 0 {
                return Err(Error::new(
                    429,
                    if project {
                        "project_call_limit"
                    } else {
                        "key_call_limit"
                    },
                    format!("{label}{name}调用次数已用完"),
                ));
            }
        }
        if let Some(left) = snapshot["tpm"]["remaining"].as_i64()
            && units > left
        {
            return Err(Error::new(
                429,
                if project {
                    "project_token_limit"
                } else {
                    "key_token_limit"
                },
                format!(
                    "{label}最近一分钟还可用 {left} tokens，本次需预留 {units}。请缩短上下文、降低输出上限或稍后重试"
                ),
            ));
        }
    }
    Ok(())
}
pub fn hold(db: &Store, k: &Access, request: &str, ts: i64, units: i64) -> Result<()> {
    if !k.record["capacity"]["tpm"].is_null() || !k.rules["capacity"]["tpm"].is_null() {
        sweep(db, ts)?;
        db.execute(
            "INSERT INTO token_holds VALUES(?,?,?)",
            params![request, ts, units],
        )?;
    }
    Ok(())
}

/// Runs in the API writer's single transaction. A stale version, missing
/// entitlement or duplicate item cancels the whole set, including audit rows.
pub fn bulk(db: &Store, s: &Session, d: &V) -> Result<V> {
    s.edit()?;
    let project = text(d, "project", 128)?;
    s.scope(project)?;
    let action = choice(
        text(d, "action", 16)?,
        &["create", "enable", "pause", "revoke"],
    )?;
    if action == "create" {
        let names = strings(&d["names"], 25)?;
        if names.is_empty() || d["names"].as_array().is_none_or(|a| a.len() != names.len()) {
            return Err(Error::invalid("请输入 1 至 25 个互不重复的密钥名称"));
        }
        let mut results = vec![];
        let mut data = d.clone();
        for name in names {
            if db.exists(
                "SELECT 1 FROM keys WHERE project=? AND name=? AND revoked IS NULL",
                params![project, name],
            )? {
                return Err(Error::new(
                    409,
                    "duplicate_key_name",
                    format!("已有名为「{name}」的密钥，请检查是否重复提交"),
                ));
            }
            data["name"] = json!(name);
            let mut issued = access::save_key(db, s, None, None, &data)?;
            issued["name"] = data["name"].clone();
            results.push(issued);
        }
        return Ok(json!({"keys":results}));
    }
    let items = d["keys"]
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 100)
        .ok_or_else(|| Error::invalid("每批请选择 1 至 100 把密钥"))?;
    let mut seen = std::collections::HashSet::new();
    for item in items {
        let id = text(item, "id", 128)?;
        if !seen.insert(id) {
            return Err(Error::invalid("密钥列表含有重复项"));
        }
        let old=db.find("SELECT version,expires,enabled FROM keys WHERE id=? AND project=? AND revoked IS NULL",params![id,project])?.ok_or_else(Error::conflict)?;
        crate::catalog::revision(&old, item)?;
        if action == "revoke" {
            access::save_key(db, s, Some(id), Some("revoke"), item)?;
        } else {
            let enabled = action == "enable";
            if enabled && old["expires"].as_i64().is_some_and(|v| v <= now()) {
                return Err(Error::invalid("选择中含有过期密钥，请单独调整到期时间"));
            }
            db.execute(
                "UPDATE keys SET enabled=?,version=version+1 WHERE id=?",
                params![enabled, id],
            )?;
            db.audit(
                &s.name,
                if enabled { "key.enable" } else { "key.pause" },
                id,
                json!({"project":project,"batch":items.len()}),
            )?;
        }
    }
    Ok(json!({"count":items.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    fn ts(day: u32, h: u32, m: u32) -> i64 {
        Utc.with_ymd_and_hms(2026, 6, day, h, m, 0)
            .unwrap()
            .timestamp_millis()
    }
    #[test]
    fn shifts_follow_start_weekday() {
        // Mon Jun 1, Tue Jun 2
        let p=validate(&json!({"hours":[{"days":[1],"start":"22:00","end":"06:00"},{"days":[2],"start":"09:00","end":"24:00"}]}),false,chrono_tz::UTC).unwrap();
        for (t, expected) in [
            (ts(1, 2, 0), false),
            (ts(1, 21, 59), false),
            (ts(1, 22, 0), true),
            (ts(2, 5, 59), true),
            (ts(2, 6, 0), false),
            (ts(2, 9, 0), true),
            (ts(2, 23, 59), true),
            (ts(3, 0, 0), false),
        ] {
            assert_eq!(in_hours(&p, t).unwrap(), expected);
        }
    }
    #[test]
    fn no_invisible_or_ambiguous_limits() {
        for v in [
            json!({"hours":[{"days":[1],"start":"1:30","end":"02:00"}]}),
            json!({"hours":[{"days":[0],"start":"10:30","end":"02:00"}]}),
            json!({"hours":[{"days":[1],"start":"00:00","end":"00:00"}]}),
            json!({"tpm":1.0}),
            json!({"networks":["1.2.3.4/55"]}),
            json!({"calls":{"weekly":12}}),
        ] {
            assert!(validate(&v, false, chrono_tz::UTC).is_err());
        }
    }
}
