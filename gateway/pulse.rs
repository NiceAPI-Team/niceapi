//! Bounded, read-only traffic views. Each request contributes one path, even
//! when it took several upstream attempts. No bodies, secrets or headers here.
use crate::{
    auth::Session,
    db::{Store, boundary, now},
    error::{Error, Result},
    server::Query,
};
use serde_json::{Value as V, json};
use std::collections::BTreeMap;

const SAMPLE: usize = 6000;
const TOP: usize = 80;
#[derive(Default)]
struct Rollup {
    count: u32,
    ok: u32,
    bad: u32,
    cancelled: u32,
    inflight: u32,
    other: u32,
    review: u32,
    retried: u32,
    rescued: u32,
    charged: i64,
    tokens: i64,
    starts: Vec<i64>,
    speeds: Vec<i64>,
    last: Option<String>,
    incident: Option<String>,
}
struct Row {
    id: String,
    outcome: String,
    cancel: bool,
    review: bool,
    pending: bool,
    tries: i64,
    charged: i64,
    tokens: i64,
    first: Option<i64>,
    speed: Option<i64>,
}
fn pct(sorted: &[i64], p: usize) -> Option<i64> {
    let i = (sorted.len() * p).div_ceil(100);
    i.checked_sub(1).and_then(|idx| sorted.get(idx).copied())
}
impl Rollup {
    fn add(&mut self, r: &Row) {
        self.count += 1;
        self.charged = self.charged.saturating_add(r.charged);
        self.tokens = self.tokens.saturating_add(r.tokens);
        self.review += u32::from(r.review);
        self.retried += u32::from(r.tries > 1);
        self.last.get_or_insert_with(|| r.id.clone());
        if r.cancel {
            self.cancelled += 1;
        } else if r.pending {
            self.inflight += 1;
        } else if r.outcome == "ok" {
            self.ok += 1;
            self.rescued += u32::from(r.tries > 1);
            if let Some(v) = r.first {
                self.starts.push(v);
            }
            if let Some(v) = r.speed {
                self.speeds.push(v);
            }
        } else if matches!(r.outcome.as_str(), "failed" | "partial") {
            self.bad += 1;
        } else {
            self.other += 1;
        }
        if !r.cancel && (r.review || matches!(r.outcome.as_str(), "failed" | "partial")) {
            self.incident.get_or_insert_with(|| r.id.clone());
        }
    }
    fn finish(mut self, id: &str) -> V {
        self.starts.sort_unstable();
        self.speeds.sort_unstable();
        let net = self.ok + self.bad;
        let success = (net > 0).then(|| (self.ok as f64 * 1000.0 / net as f64).round() / 10.0);
        json!({"id":id,"requests":self.count,"tokens":self.tokens,"charged":self.charged,
 "ok":self.ok,"failed":self.bad,"success":success,"pending":self.inflight,"excluded":self.other,
 "cancelled":self.cancelled,"review":self.review,"retries":self.retried,"saved":self.rescued,
 "first":pct(&self.starts,50),"p95":pct(&self.starts,95),"streamed":self.starts.len(),
 "speed":pct(&self.speeds,50).map(|n|n as f64/10.0),"decoded":self.speeds.len(),
 "latest":self.last,"incident":self.incident})
    }
}
fn ranked(data: BTreeMap<String, Rollup>) -> Vec<V> {
    let mut ranked = data.into_iter().collect::<Vec<_>>();
    ranked.sort_by_key(|a| std::cmp::Reverse(a.1.count));
    ranked
        .into_iter()
        .take(TOP)
        .map(|(id, item)| item.finish(&id))
        .collect()
}

