use crate::{
    access::{Access, windows},
    auth::Session,
    catalog::revision,
    crypto::id,
    db::{Store, boundary, now},
    error::{Error, Result, choice, flag, number, text},
    money::budget,
};
use chrono::{Datelike, Days, Duration, Months, TimeZone};
use chrono_tz::Tz;
use rusqlite::params;
use serde_json::{Value as V, json};
const DAY: i64 = 86_400_000;

pub fn list(db: &Store, only: bool) -> Result<Vec<V>> {
    db.all("SELECT id,name,version,terms AS 'terms:json',enabled AS 'enabled:bool',created FROM plans WHERE enabled OR ? ORDER BY enabled DESC,name",[!only])
}
pub fn save(db: &Store, actor: &str, pid: Option<&str>, d: &V) -> Result<V> {
    let old = if let Some(pid) = pid {
        db.one(
            "SELECT version,terms AS 'terms:json' FROM plans WHERE id=?",
            [pid],
        )?
    } else {
        V::Null
    };
    revision(&old, d)?;
    let name = text(d, "name", 96)?;
    let enabled = flag(d, "enabled", true)?;
    let unit = choice(d["unit"].as_str().unwrap_or("months"), &["months", "days"])?;
    let length = number(d, "length", 1, 1, if unit == "months" { 120 } else { 3650 })?;
    let cycle = choice(
        d["cycle"].as_str().unwrap_or("term"),
        &["term", "day", "week", "month", "hours"],
    )?;
    let hours = if cycle == "hours" {
        number(d, "hours", 0, 1, 8760)?
    } else {
        0
    };
    let quota = budget(&d["quota"])?
        .filter(|v| *v > 0)
        .ok_or_else(|| Error::invalid("周期额度需大于零"))?;
    let overage = choice(d["overage"].as_str().unwrap_or("stop"), &["stop", "wallet"])?;
    let price = if d.get("price").is_some() {
        budget(&d["price"])?
    } else {
        old["terms"]["price"].as_i64()
    };
    if price == Some(0) {
        return Err(Error::invalid("自助购买价格必须大于零"));
    }
    let windows = if d.get("windows").is_none() {
        old["terms"].get("windows").cloned().unwrap_or(json!({}))
    } else {
        windows(&d["windows"], "")?
    };
    let terms = json!({"unit":unit,"length":length,"cycle":cycle,"hours":hours,"quota":quota,"overage":overage,"windows":windows,"price":price});
    let id = pid.map(str::to_owned).unwrap_or_else(|| id("plan"));
    db.execute("INSERT INTO plans VALUES(?,?,1,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,terms=excluded.terms,enabled=excluded.enabled,version=plans.version+1",params![id,name,terms.to_string(),enabled,now()])?;
    db.audit(actor, "plan.save", &id, terms)?;
    Ok(json!({"id":id,"version":old["version"].as_i64().unwrap_or(0)+1}))
}
fn months_later(start: i64, count: u32, anchor: u32, zone: Tz) -> Result<i64> {
    let dt = zone
        .timestamp_millis_opt(start)
        .single()
        .ok_or_else(Error::internal)?
        .naive_local();
    let first = dt
        .with_day(1)
        .and_then(|x| x.checked_add_months(Months::new(count)))
        .ok_or_else(Error::internal)?;
    let last = first
        .checked_add_months(Months::new(1))
        .and_then(|x| x.checked_sub_days(Days::new(1)))
        .ok_or_else(Error::internal)?;
    let target = first
        .with_day(anchor.min(last.day()))
        .ok_or_else(Error::internal)?;
    (0..=1440)
        .find_map(|i| {
            zone.from_local_datetime(&(target + Duration::minutes(i)))
                .earliest()
        })
        .map(|t| t.timestamp_millis())
        .ok_or_else(Error::internal)
}
pub fn cycle(starts: i64, ends: i64, ts: i64, terms: &V, zone: Tz) -> Result<(i64, i64)> {
    let period = terms["cycle"].as_str().unwrap_or("term");
    match period {
        "term" => Ok((starts, ends)),
        "hours" => {
            let step = 3_600_000 * number(terms, "hours", 0, 1, 8760)?;
            let start = starts + (ts - starts) / step * step;
            Ok((start, (start + step).min(ends)))
        }
        "day" | "week" | "month" => {
            let start = boundary(ts, zone, period);
            let end = match period {
                "day" => boundary(start + DAY + DAY / 2, zone, period),
                "week" => boundary(start + 7 * DAY + DAY / 2, zone, period),
                _ => boundary(start + 32 * DAY, zone, period),
            };
            Ok((start.max(starts), end.min(ends)))
        }
        _ => Err(Error::internal()),
    }
}
pub fn active(db: &Store, project: &str, t: i64) -> Result<V> {
    let Some(mut data) = db.find(
        "SELECT version,fallback FROM schedules WHERE project=?",
        [project],
    )?
    else {
        return Ok(V::Null);
    };
    let sub=db.find("SELECT id,starts,ends,snapshot AS 'snapshot:json' FROM subscriptions WHERE project=?1 AND starts<=?2 AND ends>?2 AND cancelled IS NULL ORDER BY ends LIMIT 1",params![project,t])?;
    if let Some(sub) = sub {
        let terms = &sub["snapshot"]["terms"];
        let (start, end) = cycle(
            sub["starts"].as_i64().unwrap(),
            sub["ends"].as_i64().unwrap(),
            t,
            terms,
            db.zone,
        )?;
        let usage = db
            .find(
                "SELECT charged,held FROM cycles WHERE subscription=? AND start=?",
                params![sub["id"].as_str(), start],
            )?
            .unwrap_or_else(|| json!({"charged":0,"held":0}));
        let available = terms["quota"].as_i64().ok_or_else(Error::internal)?
            - usage["charged"].as_i64().unwrap()
            - usage["held"].as_i64().unwrap();
        data.as_object_mut().unwrap().extend(json!({"id":sub["id"],"active":true,"starts":sub["starts"],"ends":sub["ends"],"name":sub["snapshot"]["name"],"terms":terms,"start":start,"end":end,"charged":usage["charged"],"held":usage["held"],"available":available}).as_object().unwrap().clone());
    } else {
        data["active"] = json!(false);
        data["paused"] = json!(data["fallback"] == "pause");
    }
    Ok(data)
}
pub fn timeline(db: &Store, s: &Session, project: &str) -> Result<V> {
    s.scope(project)?;
    let ts = now();
    let refunds = crate::finance::queued(db, project, ts)?;
    let rows=db.all("SELECT t.id,t.plan,t.snapshot AS 'snapshot:json',t.starts,t.ends,t.cancelled,t.created,b.amount,r.at AS returned,
      CASE WHEN t.id=?2 AND b.amount>0 AND (b.buyer=?3 OR ?4) THEN 1 ELSE 0 END AS canReturn
      FROM subscriptions t LEFT JOIN purchases b ON b.id=t.id LEFT JOIN finance_returns r ON r.subscription=t.id
      WHERE t.project=?1 ORDER BY (t.ends>?5 AND t.cancelled IS NULL) DESC,t.starts DESC,t.created DESC LIMIT 100",params![project,refunds["tail"].as_str(),s.id,s.is_admin(),ts])?;
    let usage=db.all("SELECT c.* FROM cycles c JOIN subscriptions s ON s.id=c.subscription WHERE s.project=? ORDER BY start DESC LIMIT 100",[project])?;
    Ok(
        json!({"current":active(db,project,ts)?,"items":rows,"usage":usage,"refunds":refunds,"at":ts}),
    )
}
pub fn assign(db: &Store, actor: &str, d: &V, action: &str) -> Result<V> {
    let project = text(d, "project", 128)?;
    let schedule = db
        .find(
            "SELECT version,fallback FROM schedules WHERE project=?",
            [project],
        )?
        .unwrap_or_else(|| json!({"version":0,"fallback":"base"}));
    revision(&schedule, d)?;
    let version = schedule["version"].as_i64().unwrap() + 1;
    let fallback = choice(d["fallback"].as_str().unwrap_or("base"), &["base", "pause"])?;
    let ts = now();
    let result = if action == "stop" {
        let note = text(d, "note", 240)?;
        let refunds = crate::finance::stop_returns(db, actor, project, d, ts)?;
        let count=db.execute("UPDATE subscriptions SET cancelled=?1 WHERE project=?2 AND ends>?1 AND cancelled IS NULL",params![ts,project])?;
        if count == 0 {
            return Err(Error::conflict());
        }
        json!({"count":count,"note":note,"refunds":refunds})
    } else {
        let plan = text(d, "plan", 128)?;
        let template = db.one(
            "SELECT name,terms AS 'terms:json',version FROM plans WHERE id=? AND enabled=1",
            [plan],
        )?;
        if template["version"] != d["planVersion"] {
            return Err(Error::conflict());
        }
        let terms = &template["terms"];
        let last=db.find("SELECT ends,anchor,snapshot AS 'snapshot:json' FROM subscriptions WHERE project=? AND ends>? AND cancelled IS NULL ORDER BY ends DESC LIMIT 1",params![project,ts])?.unwrap_or(V::Null);
        let starts = last["ends"].as_i64().unwrap_or(ts);
        let anchor = if last["snapshot"]["terms"]["unit"] == "months" && terms["unit"] == "months" {
            last["anchor"].as_u64().unwrap_or(1) as u32
        } else {
            db.zone
                .timestamp_millis_opt(starts)
                .single()
                .ok_or_else(Error::internal)?
                .day()
        };
        let count = number(terms, "length", 1, 1, 3650)?;
        let ends = if terms["unit"] == "days" {
            starts + count * DAY
        } else {
            months_later(starts, count as u32, anchor, db.zone)?
        };
        if ends > ts + 3660 * DAY {
            return Err(Error::invalid("已排期套餐不能超过十年"));
        }
        let (start, end) = cycle(starts, ends, starts, terms, db.zone)?;
        let snapshot =
            json!({"name":template["name"],"terms":terms,"revision":template["version"]});
        let mut out = json!({"name":template["name"],"terms":terms,"starts":starts,"ends":ends,"start":start,"end":end,"fallback":fallback,"queued":!last.is_null()});
        if action == "preview" {
            return Ok(out);
        }
        let sid = id("sub");
        db.execute(
            "INSERT INTO subscriptions VALUES(?,?,?,?,?,?,?,NULL,?,?,?)",
            params![
                sid,
                project,
                plan,
                snapshot.to_string(),
                starts,
                ends,
                anchor,
                actor,
                text(d, "note", 240)?,
                ts
            ],
        )?;
        out["id"] = json!(sid);
        out
    };
    db.execute("INSERT INTO schedules VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET version=excluded.version,fallback=excluded.fallback",params![project,version,fallback])?;
    db.audit(
        actor,
        &format!("subscription.{action}"),
        project,
        result.clone(),
    )?;
    Ok(result)
}
pub struct Funds {
    pub sub: V,
    pub available: Option<i64>,
    pub wallet: bool,
    pub balance: i64,
    pub paused: bool,
    pub billing: String,
}
pub fn funding(db: &Store, project: &str, rules: &V, ts: i64) -> Result<Funds> {
    let sub = active(db, project, ts)?;
    let on = sub["active"] == true;
    let prepaid = rules["prepaid"] == true;
    let billing = if prepaid {
        rules["billing"].as_str().unwrap_or("auto")
    } else {
        "auto"
    };
    let overage = sub["terms"]["overage"] == "wallet";
    let paused =
        sub["paused"] == true || billing == "plan" && !on || billing == "wallet" && on && !overage;
    let wallet = prepaid && billing != "plan" && (!on || overage);
    let balance = if wallet {
        db.scalar(
            "SELECT balance-held FROM wallets WHERE project=?",
            [project],
        )?
    } else {
        0
    };
    let available = if paused {
        Some(0)
    } else if on && billing != "wallet" {
        Some(sub["available"].as_i64().unwrap() + balance)
    } else if prepaid {
        Some(balance)
    } else {
        None
    };
    Ok(Funds {
        sub,
        available,
        wallet,
        balance,
        paused,
        billing: billing.into(),
    })
}
impl Funds {
    pub fn cover(&self, amount: i64) -> i64 {
        if self.sub["active"] == true
            && self.billing != "wallet"
            && !(self.billing == "prefer_wallet" && self.wallet && self.balance >= amount)
        {
            amount.min(self.sub["available"].as_i64().unwrap_or_default())
        } else {
            0
        }
    }
}
pub fn reserve(db: &Store, key: &Access, rid: &str, amount: i64, f: &Funds) -> Result<()> {
    if f.paused {
        return Err(Error::new(
            403,
            "subscription_expired",
            "套餐已到期或当前扣费方式不可用",
        ));
    }
    if f.available.is_some_and(|n| amount > n) {
        return Err(Error::new(
            402,
            if f.sub["active"] == true {
                "subscription_limit"
            } else {
                "insufficient_balance"
            },
            "可用额度不足以预留本次请求上限",
        ));
    }
    let share = f.cover(amount);
    if f.sub["active"] == true {
        let s = &f.sub;
        let sub = s["id"].as_str().unwrap();
        let start = s["start"].as_i64().unwrap();
        db.execute("INSERT OR IGNORE INTO cycles(subscription,start,end,quota,held,charged) VALUES(?,?,?,?,0,0)",params![sub,start,s["end"].as_i64(),s["terms"]["quota"].as_i64()])?;
        if db.execute("UPDATE cycles SET held=held+?1 WHERE subscription=?2 AND start=?3 AND charged+held+?1<=quota",params![share,sub,start])?!=1{return Err(Error::conflict())}
        db.execute(
            "INSERT INTO coverage VALUES(?,?,?,?)",
            params![rid, sub, start, share],
        )?;
    }
    let rest = amount - share;
    if f.wallet && rest > 0 {
        if db.execute("UPDATE wallets SET held=held+?1,version=version+1 WHERE project=?2 AND balance-held>=?1",params![rest,key.project])?!=1{return Err(Error::new(402,"insufficient_balance","预付余额不足"))}
        db.execute(
            "INSERT INTO reservations VALUES(?,?)",
            params![rid, key.project],
        )?;
    }
    Ok(())
}
#[test]
fn february_renewal_returns_to_anchor() {
    let zone = chrono_tz::Asia::Shanghai;
    let jan = zone
        .with_ymd_and_hms(2024, 1, 31, 12, 0, 0)
        .unwrap()
        .timestamp_millis();
    let feb = months_later(jan, 1, 31, zone).unwrap();
    let mar = months_later(feb, 1, 31, zone).unwrap();
    assert_eq!(crate::db::date(feb, zone), "2024-02-29");
    assert_eq!(crate::db::date(mar, zone), "2024-03-31");
}
