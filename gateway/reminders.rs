//! Member-only, read-time reminders. They reuse the authenticated project
//! snapshot and never become public site content or outbound notifications.
use crate::{
    access,
    auth::Session,
    crypto::sha,
    db::{Store, boundary, now},
    error::{Error, Result, choice, flag, number, text},
    money,
};
use serde_json::{Value as V, json};

const MINUTE: i64 = 60_000;
const DAY: i64 = MINUTE * 1440;

fn project(s: &Session) -> Result<&str> {
    if s.role != "member" {
        return Err(Error::forbidden());
    }
    s.project.as_deref().ok_or_else(Error::forbidden)
}

fn storage(s: &Session, pid: &str) -> String {
    format!("member:reminders:{}:{pid}", s.id)
}

// Adopt the old account-level preferences until this member customizes their
// current project. Old zero balances were also reported on non-wallet projects.
fn preferences(saved: &V, profile: &V) -> V {
    if saved["prefs"].is_object() {
        return saved["prefs"].clone();
    }
    let threshold = |name: &str, fallback: i64| {
        profile[name]
            .as_i64()
            .filter(|v| (0..=100).contains(v))
            .unwrap_or(fallback)
    };
    let wallet = money::amount(&profile["balanceAlert"])
        .ok()
        .filter(|n| *n > 0)
        .map(money::usd);
    json!({
        "percent":threshold("budgetAlert",80),"wallet":wallet,
        "planDays":threshold("planDays",3),"keyDays":threshold("expiryDays",7),
        "review":profile["review"].as_bool().unwrap_or(true)
    })
}

fn fields(v: &V, allowed: &[&str]) -> Result<()> {
    if !v
        .as_object()
        .is_some_and(|o| o.keys().all(|k| allowed.contains(&k.as_str())))
    {
        return Err(Error::invalid("只能修改当前账号的站内提醒"));
    }
    Ok(())
}

fn checked(p: &V) -> Result<V> {
    let keys = ["percent", "wallet", "planDays", "keyDays", "review"];
    fields(p, &keys)?;
    if keys.iter().any(|k| p.get(*k).is_none()) {
        return Err(Error::invalid("请完整填写提醒设置"));
    }
    Ok(json!({
        "percent":number(p,"percent",80,0,100)?,
        "wallet":money::budget(&p["wallet"])?.map(money::usd),
        "planDays":number(p,"planDays",3,0,100)?,
        "keyDays":number(p,"keyDays",7,0,100)?,
        "review":flag(p,"review",true)?
    }))
}

fn occupancy(limit: &V, spent: &V, held: &V, pct: i64) -> Option<i64> {
    let limit = limit.as_i64().filter(|n| *n > 0 && pct > 0)?;
    let used = i128::from(spent.as_i64()?.max(0)) + i128::from(held.as_i64()?.max(0));
    let ratio = used * 100 / i128::from(limit);
    (ratio >= i128::from(pct)).then_some(ratio.min(100) as i64)
}

fn upcoming(when: &V, t: i64, days: i64) -> Option<i64> {
    when.as_i64().filter(|at| *at > t && *at <= t + days * DAY)
}

fn delay_minutes(t: i64, urgent: bool, expires: Option<i64>) -> i64 {
    let limit = if urgent { 60 } else { 1440 };
    if let Some(at) = expires {
        let left = (at - t) / MINUTE;
        // Never silence the last ten minutes or hide the 24-hour escalation.
        let reserve = if at - t > DAY { 1440 } else { 10 };
        limit.min((left - reserve).max(0))
    } else {
        limit
    }
}

struct Digest<'a> {
    scope: &'a str,
    delays: &'a V,
    t: i64,
    items: Vec<V>,
}

