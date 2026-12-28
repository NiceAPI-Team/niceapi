//! Request analytics are computed from a single SQLite snapshot. One streaming
//! pass per period maintains fixed-size series and sparse percentile histograms.
use crate::{
    auth::Session,
    db::{Store, now},
    error::{Error, Result, choice},
    filters::{Filter, Period, field, integer, period, prior},
    server::Query,
    statements,
};
use chrono::{Datelike, TimeZone, Timelike};
use rusqlite::{Row, params_from_iter};
use serde_json::{Value as V, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};

#[derive(Default)]
struct Histogram {
    values: BTreeMap<i64, i64>,
    n: i64,
}
impl Histogram {
    fn add(&mut self, v: Option<i64>) {
        if let Some(v) = v {
            self.n += 1;
            *self.values.entry(v).or_default() += 1;
        }
    }
    fn stats(&self, scale: i64) -> V {
        let mut result = json!({"n":self.n,"p10":null,"p50":null,"p90":null,"p95":null,"p99":null});
        let mut rank = [10, 50, 90, 95, 99].into_iter().peekable();
        let mut count = 0;
        for (&k, &n) in &self.values {
            count += n;
            while rank.peek().is_some_and(|&p| count * 100 >= p * self.n) {
                result[format!("p{}", rank.next().unwrap())] = if scale == 1 {
                    json!(k)
                } else {
                    json!(k as f64 / scale as f64)
                };
            }
        }
        result
    }
}
struct Item {
    started: i64,
    charged: i64,
    held: i64,
    input: i64,
    output: i64,
    cached: i64,
    writes: i64,
    write1h: i64,
    uncovered: i64,
    credits: i64,
    gross: i64,
    success: bool,
    failed: bool,
    cancelled: bool,
    pending: bool,
    review: bool,
    stream: bool,
    has_usage: bool,
    elapsed: Option<i64>,
    ttft: Option<i64>,
    tps: Option<i64>,
    cost: Option<i64>,
    switched: bool,
}
impl Item {
    fn read(r: &Row) -> rusqlite::Result<Self> {
        let status = r.get::<_, String>(3)?;
        let outcome = r.get::<_, String>(4)?;
        let success = outcome == "ok";
        Ok(Self {
            started: r.get(0)?,
            charged: r.get(1)?,
            held: r.get(2)?,
            success,
            failed: matches!(outcome.as_str(), "failed" | "partial"),
            cancelled: outcome == "cancelled",
            pending: status == "pending",
            review: status == "review",
            stream: r.get(5)?,
            input: r.get(6)?,
            cached: r.get(7)?,
            output: r.get(8)?,
            has_usage: r.get(9)?,
            writes: r.get(10)?,
            write1h: r.get(11)?,
            gross: r.get(12)?,
            credits: r.get(13)?,
            uncovered: r.get(14)?,
            elapsed: if success { r.get(15)? } else { None },
            ttft: if success { r.get(16)? } else { None },
            tps: if success {
                r.get::<_, Option<f64>>(17)?
                    .map(|v| (v * 10.0).round() as i64)
            } else {
                None
            },
            cost: r.get(18)?,
            switched: r.get(19)?,
        })
    }
}
#[derive(Default)]
struct Totals {
    requests: i64,
    success: i64,
    failed: i64,
    cancelled: i64,
    pending: i64,
    review: i64,
    streams: i64,
    input: i64,
    output: i64,
    cached: i64,
    cache_hits: i64,
    usage_samples: i64,
    writes: i64,
    write1h: i64,
    charged: i64,
    gross: i64,
    held: i64,
    uncovered: i64,
    credits: i64,
    elapsed: i64,
    responses: i64,
    ttft: i64,
    firsts: i64,
    tps: i64,
    speeds: i64,
    cost: i64,
    cost_samples: i64,
    known_net: i64,
    switched: i64,
    rescued: i64,
}
fn ratio(n: i64, d: i64) -> Option<f64> {
    if d == 0 {
        None
    } else {
        Some(n as f64 / d as f64)
    }
}
impl Totals {
    fn add(&mut self, i: &Item) -> Result<()> {
        self.requests += 1;
        self.success += i64::from(i.success);
        self.failed += i64::from(i.failed);
        self.cancelled += i64::from(i.cancelled);
        self.pending += i64::from(i.pending);
        self.review += i64::from(i.review);
        self.streams += i64::from(i.stream);
        self.usage_samples += i64::from(i.has_usage);
        self.cache_hits += i64::from(i.cached > 0);
        self.input += i.input;
        self.output += i.output;
        self.cached += i.cached;
        self.writes += i.writes;
        self.write1h += i.write1h;
        self.charged += i.charged;
        self.gross += i.gross;
        self.held += i.held;
        self.credits += i.credits;
        self.uncovered += i.uncovered;
        if let Some(v) = i.elapsed {
            self.elapsed += v;
            self.responses += 1
        }
        if let Some(v) = i.ttft {
            self.ttft += v;
            self.firsts += 1
        }
        if let Some(v) = i.tps {
            self.tps += v;
            self.speeds += 1
        }
        if let Some(v) = i.cost {
            self.cost += v;
            self.cost_samples += 1;
            self.known_net += i.charged
        }
        self.switched += i64::from(i.switched);
        self.rescued += i64::from(i.switched && i.success);
        if [
            self.gross,
            self.held,
            self.uncovered,
            self.cost,
            self.input,
            self.output,
        ]
        .iter()
        .any(|&v| v > 9_007_199_254_740_991)
        {
            return Err(Error::new(
                400,
                "summary_overflow",
                "统计值超出精确显示范围，请缩短统计区间",
            ));
        }
        Ok(())
    }
    fn json(&self, admin: bool) -> V {
        let mut v = json!({"requests":self.requests,"success":self.success,"successes":self.success,"failed":self.failed,"cancelled":self.cancelled,"pending":self.pending,"review":self.review,"streams":self.streams,
            "input":self.input,"output":self.output,"tokens":self.input+self.output,"cached":self.cached,"cacheHits":self.cache_hits,"usageSamples":self.usage_samples,"writes":self.writes,"write1h":self.write1h,
            "charged":self.charged,"gross":self.gross,"held":self.held,"refunded":self.gross-self.charged,"credits":self.credits,"uncovered":self.uncovered,
            "ttft":ratio(self.ttft,self.firsts),"firsts":self.firsts,"elapsed":ratio(self.elapsed,self.responses),"responses":self.responses,"tps":ratio(self.tps,self.speeds*10),"speeds":self.speeds,
            "cacheRatio":ratio(self.cached,self.input),"successRate":ratio(self.success,self.success+self.failed)});
        if admin {
            v.as_object_mut().unwrap().extend(json!({"switched":self.switched,"rescued":self.rescued,"cost":self.cost,"costSamples":self.cost_samples,"knownNet":self.known_net,
                "margin":(self.cost_samples>0).then_some(self.known_net-self.cost)}).as_object().unwrap().clone())
        }
        v
    }
}
struct PeriodStats {
    body: V,
    groups: HashMap<String, (String, Totals)>,
}
#[derive(Default)]
struct Issue {
    count: i64,
    held: i64,
    charged: i64,
    last: i64,
}
fn compute(
    db: &Store,
    s: &Session,
    q: &Query,
    p: Period,
    group: &str,
    current: bool,
) -> Result<PeriodStats> {
    let f = Filter::new(q, s, p, false, false)?;
    let admin = s.is_admin();
    let label = match group {
        "model" => "r.model",
        "endpoint" => "r.endpoint",
        "key" => "k.name||' · '||k.prefix",
        "channel" if admin => "c.name",
        "project" if admin => "p.name",
        "channel" | "project" => return Err(Error::forbidden()),
        _ => return Err(Error::invalid("分组方式无效")),
    };
    let costs = if admin {
        "r.cost,json_array_length(r.trail)>1"
    } else {
        "NULL,0"
    };
    let sql=format!("SELECT r.started,r.charged,r.hold,r.status,coalesce(r.outcome,''),r.stream,r.input,r.cached,r.output,r.usage IS NOT NULL,
         coalesce(json_extract(r.usage,'$.write'),0),coalesce(json_extract(r.usage,'$.write1h'),0),coalesce(json_extract(r.receipt,'$.amount'),r.charged),
         coalesce(json_array_length(r.receipt,'$.credits'),0),coalesce(json_extract(r.receipt,'$.uncovered'),0),r.elapsed,r.ttft,
         CASE WHEN r.stream=1 THEN json_extract(r.trail,'$[#-1].tps') END,{costs},coalesce(r.{group},''),coalesce({label},'未选中渠道'),r.error {}",f.sql);
    let start = if p.start > 0 {
        p.start
    } else {
        db.scalar(
            &format!("SELECT coalesce(min(r.started),0) {}", f.sql),
            params_from_iter(&f.args),
        )?
    };
    let start = if start == 0 { p.end } else { start };
    let bucket = ((p.end - start + 23) / 24).max(1);
    let mut stmt = db.prepare(&sql)?;
    let mut rows = stmt.query(params_from_iter(&f.args))?;
    let (mut elapsed, mut speed, mut first) = (
        Histogram::default(),
        Histogram::default(),
        Histogram::default(),
    );
    let mut totals = Totals::default();
    let mut groups = HashMap::<String, (String, Totals)>::new();
    let mut issues = HashMap::<String, Issue>::new();
    let mut slots = HashMap::<i64, i64>::new();
    let mut points: [Totals; 24] = Default::default();
    while let Some(r) = rows.next()? {
        let item = Item::read(r)?;
        totals.add(&item)?;
        let index = ((item.started - start) / bucket).clamp(0, 23) as usize;
        points[index].add(&item)?;
        let key = r.get::<_, String>(20)?;
        groups
            .entry(key)
            .or_insert((r.get(21)?, Totals::default()))
            .1
            .add(&item)?;
        elapsed.add(item.elapsed);
        speed.add(item.tps);
        first.add(item.ttft);
        if current {
            *slots.entry(item.started / 900000).or_default() += 1;
            if let Some(e) = r.get::<_, Option<String>>(22)? {
                let issue = issues.entry(e).or_default();
                issue.count += 1;
                issue.held += item.held;
                issue.charged += item.charged;
                issue.last = issue.last.max(item.started)
            }
        }
    }
    let posted = statements::posted(db, s, q, p, true)?;
    let mut body = json!({"from":start,"to":p.end,"bucket":bucket,"posted":posted,"summary":totals.json(admin),
        "quality":{"ttft":first.stats(1),"elapsed":elapsed.stats(1),"tps":speed.stats(10)},
        "points":points.iter().enumerate().map(|(i,a)|{let mut v=a.json(admin);v["idx"]=json!(i);v}).collect::<Vec<_>>()});
    body["summary"]["p95"] = body["quality"]["elapsed"]["p95"].clone();
    if current {
        let mut cells = vec![0_i64; 168];
        for (cell, count) in slots {
            if let Some(time) = db.zone.timestamp_millis_opt(cell * 900000).single() {
                cells[(time.weekday().num_days_from_monday() * 24 + time.hour()) as usize] += count
            }
        }
        let mut errors = issues.into_iter().collect::<Vec<_>>();
        errors.sort_by_key(|e| std::cmp::Reverse((e.1.count, e.1.last)));
        body["traffic"] = json!(cells);
        body["errorCount"] = json!(errors.iter().map(|e| e.1.count).sum::<i64>());
        body["errors"]=json!(errors.into_iter().take(12).map(|(code,e)|json!({"code":code,"n":e.count,"held":e.held,"charged":e.charged,"last":e.last})).collect::<Vec<_>>());
    }
    Ok(PeriodStats { body, groups })
}
pub fn summary(db: &Store, s: &Session, q: &Query) -> Result<V> {
    let group = field(q, "group").unwrap_or("model");
    let sort = choice(
        field(q, "sort").unwrap_or("charged"),
        &[
            "charged", "growth", "requests", "tokens", "cached", "refunded", "failed", "ttft",
        ],
    )?;
    let p = period(q, db.zone, now(), "today")?;
    let past = prior(q, db.zone, p)?;
    let PeriodStats { mut body, groups } = compute(db, s, q, p, group, true)?;
    let old = past
        .map(|span| compute(db, s, q, span, group, false))
        .transpose()?;
    let mut keys = groups.keys().collect::<BTreeSet<_>>();
    if let Some(x) = &old {
        keys.extend(x.groups.keys())
    }
    let mut parts = vec![];
    for id in keys {
        let cur = groups.get(id);
        let prev = old.as_ref().and_then(|previous| previous.groups.get(id));
        let previous = prev.map_or(0, |v| v.1.charged);
        let empty = Totals::default();
        let totals = cur.map_or(&empty, |v| &v.1);
        let mut row = totals.json(s.is_admin());
        row["id"] = json!(id);
        row["name"] = json!(cur.or(prev).map(|v| &v.0));
        row["previous"] = json!(old.as_ref().map(|_| previous));
        row["growth"] = json!(old.as_ref().map(|_| totals.charged - previous));
        parts.push(row);
    }
    let key = |r: &V| r[sort].as_f64().unwrap_or(f64::NEG_INFINITY);
    parts.sort_by(|a, b| {
        key(b)
            .total_cmp(&key(a))
            .then_with(|| b["requests"].as_i64().cmp(&a["requests"].as_i64()))
    });
    let page = integer(q, "page", 1, 1_000_000)? as usize;
    let size = 12;
    body["zone"] = json!(db.zone.name());
    body["previous"] = old.map_or(V::Null, |v| v.body);
    body["group"] = json!(group);
    body["sort"] = json!(sort);
    body["page"] = json!(page);
    body["size"] = json!(size);
    body["count"] = json!(parts.len());
    body["groups"] = json!(
        parts
            .into_iter()
            .skip((page - 1) * size)
            .take(size)
            .collect::<Vec<_>>()
    );
    let scope = field(q, "project").or(s.project.as_deref());
    body["totalReview"] = json!(db.scalar(
        "SELECT count(*) FROM requests WHERE status='review' AND (?1 IS NULL OR project=?1)",
        [scope]
    )?);
    Ok(body)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn percentiles_exclude_missing_samples() {
        let mut h = Histogram::default();
        assert_eq!(h.stats(1)["p90"], V::Null);
        for v in [Some(10), Some(12), None, Some(35), Some(12)] {
            h.add(v)
        }
        let s = h.stats(10);
        assert_eq!(s["n"], 4);
        assert_eq!(s["p50"], 1.2);
        assert_eq!(s["p95"], 3.5);
    }
}