pub fn overview(db: &Store, s: &Session, q: &Query) -> Result<V> {
    s.admin()?;
    let end = now();
    let from = match q.get("range").map(String::as_str) {
        Some("15m") => end - 900_000,
        Some("1h") => end - 3_600_000,
        None | Some("24h") => end - 86_400_000,
        Some("today") => boundary(end, db.zone, "day"),
        Some("7d") => end - 604_800_000,
        _ => return Err(Error::invalid("时间范围无效")),
    };
    // Use an equality prefix on the scoped index rather than scanning
    // unrelated tenants while filtering a large instance.
    let keys = ["project", "model", "channel"];
    let field = q.get("by").map(String::as_str).unwrap_or("");
    let id = q.get("id").map(String::as_str).unwrap_or("");
    let filter = if field.is_empty() && id.is_empty() {
        String::new()
    } else if keys.contains(&field) && !id.is_empty() && id.len() <= 640 {
        format!(" AND {field}=?3")
    } else {
        return Err(Error::invalid("筛选字段或编号错误"));
    };
    let mut stmt=db.prepare_cached(&format!(
 "SELECT id,started,project,model,coalesce(channel,''),coalesce(outcome,''),status,http,error,stream,ttft,elapsed,input,output,charged,json_array_length(trail)
 FROM requests WHERE started>=?1 AND started<=?2 {filter}
 ORDER BY started DESC LIMIT {}",SAMPLE+1))?;
    let mut rows = if filter.is_empty() {
        stmt.query([from, end])?
    } else {
        stmt.query(rusqlite::params![from, end, id])?
    };
    let mut total = Rollup::default();
    let mut groups: [BTreeMap<String, Rollup>; 3] = Default::default();
    let mut paths = BTreeMap::<[String; 3], u32>::new();
    let mut incidents = vec![];
    let mut clipped = false;
    let mut oldest = end;
    while let Some(v) = rows.next()? {
        if total.count as usize == SAMPLE {
            clipped = true;
            break;
        }
        let dims = [v.get::<_, String>(2)?, v.get(3)?, v.get(4)?];
        let status: String = v.get(6)?;
        let http: Option<i64> = v.get(7)?;
        let error = v.get::<_, Option<String>>(8)?;
        let output: i64 = v.get(13)?;
        let first = if v.get::<_, bool>(9)? {
            v.get::<_, Option<i64>>(10)?.filter(|v| *v >= 0)
        } else {
            None
        };
        let r = Row {
            id: v.get(0)?,
            outcome: v.get(5)?,
            review: status == "review",
            pending: status == "pending",
            cancel: http == Some(499) || error.as_deref() == Some("cancelled"),
            tries: v.get::<_, Option<i64>>(15)?.unwrap_or_default(),
            charged: v.get(14)?,
            tokens: v.get::<_, i64>(12)?.saturating_add(output),
            first,
            speed: crate::quality::speed(first, output, v.get::<_, Option<i64>>(11)?.unwrap_or(0))
                .map(|v| (v * 10.0).round() as i64),
        };
        oldest = v.get(1)?;
        total.add(&r);
        for (i, k) in dims.iter().enumerate() {
            groups[i].entry(k.clone()).or_default().add(&r)
        }
        if incidents.len() < 16
            && !r.cancel
            && (r.review || matches!(r.outcome.as_str(), "failed" | "partial") || r.tries > 1)
        {
            incidents.push(
                json!({"id":r.id,"at":oldest,"project":dims[0],"model":dims[1],"channel":dims[2],
 "status":status,"outcome":r.outcome,"tries":r.tries,"error":error,"http":http}),
            )
        }
        *paths.entry(dims).or_default() += 1;
    }
    let totals = groups.each_ref().map(|g| g.len());
    let mut edges = paths.into_iter().collect::<Vec<_>>();
    edges.sort_by_key(|x| std::cmp::Reverse(x.1));
    let n = edges.len();
    let flow = edges
        .into_iter()
        .take(300)
        .map(|([p, m, c], count)| json!([p, m, c, count]))
        .collect::<Vec<_>>();
    Ok(
        json!({"from":from,"at":end,"oldest":oldest,"clipped":clipped,"totals":totals,
 "total":total.finish(""),"groups":groups.map(ranked),"paths":flow,"pathCount":n,"incidents":incidents}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn percentile_ignores_cancellations_and_missing_timings() {
        let mut acc = Rollup::default();
        let mut r = Row {
            id: "a".into(),
            outcome: "ok".into(),
            cancel: false,
            review: false,
            pending: false,
            tries: 2,
            charged: 12,
            tokens: 4,
            first: Some(110),
            speed: Some(215),
        };
        acc.add(&r);
        r.tries = 1;
        r.first = Some(240);
        acc.add(&r);
        r.cancel = true;
        r.first = Some(9900);
        acc.add(&r);
        let m = acc.finish("p");
        assert_eq!(m["first"], 110);
        assert_eq!(m["p95"], 240);
        assert_eq!(m["speed"], 21.5);
        assert_eq!(m["success"], 100.0);
        assert_eq!(m["saved"], 1);
        assert_eq!(m["cancelled"], 1);
        assert!(Rollup::default().finish("p")["first"].is_null());
    }
}