impl Digest<'_> {
    fn add(&mut self, kind: &str, basis: V, mut item: V) {
        let expires = item["expires"].as_i64();
        let urgent = item["percent"] == 100
            || item["empty"] == true
            || expires.is_some_and(|at| at <= self.t + DAY);
        // Suppress only this occurrence. Updated credentials, a new billing
        // cycle and a newly exhausted allowance each generate a fresh event.
        let event = sha(&json!([self.scope, kind, basis, urgent]).to_string());
        let saved = &self.delays[kind];
        let until = saved["until"]
            .as_i64()
            .filter(|n| *n > self.t && saved["event"] == event);
        item["kind"] = json!(kind);
        item["event"] = json!(event);
        item["urgent"] = json!(urgent);
        item["laterUntil"] = json!(until);
        item["delayMinutes"] = json!(delay_minutes(self.t, urgent, expires));
        self.items.push(item);
    }

    fn keys(&mut self, pid: &str, keys: &V, days: i64) {
        if days == 0 {
            return;
        }
        let mut rows: Vec<_> = keys
            .as_array()
            .into_iter()
            .flatten()
            .filter(|k| k["project"] == pid && k["enabled"] == true && k["revoked"].is_null())
            .filter_map(|k| Some((upcoming(&k["expires"], self.t, days)?, k["id"].as_str()?)))
            .collect();
        rows.sort_unstable();
        if let Some((first, _)) = rows.first() {
            self.add(
                "keys",
                json!([days, rows]),
                json!({"count":rows.len(),"expires":first}),
            );
        }
    }

    fn subscription(&mut self, db: &Store, pid: &str, p: &V, prefs: &V, pct: i64) -> Result<()> {
        let sub = &p["subscription"];
        if sub["active"] != true || sub["paused"] == true {
            return Ok(());
        }
        let days = prefs["planDays"].as_i64().unwrap_or(0);
        // "end" is the next quota reset, "ends" is the actual plan expiry.
        let mut expires = upcoming(&sub["ends"], self.t, days);
        if let Some(at) = expires
            && db.exists(
                "SELECT 1 FROM subscriptions WHERE project=?1 AND cancelled IS NULL AND starts<=?2 AND ends>?2",
                rusqlite::params![pid, at],
            )?
        {
            expires = None;
        }
        let used = if p["rules"]["prepaid"] == true && p["rules"]["billing"] == "wallet" {
            None
        } else {
            occupancy(&sub["terms"]["quota"], &sub["charged"], &sub["held"], pct)
        };
        if expires.is_some() || used.is_some() {
            let cycle = used.map(|_| &sub["start"]);
            self.add(
                "plan",
                json!([sub["id"], cycle, expires, pct, days]),
                json!({"percent":used,"expires":expires}),
            );
        }
        Ok(())
    }
}

