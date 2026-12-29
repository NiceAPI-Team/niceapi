//! Project-scoped wallet statement and usage forecast. Reading a statement
//! never rewrites the ledger. All period boundaries use the installation zone.
use crate::{
    auth::Session,
    db::{Store, boundary, date, now},
    error::{Error, Result, choice},
    filters::{field, period},
    server::Query,
};
use chrono::{Datelike, Months, TimeZone};
use rusqlite::params;
use serde_json::{Value as V, json};

fn value(d: &V, k: &str) -> Result<i64> {
    d[k].as_i64().ok_or_else(Error::internal)
}
fn day(db: &Store, t: i64) -> i64 {
    boundary(t, db.zone, "day")
}

// Keep amounts exact beyond JS safe integer limits. SQLite sums dollars and
// sub-dollar remainders separately. The API transports aggregates as nano-USD strings.
struct Flow {
    incoming: i128,
    outgoing: i128,
    count: i64,
    groups: Vec<V>,
}
fn cashflow(db: &Store, p: &str, start: i64, end: i64, kind: Option<&str>) -> Result<Flow> {
    let rows=db.all("SELECT kind,amount>0 AS positive,count(*) n,sum(amount/1000000000) whole,sum(amount%1000000000) fraction FROM movements
 WHERE project=?1 AND at>=?2 AND at<?3 AND (?4 IS NULL OR kind=?4) GROUP BY kind,positive ORDER BY n DESC,kind",params![p,start,end,kind])?;
    let (mut incoming, mut outgoing, mut count) = (0i128, 0i128, 0i64);
    let mut groups = vec![];
    for row in rows {
        let amount =
            value(&row, "whole")? as i128 * 1_000_000_000 + value(&row, "fraction")? as i128;
        if amount > 0 {
            incoming += amount
        } else {
            outgoing -= amount
        }
        count += value(&row, "n")?;
        groups.push(json!({"kind":row["kind"],"amountNano":amount.to_string(),"n":row["n"]}));
    }
    Ok(Flow {
        incoming,
        outgoing,
        count,
        groups,
    })
}

pub fn totals(db: &Store, p: &str, start: i64, end: i64, kind: Option<&str>) -> Result<V> {
    let Flow {
        incoming,
        outgoing,
        count,
        ..
    } = cashflow(db, p, start, end, kind)?;
    let net = incoming - outgoing;
    // Keep numeric keys for old clients. Above i64::MAX SQLite SUM used to fail.
    let legacy = |n: i128| {
        i64::try_from(n)
            .map(V::from)
            .unwrap_or_else(|_| V::String(n.to_string()))
    };
    Ok(
        json!({"n":count,"incoming":legacy(incoming),"outgoing":legacy(outgoing),"net":legacy(net),
    "incomingNano":incoming.to_string(),"outgoingNano":outgoing.to_string(),"netNano":net.to_string()}),
    )
}

fn movements(db: &Store, p: &str, start: i64, end: i64) -> Result<V> {
    let Flow {
        incoming,
        outgoing,
        count,
        groups,
    } = cashflow(db, p, start, end, None)?;
    let opening=db.scalar("SELECT (SELECT balance FROM movements WHERE project=? AND at<? ORDER BY at DESC,id DESC LIMIT 1)",params![p,start])?;
    let closing=db.scalar("SELECT (SELECT balance FROM movements WHERE project=? AND at<? ORDER BY at DESC,id DESC LIMIT 1)",params![p,end])?;
    let delta = opening as i128 + incoming - outgoing - closing as i128;
    Ok(
        json!({"opening":opening,"closing":closing,"count":count,"incomingNano":incoming.to_string(),"outgoingNano":outgoing.to_string(),
   "netNano":(incoming-outgoing).to_string(),"differenceNano":delta.to_string(),"groups":groups}),
    )
}

fn forecast(db: &Store, p: &str, ts: i64, w: &V, budget: Option<i64>) -> Result<V> {
    let today = day(db, ts);
    let mut starts = vec![today];
    let mut start = today;
    for _ in 0..14 {
        start = day(db, start - 1);
        starts.push(start)
    }
    starts.reverse();
    let current_month = boundary(ts, db.zone, "month");
    let local = db
        .zone
        .timestamp_millis_opt(ts)
        .single()
        .ok_or_else(Error::internal)?
        .date_naive();
    let next = local
        .with_day(1)
        .and_then(|v| v.checked_add_months(Months::new(1)))
        .ok_or_else(Error::internal)?;
    let days_left = (next - local).num_days() - 1;

    let usage=db.all("SELECT accountDay day,sum(charged) total FROM usage_daily WHERE project=? AND accountDay>=? GROUP BY accountDay ORDER BY accountDay", params![p,start])?;
    let month=db.one("SELECT coalesce(sum(charged),0) spent,coalesce(sum(hold),0) held FROM usage_daily WHERE project=? AND accountDay>=?",params![p,current_month])?;
    let wallet = db.all(
        "SELECT r.accountDay day,sum(max(0,r.charged-coalesce(c.reserved,0))) amount
 FROM requests r JOIN reservations v ON v.request=r.id LEFT JOIN coverage c ON c.request=r.id
 WHERE r.project=? AND r.started>=? GROUP BY r.accountDay",
        params![p, start],
    )?;
    let mut points = vec![];
    let (mut sum, mut paid, mut active, mut days) = (0i128, 0i128, 0i64, 0i64);
    for t in starts {
        let total = usage
            .iter()
            .find(|x| x["day"] == t)
            .and_then(|x| x["total"].as_i64())
            .unwrap_or(0);
        let cost = wallet
            .iter()
            .find(|x| x["day"] == t)
            .and_then(|x| x["amount"].as_i64())
            .unwrap_or(0);
        points.push(json!({"date":date(t,db.zone),"totalNano":total.to_string(),"walletNano":cost.to_string(),"today":t==today}));
        if t == today {
            break;
        }
        if total > 0 {
            active += 1;
        }
        if active > 0 {
            days += 1;
        }
        sum += total as i128;
        paid += cost as i128;
    }
    let ready = active >= 3;
    let actual = value(&month, "spent")? as i128;
    let held = value(&month, "held")?;
    let mean = ready.then(|| (sum + days as i128 / 2) / days as i128);
    // Today's partial usage is included without extrapolating the current hour.
    // Whole future days alone are projected. This avoids fractional-day spikes.
    let projected = mean.map(|avg| actual + avg * days_left as i128);
    let available = w["available"].as_i64().unwrap_or_default();
    let until_empty = (ready && paid > 0 && w.is_object())
        .then(|| ((available as i128 * days as i128) / paid).min(10000) as i64);
    Ok(
        json!({"points":points,"observed":days,"activeDays":active,"daysLeft":days_left,"budget":budget,
    "spentNano":actual.to_string(),"held":held,"meanNano":mean.map(|n|n.to_string()),
    "projectionNano":projected.map(|n|n.to_string()),"projectedOver":projected.zip(budget).is_some_and(|(n,b)|n>b as i128),
    "walletDays":until_empty}),
    )
}

fn checks(db: &Store, p: &str, w: &V) -> Result<V> {
    // Run full ledger checks only on explicit operator request. Keep discrepancy
    // examples bounded and never expose internal evidence to project members.
    let mut result = vec![];
    if w.is_object() {
        let balance = value(w, "balance")?;
        let total = db.scalar(
            "SELECT coalesce(sum(amount),0) FROM movements WHERE project=?",
            [p],
        )?;
        let held = value(w, "held")?;
        let reserved=db.scalar("SELECT coalesce(sum(max(0,r.hold-coalesce(c.reserved,0))),0) FROM requests r JOIN reservations v ON v.request=r.id LEFT JOIN coverage c ON c.request=r.id WHERE r.project=? AND r.hold>0",[p])?;
        for (kind, expected, actual) in [("balance", total, balance), ("reserved", reserved, held)]
        {
            result.push(json!({"kind":kind,"ok":expected==actual,"expectedNano":expected.to_string(),"actualNano":actual.to_string()}));
        }
    }
    let rules=[
 ("sequence","SELECT id AS ref FROM (SELECT id,amount,balance,lag(balance,1,0) OVER (ORDER BY id) AS prior FROM movements WHERE project=?1) WHERE prior+amount!=balance LIMIT 8"),
 ("deposits","SELECT d.id AS ref FROM deposits d LEFT JOIN movements m ON m.ref=d.id AND m.kind='deposit' WHERE d.project=?1 AND ((d.status='settled' AND (m.id IS NULL OR m.project!=d.project OR m.amount!=d.amount)) OR (d.status!='settled' AND m.id IS NOT NULL)) LIMIT 8"),
 ("purchases","SELECT b.id AS ref FROM purchases b JOIN subscriptions s ON s.id=b.id LEFT JOIN movements m ON m.ref=b.id AND m.kind='purchase' WHERE s.project=?1 AND (m.id IS NULL OR m.project!=s.project OR m.amount!=-b.amount) LIMIT 8"),
 ("returns","SELECT r.subscription AS ref FROM finance_returns r JOIN subscriptions s ON s.id=r.subscription JOIN purchases b ON b.id=r.subscription LEFT JOIN movements m ON m.ref=r.subscription AND m.kind='plan_return' WHERE r.project=?1 AND (m.id IS NULL OR s.project!=r.project OR s.cancelled IS NULL OR s.cancelled>=s.starts OR m.project!=r.project OR m.amount!=r.amount OR r.amount!=b.amount) LIMIT 8"),
 ("vouchers","SELECT v.id AS ref FROM vouchers v LEFT JOIN movements m ON m.ref=v.id AND m.kind='voucher' WHERE v.target=?1 AND v.claimed IS NOT NULL GROUP BY v.id HAVING count(m.id)!=1 OR sum(m.amount)!=v.amount OR min(m.project)!=v.target LIMIT 8"),
 ("adjustments","SELECT a.id AS ref FROM finance_adjustments a LEFT JOIN movements m ON m.ref=a.id AND m.kind IN ('credit','debit') WHERE a.project=?1 GROUP BY a.id HAVING (a.status='settled' AND (count(m.id)!=1 OR min(m.project)!=a.project OR min(m.kind)!=a.direction OR sum(m.amount)!=CASE WHEN a.direction='credit' THEN a.amount ELSE -a.amount END)) OR (a.status!='settled' AND count(m.id)!=0) LIMIT 8"),
 ("unlinked","SELECT m.ref FROM movements m WHERE m.project=?1 AND (
    (m.kind='deposit' AND NOT EXISTS(SELECT 1 FROM deposits d WHERE d.id=m.ref AND d.project=?1 AND d.status='settled')) OR
    (m.kind='purchase' AND NOT EXISTS(SELECT 1 FROM purchases b JOIN subscriptions s ON b.id=s.id WHERE b.id=m.ref AND s.project=?1)) OR
    (m.kind='plan_return' AND NOT EXISTS(SELECT 1 FROM finance_returns r WHERE r.subscription=m.ref AND r.project=?1)) OR
    (m.kind='voucher' AND NOT EXISTS(SELECT 1 FROM vouchers v WHERE v.id=m.ref AND v.target=?1 AND v.claimed IS NOT NULL))
  ) LIMIT 8"),
 ];
    for (kind, sql) in rules {
        let refs = db.all(sql, [p])?;
        result.push(json!({"kind":kind,"ok":refs.is_empty(),"examples":refs}));
    }
    Ok(json!(result))
}

pub fn read(db: &Store, s: &Session, q: &Query) -> Result<V> {
    let p = field(q, "project").unwrap_or_else(|| s.project());
    s.scope(p)?;
    let reconcile = field(q, "audit") == Some("1");
    if reconcile {
        s.admin()?;
    }
    let at = now();
    choice(
        field(q, "range").unwrap_or("month"),
        &["month", "previous", "7d", "30d", "custom", "today"],
    )?;
    let span = period(q, db.zone, at, "month")?;
    let project = db.one("SELECT id,name,budget FROM projects WHERE id=?", [p])?;
    let w = db
        .find(
            "SELECT balance,held,balance-held available FROM wallets WHERE project=?",
            [p],
        )?
        .unwrap_or(V::Null);
    let statement = movements(db, p, span.start, span.end)?;
    let forecast = forecast(db, p, at, &w, project["budget"].as_i64())?;
    let checks = if reconcile {
        checks(db, p, &w)?
    } else {
        V::Null
    };
    let review = if s.is_admin() {
        Some(db.scalar(
            "SELECT count(*) FROM finance_adjustments WHERE status='pending'",
            [],
        )?)
    } else {
        None
    };
    Ok(
        json!({"at":at,"project":project,"from":span.start,"to":span.end,"zone":db.zone.name(),"wallet":w,"statement":statement,"forecast":forecast,"checks":checks,"review":review}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forecast_uses_local_complete_days_across_dst_and_skips_sparse_history() {
        let db = Store::demo("America/New_York").unwrap();
        let at = |day| {
            db.zone
                .with_ymd_and_hms(2026, 3, day, 13, 0, 0)
                .unwrap()
                .timestamp_millis()
        };
        let put = |d, n| {
            db.execute(
                "INSERT INTO usage_daily VALUES('default','fixture','chat',?,?,0)",
                params![day(&db, at(d)), n],
            )
            .unwrap()
        };
        put(6, 2);
        put(8, 7);
        put(10, 4);
        let sparse = forecast(&db, "default", at(10), &V::Null, None).unwrap();
        assert_eq!(sparse["activeDays"], 2);
        assert!(sparse["projectionNano"].is_null());
        put(9, 3);
        let ready = forecast(&db, "default", at(10), &V::Null, Some(78)).unwrap();
        assert_eq!(ready["observed"], 4);
        assert_eq!(ready["meanNano"], "3");
        assert_eq!(ready["spentNano"], "16");
        assert_eq!(ready["projectionNano"], "79");
        assert_eq!(ready["projectedOver"], true);
        assert_eq!(ready["points"][12]["date"], "2026-03-08");
        assert_eq!(ready["points"][13]["date"], "2026-03-09");
        assert_eq!(ready["points"][14]["today"], true);
        assert!(ready["walletDays"].is_null());
    }

    #[test]
    fn movement_totals_keep_the_last_nano_across_large_turnover() {
        let db = Store::demo("UTC").unwrap();
        db.execute_batch(
            "
       WITH RECURSIVE sequence(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM sequence WHERE n<20000)
       INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note)
        SELECT 'default',n,'fixture',CASE WHEN n%2 THEN 'credit' ELSE 'debit' END,
         CASE WHEN n%2 THEN 1000000000000000 ELSE -1000000000000000 END,
         (n%2)*1000000000000000,'fixture','' FROM sequence;
       INSERT INTO movements(project,at,actor,kind,amount,balance,ref,note)
         VALUES('default',20001,'fixture','credit',1,1,'fixture','');",
        )
        .unwrap();
        let balances = movements(&db, "default", 0, 20002).unwrap();
        assert_eq!(balances["incomingNano"], "10000000000000000001");
        assert_eq!(balances["outgoingNano"], "10000000000000000000");
        assert_eq!(balances["netNano"], "1");
        assert_eq!(balances["differenceNano"], "0");
        let subset = totals(&db, "default", 0, 20002, Some("credit")).unwrap();
        assert_eq!(subset["n"], 10001);
        assert_eq!(subset["incomingNano"], balances["incomingNano"]);
        assert_eq!(subset["outgoingNano"], "0");
    }
}