pub(crate) fn reminders(db: &Store, s: &Session, state: &V) -> Result<V> {
    let pid = project(s)?;
    let key = storage(s, pid);
    let saved = db.setting(&key)?;
    let prefs = preferences(&saved, &state["profile"]);
    let t = now();
    let p = state["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| p["id"] == pid)
        .ok_or_else(Error::forbidden)?;
    let enabled = p["enabled"] == true
        && p["rules"]["expires"]
            .as_i64()
            .is_none_or(|expires| expires > t);
    // The project list coalesces a missing wallet to zero. Never treat that
    // display fallback as real money or alert on a plan-only funding path.
    let has_wallet = p["rules"]["prepaid"] == true
        && p["wallet"]["available"].is_i64()
        && db.exists("SELECT 1 FROM wallets WHERE project=?", [pid])?;
    let mut digest = Digest {
        scope: &key,
        delays: &saved["delays"],
        t,
        items: Vec::new(),
    };
    if enabled {
        let pct = prefs["percent"].as_i64().unwrap_or(0);
        let usage = &p["usage"];
        if let Some(percent) = occupancy(&p["budget"], &usage["spent"], &usage["held"], pct) {
            digest.add(
                "budget",
                json!([boundary(t, db.zone, "month"), p["budget"], pct]),
                json!({"percent":percent}),
            );
        }
        let on_plan = p["subscription"]["active"] == true
            && p["rules"]["billing"] != "wallet"
            && p["rules"]["billing"] != "prefer_wallet"
            && p["subscription"]["available"]
                .as_i64()
                .is_some_and(|n| n > 0);
        if has_wallet
            && !on_plan
            && p["allowance"]["wallet"] == true
            && p["allowance"]["paused"] != true
            && let Some(threshold) = money::budget(&prefs["wallet"])?
            && let Some(available) = p["wallet"]["available"].as_i64()
            && available <= threshold
        {
            digest.add("wallet", json!(threshold), json!({"empty":available<=0}));
        }
        digest.subscription(db, pid, p, &prefs, pct)?;
        digest.keys(pid, &state["keys"], prefs["keyDays"].as_i64().unwrap_or(0));
    }
    if prefs["review"] == true && state["hasReview"] == true {
        digest.add("review", V::Null, json!({}));
    }
    digest.items.sort_by_key(|item| {
        (
            item["urgent"] != true,
            item["expires"].as_i64().unwrap_or(i64::MAX),
        )
    });
    Ok(json!({
        "version":saved["version"].as_i64().unwrap_or(0),"project":pid,"prefs":prefs,
        "items":digest.items,"wallet":has_wallet,"enabled":enabled,"clock":t
    }))
}

// Revalidate only on an explicit snooze or resume. A forged / stale event
// cannot hide another member's reminder or a newly rotated credential.
fn current_event(db: &Store, s: &Session, pid: &str, event: &str) -> Result<V> {
    let state = json!({
        "projects":access::projects(db,s)?,
        "profile":db.setting(&format!("profile:{}",s.id))?,
        "keys":db.all("SELECT id,project,expires,enabled AS 'enabled:bool' FROM keys
            WHERE project=? AND enabled=1 AND revoked IS NULL AND expires IS NOT NULL",[pid])?,
        "hasReview":db.exists("SELECT 1 FROM requests WHERE project=? AND status='review'",[pid])?
    });
    reminders(db, s, &state)?["items"]
        .as_array()
        .and_then(|rows| rows.iter().find(|v| v["event"] == event))
        .cloned()
        .ok_or_else(|| Error::new(409, "reminder_changed", "提醒已更新，请重新查看"))
}

pub(crate) fn save_reminders(db: &Store, s: &Session, d: &V) -> Result<V> {
    let pid = project(s)?;
    if text(d, "project", 96)? != pid {
        return Err(Error::forbidden());
    }
    let key = storage(s, pid);
    let mut saved = db.setting(&key)?;
    let version = saved["version"].as_i64().unwrap_or(0);
    if d["version"].as_i64() != Some(version) {
        return Err(Error::conflict());
    }
    let action = choice(text(d, "action", 12)?, &["save", "later", "resume"])?;
    if action == "save" {
        fields(d, &["project", "version", "action", "prefs"])?;
        saved["prefs"] = checked(&d["prefs"])?;
    } else {
        fields(d, &["project", "version", "action", "event"])?;
        let event = text(d, "event", 96)?;
        let item = current_event(db, s, pid, event)?;
        let kind = text(&item, "kind", 12)?;
        if action == "resume" {
            if item["laterUntil"].is_null() {
                return Err(Error::conflict());
            }
            if let Some(delays) = saved["delays"].as_object_mut() {
                delays.remove(kind);
            }
        } else {
            let minutes = item["delayMinutes"].as_i64().unwrap_or(0);
            if minutes <= 0 || !item["laterUntil"].is_null() {
                return Err(Error::new(
                    409,
                    "reminder_changed",
                    "已临近到期或稍后提醒已生效",
                ));
            }
            saved["delays"][kind] = json!({"event":event,"until":now()+minutes*MINUTE});
        }
    }
    saved["version"] = json!(version + 1);
    db.set(&key, &saved)?;
    if action == "save" {
        db.audit(
            &s.name,
            "profile.reminders",
            &s.id,
            json!({"project":pid,"version":version+1}),
        )?;
    }
    Ok(json!({"ok":true,"version":version+1}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotas_include_holds_and_never_treat_an_absent_limit_as_zero() {
        assert_eq!(occupancy(&json!(100), &json!(75), &json!(5), 80), Some(80));
        assert_eq!(occupancy(&json!(100), &json!(75), &json!(4), 80), None);
        for limit in [V::Null, json!(0), json!(-1)] {
            assert_eq!(occupancy(&limit, &json!(3), &json!(0), 1), None);
        }
        assert_eq!(occupancy(&json!(10), &json!(10), &json!(0), 0), None);
        assert_eq!(
            occupancy(&json!(i64::MAX), &json!(i64::MAX), &json!(1), 99),
            Some(100)
        );
    }

    #[test]
    fn pauses_are_bounded_and_never_hide_the_final_expiry_window() {
        assert_eq!(delay_minutes(0, false, None), 1440);
        assert_eq!(delay_minutes(0, true, None), 60);
        assert_eq!(delay_minutes(0, false, Some(DAY + 3 * MINUTE)), 3);
        assert_eq!(delay_minutes(0, true, Some(10 * MINUTE)), 0);
        assert_eq!(delay_minutes(0, true, Some(12 * MINUTE)), 2);
        assert_eq!(delay_minutes(0, false, Some(DAY + 30_000)), 0);
        assert_eq!(upcoming(&json!(DAY), 0, 1), Some(DAY));
        assert_eq!(upcoming(&json!(DAY), DAY, 1), None);
    }

    #[test]
    fn key_deadlines_are_grouped_and_urgent_changes_resurface() {
        let keys = json!([
            {"id":"private-one","project":"p","enabled":true,"expires":2*DAY},
            {"id":"private-two","project":"p","enabled":true,"expires":3*DAY},
            {"id":"stopped","project":"p","enabled":false,"expires":DAY},
            {"id":"removed","project":"p","enabled":true,"expires":DAY,"revoked":1},
            {"id":"unrelated","project":"other","enabled":true,"expires":DAY}
        ]);
        let read = |t, delays: &V| {
            let mut digest = Digest {
                scope: "account:project",
                delays,
                t,
                items: Vec::new(),
            };
            digest.keys("p", &keys, 3);
            assert_eq!(digest.items.len(), 1);
            digest.items.pop().unwrap()
        };
        let first = read(1, &V::Null);
        assert_eq!(first["count"], 2);
        assert_eq!(first["expires"], 2 * DAY);
        assert!(!first.to_string().contains("private-"));
        let paused = json!({"keys":{"event":first["event"],"until":DAY+100}});
        assert_eq!(read(2, &paused)["laterUntil"], DAY + 100);
        let urgent = read(DAY, &paused);
        assert_eq!(urgent["urgent"], true);
        assert!(urgent["laterUntil"].is_null());
    }
}
