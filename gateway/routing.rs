use crate::{
    access::Access,
    db::{Store, now},
    error::{Error, Result},
    money::{Usage, invoice, selection},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{Arc, Mutex},
};
use zeroize::Zeroizing;
#[path = "affinity.rs"]
mod affinity;
pub use affinity::{Continuity, enabled as affinity_enabled};

/// Never derive Debug or Serialize here: this struct holds the decrypted upstream token.
pub struct Lane {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub profile: String,
    pub quota_project: String,
    pub base: String,
    pub key: Zeroizing<String>,
    pub remote: String,
    pub dialect: String,
    pub cost: Option<V>,
    pub timeout: u64,
    pub version: i64,
    pub parallel: i64,
    pub rpm: i64,
    pub tpm: i64,
    pub weight: i64,
    pub priority: i64,
    pub constraints: V,
}
fn n(v: &V, k: &str, default: i64) -> i64 {
    v[k].as_i64().unwrap_or(default)
}
fn st(v: &V, k: &str) -> String {
    v[k].as_str().unwrap_or_default().to_owned()
}
pub fn lanes(
    db: &Store,
    m: &V,
    k: Option<&Access>,
    spec: &str,
    quantity: i64,
) -> Result<Vec<Lane>> {
    lanes_at(db, m, k, spec, quantity, now())
}
pub fn lanes_at(
    db: &Store,
    m: &V,
    k: Option<&Access>,
    spec: &str,
    quantity: i64,
    price_time: i64,
) -> Result<Vec<Lane>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for l in m["lanes"].as_array().ok_or_else(Error::internal)? {
        let channel = st(l, "channel");
        if k.is_some_and(|key| !key.channel(&channel)) {
            continue;
        }
        for ch in db.all("SELECT id,name,provider,url,secret,timeout,version,parallel,limits AS 'limits:json' FROM channels WHERE id=?1 AND enabled=1 AND archived=0",params![channel])?{
            let id=st(&ch,"id");
            if !seen.insert(id.clone())||k.is_some_and(|key|!key.channel(&id)){continue}
            let secret=st(&ch,"secret");
            if secret.is_empty(){continue}
            let cost=if l["cost"].is_null(){None}else{Some(crate::bands::at(&selection(&l["cost"],spec,quantity)?,price_time)?)};
            out.push(Lane{
                key:Zeroizing::new(db.vault.open(&secret,&id)?),id,name:st(&ch,"name"),provider:st(&ch,"provider"),base:st(&ch,"url"),
                profile:st(&ch["limits"],"profile"),quota_project:st(&ch["limits"],"quotaProject"),
                remote:st(l,"upstream"),dialect:st(l,"dialect"),cost,timeout:n(&ch,"timeout",90).clamp(2,600) as u64,version:n(&ch,"version",1),
                parallel:n(&ch,"parallel",32),rpm:n(&ch["limits"],"rpm",0),tpm:n(&ch["limits"],"tpm",0),
                weight:n(l,"weight",100),priority:n(l,"priority",1),constraints:l["constraints"].clone()
            });
        }
    }
    Ok(out)
}
#[derive(Debug, Clone, Default)]
pub struct Sample {
    pub active: bool,
    pub at: i64,
    pub latency: i64,
    pub first: Option<i64>,
    pub output: Option<i64>,
    pub tps: Option<f64>,
    pub success: bool,
    pub retry_ms: i64,
}
#[derive(Default)]
struct Metrics {
    count: i64,
    ttft: Option<i64>,
    response: Option<i64>,
    tps: Option<f64>,
    error: f64,
}
impl Metrics {
    fn capture(list: Option<&VecDeque<Sample>>, since: i64) -> Self {
        let mut first = vec![];
        let mut elapsed = vec![];
        let mut speed = vec![];
        let (mut count, mut failures) = (0, 0);
        for row in list.into_iter().flatten().filter(|s| s.at >= since) {
            count += 1;
            if !row.success {
                failures += 1;
                continue;
            }
            if let Some(ttft) = row.first {
                first.push(ttft)
            }
            elapsed.push(row.latency);
            if let Some(tps) = row.tps {
                speed.push(tps)
            }
        }
        let percentile = |mut samples: Vec<i64>| {
            samples.sort_unstable();
            samples
                .get((samples.len() * 9).div_ceil(10).saturating_sub(1))
                .copied()
        };
        speed.sort_by(f64::total_cmp);
        Self {
            count,
            ttft: percentile(first),
            response: percentile(elapsed),
            tps: speed.get(speed.len() / 2).copied(),
            error: if count > 0 {
                100.0 * failures as f64 / count as f64
            } else {
                0.0
            },
        }
    }
    fn json(&self) -> V {
        json!({"samples":self.count,"ttft":self.ttft,"response":self.response,"tps":self.tps,"errorRate":self.error})
    }
}
#[derive(Default)]
struct Channel {
    version: i64,
    in_flight: i64,
    failures: i64,
    until: i64,
    half: bool,
    window: VecDeque<(i64, i64)>,
    tokens: i64,
    samples: HashMap<String, VecDeque<Sample>>,
}
impl Channel {
    fn prune(&mut self, t: i64) {
        while self.window.front().is_some_and(|(at, _)| *at <= t - 60_000) {
            if let Some((_, tokens)) = self.window.pop_front() {
                self.tokens -= tokens
            }
        }
    }
    fn record(&mut self, name: &str, s: Sample) {
        let list = self.samples.entry(name.to_owned()).or_default();
        if list.len() >= 48 {
            list.pop_front();
        }
        list.push_back(s);
    }
}
#[derive(Default)]
pub struct Routes(Mutex<HashMap<String, Channel>>, Mutex<affinity::History>);
pub struct RouteQuery<'a> {
    pub model: &'a V,
    pub policy: &'a str,
    pub lanes: &'a [Lane],
    pub stream: bool,
    pub sample: Usage,
    pub tried: &'a HashSet<String>,
    pub seed: &'a str,
    pub continuity: Option<Continuity<'a>>,
    pub exclusions: &'a HashMap<String, String>,
    pub ceiling: Option<i64>,
}
/// Estimate only the generation part of an adaptive stream. The request
/// itself, billing, limits, and capacity reservations always retain the cap.
#[derive(Clone, Copy)]
struct Horizon {
    tokens: i64,
    samples: usize,
    p75: Option<i64>,
}
fn horizon(
    map: &HashMap<String, Channel>,
    q: &RouteQuery,
    tag: &str,
    since: i64,
) -> Option<Horizon> {
    if !q.stream
        || q.policy != "adaptive"
        || !matches!(
            q.model["kind"].as_str(),
            Some("chat" | "responses" | "completion")
        )
    {
        return None;
    }
    let maximum = q.sample.output.max(1);
    let mut lengths = Vec::new();
    let tuning = &q.model["tuning"];
    if tuning["learnOutput"] == true {
        for lane in q.lanes {
            if lane.weight == 0 || q.exclusions.contains_key(&lane.id) {
                continue;
            }
            let Some(samples) = map
                .get(&lane.id)
                .filter(|s| s.version == lane.version)
                .and_then(|c| c.samples.get(tag))
            else {
                continue;
            };
            lengths.extend(
                samples
                    .iter()
                    .filter(|s| s.at >= since && s.success && !s.active && s.first.is_some())
                    .filter_map(|s| s.output.filter(|value| *value > 0)),
            );
        }
    }
    let samples = lengths.len();
    let minimum = n(tuning, "minSamples", 3).clamp(3, 40) as usize;
    let p75 = if samples >= minimum {
        let index = (samples * 3).div_ceil(4) - 1;
        Some(*lengths.select_nth_unstable(index).1)
    } else {
        None
    };
    Some(Horizon {
        samples,
        p75,
        tokens: maximum.min(p75.unwrap_or(2048)),
    })
}

fn completion(tokens: i64, first: f64, rate: f64) -> f64 {
    first + tokens.saturating_sub(1).max(0) as f64 * 1000.0 / rate.max(0.1)
}

pub struct Lease {
    book: Arc<Routes>,
    pub index: usize,
    channel: String,
    model: String,
    version: i64,
    probe: bool,
    pending: Option<affinity::Pending>,
    pub reason: String,
}
impl Lease {
    pub fn report(&self, s: Sample) {
        let mut map = self.book.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(st) = map.get_mut(&self.channel) else {
            return;
        };
        if self.version != st.version {
            return;
        }
        if s.success {
            if st.until == 0 || self.probe {
                st.failures = 0;
                st.until = 0;
            }
        } else {
            st.failures = (st.failures + 1).min(12);
            if st.failures >= 2 || self.probe || s.retry_ms > 0 {
                let cooldown = if s.retry_ms > 0 {
                    s.retry_ms.clamp(1_000, 600_000)
                } else {
                    (2000_i64 << st.failures.min(6)).min(120_000)
                };
                st.until = s.at + cooldown;
            }
        }
        if !s.active
            && let Some(pending) = &self.pending
        {
            self.book
                .1
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .report(pending, &self.channel, self.version, s.success);
        }
        st.record(&self.model, s)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Some(s) = self
            .book
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(&self.channel)
        {
            s.in_flight = (s.in_flight - 1).max(0);
            if self.probe && s.version == self.version {
                s.half = false
            }
        }
    }
}
struct Rank {
    index: usize,
    degraded: bool,
    reason: Option<String>,
    breach: bool,
    priority: i64,
    cold: bool,
    score: f64,
    lottery: f64,
    data: V,
}
impl Routes {
    pub fn restore(db: &Store) -> Result<Self> {
        let book = Self::default();
        // Restore each attempt independently. A fast fallback must not inherit
        // the preceding lane's timeout. Discard samples from a different
        // upstream mapping, credential revision or outdated monitor plan.
        let cutoff = now() - 86_400_000;
        let mut current = HashMap::new();
        for c in db.all(
            "SELECT id,version FROM channels WHERE enabled=1 AND archived=0",
            [],
        )? {
            current.insert(st(&c, "id"), n(&c, "version", 0));
        }
        let mut aliases = HashMap::new();
        for m in db.all(
            "SELECT name,lanes AS 'lanes:json' FROM models WHERE enabled=1 AND archived=0",
            [],
        )? {
            let mut remotes = HashMap::new();
            for l in m["lanes"].as_array().into_iter().flatten() {
                remotes.insert(st(l, "channel"), st(l, "upstream"));
            }
            aliases.insert(st(&m, "name"), remotes);
        }
        let rows=db.all("SELECT model,ended,output,stream,trail AS 'trail:json' FROM requests WHERE started>=? AND ended IS NOT NULL AND channel IS NOT NULL ORDER BY started DESC LIMIT 4000",[cutoff])?;
        let mut recent = Vec::new();
        for r in &rows {
            let name = st_name(r);
            let Some(remotes) = aliases.get(&name) else {
                continue;
            };
            for a in r["trail"].as_array().into_iter().flatten() {
                let ch = st(a, "channel");
                let ver = n(a, "version", 0);
                if current.get(&ch) != Some(&ver)
                    || !remotes.contains_key(&ch)
                    || a["upstream"]
                        .as_str()
                        .is_some_and(|remote| remote != remotes[&ch])
                {
                    continue;
                }
                if !matches!(a["status"].as_str(), Some("ok" | "failed"))
                    || matches!(
                        a["error"].as_str(),
                        Some("cancelled" | "upstream_rejected" | "content_filtered")
                    )
                    || a["sent"] == false
                {
                    continue;
                }
                recent.push((
                    ch,
                    ver,
                    name.clone(),
                    Sample {
                        at: n(r, "ended", 0),
                        latency: n(a, "elapsed", 0),
                        first: a["ttft"].as_i64(),
                        output: if r["stream"] == 1 {
                            r["output"].as_i64()
                        } else {
                            None
                        },
                        tps: a["tps"].as_f64(),
                        success: a["status"] == "ok",
                        ..Sample::default()
                    },
                ));
            }
        }
        for row in db.all("SELECT m.model,m.channel,m.channelVersion,x.ended,x.elapsed,x.ttft,x.tps,x.status FROM measurements x JOIN monitors m ON m.id=x.monitor AND m.version=x.version JOIN channels c ON c.id=m.channel AND c.version=m.channelVersion JOIN models z ON z.name=m.model AND z.version=m.modelVersion WHERE m.enabled=1 AND c.enabled=1 AND z.enabled=1 AND c.archived=0 AND z.archived=0 AND json_extract(m.config,'$.participate')=1 AND x.ended>? AND x.status IN ('ok','failed') ORDER BY x.ended DESC LIMIT 1200",[cutoff])?{
            recent.push((st(&row,"channel"),n(&row,"channelVersion",0),st_name(&row),Sample{active:true,at:n(&row,"ended",0),latency:n(&row,"elapsed",0),first:row["ttft"].as_i64(),tps:row["tps"].as_f64(),success:row["status"]=="ok",..Sample::default()}));
        }
        recent.sort_by_key(|r| r.3.at);
        for (channel, version, name, sample) in recent {
            book.observe(&channel, version, &name, sample)
        }
        Ok(book)
    }
    pub fn health(&self) -> V {
        let mut entries = json!({});
        let t = now();
        for (id, s) in self.0.lock().unwrap_or_else(|e| e.into_inner()).iter_mut() {
            s.prune(t);
            let state = if s.until > t {
                "cooling"
            } else if s.until > 0 {
                "probe"
            } else if s.failures > 0 {
                "degraded"
            } else if s.samples.is_empty() {
                "unknown"
            } else {
                "healthy"
            };
            let mut models = json!({});
            for (name, v) in &s.samples {
                models[name] = Metrics::capture(Some(v), t - 900_000).json()
            }
            entries[id] = json!({"state":state,"until":s.until,"failures":s.failures,"inFlight":s.in_flight,"rpm":s.window.len(),"tpm":s.tokens,"models":models});
        }
        entries
    }
    pub fn reset(&self, id: &str) {
        if let Some(s) = self.0.lock().unwrap_or_else(|e| e.into_inner()).get_mut(id) {
            s.until = 0;
            s.failures = 0;
            s.samples.clear();
            s.half = false;
        }
        self.1.lock().unwrap_or_else(|e| e.into_inner()).forget(id);
    }
    pub fn observe(&self, channel: &str, version: i64, model: &str, sample: Sample) {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let s = all.entry(channel.to_string()).or_default();
        if s.version == 0 || s.version == version {
            if sample.active && sample.success && s.half {
                s.failures = 0;
                s.until = 0;
            }
            if sample.retry_ms > 0 {
                s.until = sample.at + sample.retry_ms.min(300_000)
            }
            s.version = version;
            s.record(model, sample)
        }
    }
    pub fn forget_checks(&self, model: &str, channel: &str) {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        for (id, s) in all.iter_mut() {
            if (id == channel || channel.is_empty())
                && let Some(list) = s.samples.get_mut(model)
            {
                list.retain(|v| !v.active)
            }
        }
    }
    /// Background checks yield to user traffic and consume real RPM/TPM slots.
    pub fn probe(self: &Arc<Self>, l: &Lane, model: &str, tokens: i64) -> Option<Lease> {
        let t = now();
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let s = map.entry(l.id.clone()).or_default();
        s.prune(t);
        if s.in_flight > 0
            || s.until > t
            || s.half
            || s.version > l.version
            || l.rpm > 0 && s.window.len() as i64 >= l.rpm
            || l.tpm > 0 && s.tokens + tokens > l.tpm
        {
            return None;
        }
        if s.version > 0 && s.version < l.version {
            s.samples.clear();
            s.until = 0;
            s.failures = 0;
        }
        s.version = l.version;
        s.in_flight += 1;
        s.tokens += tokens;
        s.window.push_back((t, tokens));
        let probe = s.until != 0;
        if probe {
            s.half = true
        }
        Some(Lease {
            book: self.clone(),
            index: 0,
            channel: l.id.clone(),
            model: model.to_owned(),
            version: l.version,
            probe,
            pending: None,
            reason: "线路实测".into(),
        })
    }
    fn rank(
        map: &mut HashMap<String, Channel>,
        q: &RouteQuery,
        preview: bool,
    ) -> Result<Vec<Rank>> {
        let tuning = &q.model["tuning"];
        let tag = q.model["name"].as_str().unwrap_or("");
        let t = now();
        let auto = matches!(q.policy, "latency" | "throughput" | "adaptive" | "economy");
        let window = n(tuning, "window", 900).clamp(60, 86400) * 1000;
        let projected_length = horizon(map, q, tag, t - window);
        let mut rows = Vec::new();
        for (i, l) in q.lanes.iter().enumerate() {
            let s = map.entry(l.id.clone()).or_default();
            if s.version > 0 && s.version < l.version {
                s.samples.clear();
                s.until = 0;
                s.half = false;
                s.failures = 0;
            }
            s.version = s.version.max(l.version);
            s.prune(t);
            let metrics = Metrics::capture(s.samples.get(tag), t - window);
            let mut flags = Vec::new();
            let latency = if q.stream {
                metrics.ttft.or(metrics.response)
            } else {
                metrics.response
            };
            let cold = metrics.count < n(tuning, "minSamples", 3).clamp(1, 40);
            if auto && !cold {
                if latency.is_some_and(|tt| tt > n(tuning, "maxLatency", 1800)) {
                    flags.push(if q.model["kind"] == "realtime" {
                        "建连耗时超标"
                    } else if q.stream {
                        "首字延迟超标"
                    } else {
                        "响应耗时超标"
                    })
                }
                if q.stream
                    && metrics
                        .tps
                        .is_some_and(|v| v < n(tuning, "minSpeed", 20) as f64)
                {
                    flags.push("生成速度不足")
                }
                if metrics.error > n(tuning, "maxError", 15) as f64 {
                    flags.push("近期失败率过高")
                }
            }
            let projected = q.sample.total_in() + q.sample.output;
            let cost = l
                .cost
                .as_ref()
                .map(|r| invoice(r, q.sample))
                .transpose()?
                .map(|v| v.amount);
            let reason = if let Some(r) = q.exclusions.get(&l.id) {
                Some(r.as_str())
            } else if !flags.is_empty() && tuning["fallback"] == "strict" {
                Some("未达到服务目标")
            } else if q.tried.contains(&l.id) {
                Some("本次已尝试")
            } else if l.version < s.version {
                Some("渠道配置已更新")
            } else if l.weight == 0 {
                Some("权重为零")
            } else if s.until > t || s.half {
                Some("故障冷却中")
            } else if s.in_flight >= l.parallel {
                Some("渠道并发已满")
            } else if l.rpm > 0 && s.window.len() as i64 >= l.rpm {
                Some("渠道 RPM 已满")
            } else if l.tpm > 0 && s.tokens + projected > l.tpm {
                Some("渠道 TPM 已满")
            } else if matches!(q.policy, "cost" | "economy") && cost.is_none() {
                Some("缺少采购价")
            } else if q.ceiling.is_some_and(|max| cost.is_none_or(|v| v > max)) {
                Some("超出本次采购上限")
            } else {
                None
            };
            let v = latency.unwrap_or(n(tuning, "maxLatency", 1800)) as f64;
            let rate = metrics
                .tps
                .unwrap_or(n(tuning, "minSpeed", 20).max(20) as f64)
                .max(0.1);
            let load = s.in_flight as f64 / (l.parallel.max(1) as f64);
            let penalty = (1.0 + load * 1.5) * (1.0 + metrics.error / 25.0);
            let score = match q.policy {
                "economy" | "cost" => cost.unwrap_or(i64::MAX) as f64,
                "throughput" if q.stream => 100000.0 / rate * penalty,
                "adaptive" if q.stream => {
                    projected_length.map_or(v, |h| completion(h.tokens, v, rate)) * penalty
                }
                "latency" | "adaptive" | "throughput" => v * penalty,
                _ => 0.0,
            };
            let pick = if q.policy == "sticky" && !q.seed.is_empty() {
                let digest = crate::crypto::sha(&format!("{}:{}", q.seed, l.id));
                (u64::from_str_radix(&digest[..12], 16).unwrap_or(1) as f64 + 1.0)
                    / 281474976710657.0
            } else if preview {
                0.5
            } else {
                rand::random::<f64>().max(f64::MIN_POSITIVE)
            };
            let pressure = if q.policy == "balanced" {
                (s.in_flight + 1) as f64 * (s.failures + 1) as f64 * v.max(50.0).sqrt()
            } else {
                1.0
            };
            let lottery = -pick.ln() * pressure / (l.weight.max(1) as f64);
            let finish = projected_length.and_then(|h| {
                let first = metrics.ttft? as f64;
                if h.tokens == 1 {
                    return Some(first.round() as i64);
                }
                let rate = metrics.tps.filter(|s| *s > 0.0)?;
                Some(completion(h.tokens, first, rate).round() as i64)
            });
            rows.push(Rank{index:i,degraded:s.failures>0||s.until!=0,reason:reason.map(str::to_owned),breach:!flags.is_empty(),priority:l.priority,cold:auto&&cold,score,lottery,
                data:json!({"channel":l.id,"name":l.name,"upstream":l.remote,"priority":l.priority,"weight":l.weight,"metrics":metrics.json(),"score":score.round(),"finishMs":finish,"horizon":projected_length.map(|h|json!({"tokens":h.tokens,"p75":h.p75,"samples":h.samples})),"flags":flags,"cold":cold,"reason":reason,"estimate":cost,"inFlight":s.in_flight,"rpm":s.window.len(),"tpm":s.tokens})});
        }
        let explore = auto
            && !preview
            && rand::random::<u32>() % 100 < (n(tuning, "explore", 3).clamp(0, 25) as u32);
        rows.sort_by(|a, b| {
            a.reason
                .is_some()
                .cmp(&b.reason.is_some())
                .then(a.breach.cmp(&b.breach))
                .then(b.priority.cmp(&a.priority))
                .then_with(|| {
                    if explore {
                        b.cold.cmp(&a.cold)
                    } else {
                        a.cold.cmp(&b.cold)
                    }
                })
                .then_with(|| {
                    if a.cold && b.cold && !matches!(q.policy, "economy" | "cost") {
                        std::cmp::Ordering::Equal
                    } else {
                        a.score.total_cmp(&b.score)
                    }
                })
                .then_with(|| a.lottery.total_cmp(&b.lottery))
        });
        Ok(rows)
    }
    fn prefer(&self, q: &RouteQuery, rows: &mut [Rank]) -> Option<affinity::Decision> {
        q.continuity?;
        if !q.tried.is_empty() && matches!(q.continuity, Some(Continuity::Scoped(_))) {
            return None;
        }
        self.1
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .apply(q, rows)
    }
    pub fn preview(&self, q: &RouteQuery) -> Result<V> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut rows = Self::rank(&mut map, q, true)?;
        let decision = self.prefer(q, &mut rows);
        let selected = rows
            .iter()
            .find(|r| r.reason.is_none())
            .map(|r| q.lanes[r.index].id.as_str());
        Ok(
            json!({"selected":selected,"policy":q.policy,"continuity":decision.map(|d|json!({"state":d.code,"message":d.message})),"rows":rows.into_iter().map(|r|r.data).collect::<Vec<_>>() }),
        )
    }
    pub fn acquire(self: &Arc<Self>, q: &RouteQuery) -> Result<Lease> {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut rows = Self::rank(&mut map, q, false)?;
        let decision = self.prefer(q, &mut rows);
        let row = rows
            .iter()
            .find(|r| r.reason.is_none())
            .ok_or_else(|| Error::new(503, "no_route", "没有满足当前策略的可用线路"))?;
        let l = &q.lanes[row.index];
        let s = map.get_mut(&l.id).unwrap();
        s.in_flight += 1;
        let probe = s.until != 0;
        if probe {
            s.half = true
        }
        let tokens = q.sample.total_in() + q.sample.output;
        s.tokens += tokens;
        s.window.push_back((now(), tokens));
        let reason = if probe {
            "冷却结束，试探恢复"
        } else if row.breach {
            "全部线路未达目标，降级选路"
        } else if let Some(d) = decision {
            d.message
        } else if row.cold {
            "正在积累样本"
        } else {
            match q.policy {
                "adaptive" if row.data["horizon"]["p75"].is_number() => {
                    "按近期输出长度和线路表现选路"
                }
                "throughput" => "优先生成速度",
                "latency" if q.model["kind"] == "realtime" => "优先建连耗时",
                "latency" => "优先首字延迟",
                "cost" | "economy" => "优先采购成本",
                "sticky" => "会话粘性",
                "weighted" => "按权重分配",
                _ => "优先综合表现",
            }
        };
        Ok(Lease {
            book: self.clone(),
            index: row.index,
            channel: l.id.clone(),
            model: st_name(q.model),
            version: l.version,
            probe,
            pending: affinity::Pending::new(q),
            reason: reason.into(),
        })
    }
}
fn st_name(r: &V) -> String {
    r["model"]
        .as_str()
        .or(r["name"].as_str())
        .unwrap_or_default()
        .to_owned()
}
#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn lane(id: &str) -> Lane {
        Lane {
            id: id.into(),
            name: id.into(),
            provider: "openai".into(),
            profile: String::new(),
            quota_project: String::new(),
            base: String::new(),
            key: Zeroizing::new(String::new()),
            remote: "test".into(),
            dialect: String::new(),
            cost: None,
            timeout: 60,
            version: 1,
            parallel: 8,
            rpm: 0,
            tpm: 0,
            weight: 1,
            priority: 1,
            constraints: V::Null,
        }
    }
    #[test]
    fn same_session_only_favours_close_healthy_peers() {
        let routes = Routes::default();
        let lanes = [
            lane("early"),
            lane("peer"),
            lane("slower"),
            Lane {
                priority: 0,
                ..lane("fallback")
            },
        ];
        for (id, ms) in [
            ("early", 100),
            ("peer", 112),
            ("slower", 113),
            ("fallback", 20),
        ] {
            routes.observe(
                id,
                1,
                "test",
                Sample {
                    success: true,
                    at: now(),
                    latency: ms,
                    ..Default::default()
                },
            );
        }
        let model = json!({"name":"test","kind":"chat","tuning":{"sessionMinutes":15,"sessionSlack":12,"minSamples":1}});
        let mut q = RouteQuery {
            model: &model,
            policy: "adaptive",
            lanes: &lanes,
            stream: false,
            sample: Usage::default(),
            tried: &HashSet::new(),
            exclusions: &HashMap::new(),
            seed: "",
            ceiling: None,
            continuity: None,
        };
        assert_eq!(routes.preview(&q).unwrap()["selected"], "early");
        for (previous, expected, decision) in [
            ("early", "early", "optimal"),
            ("peer", "peer", "reused"),
            ("slower", "early", "slower"),
            ("fallback", "early", "priority"),
        ] {
            q.continuity = Some(Continuity::Simulate(previous));
            let v = routes.preview(&q).unwrap();
            assert_eq!(v["selected"], expected);
            assert_eq!(v["continuity"]["state"], decision);
        }
        q.continuity = Some(Continuity::Simulate("peer"));
        let blocked = HashMap::from([("peer".into(), "filtered".into())]);
        q.exclusions = &blocked;
        let v = routes.preview(&q).unwrap();
        assert_eq!(v["selected"], "early");
        assert_eq!(v["continuity"]["state"], "unavailable");
        q.policy = "latency";
        assert!(routes.preview(&q).unwrap()["continuity"].is_null());
    }
    #[test]
    fn short_streams_prefer_early_words_long_streams_prefer_throughput() {
        let routes = Routes::default();
        let lanes = [lane("early"), lane("fast")];
        for (name, first, tps) in [("early", 80, 25.), ("fast", 650, 100.)] {
            for output in [5, 7, 8, 1000] {
                routes.observe(
                    name,
                    1,
                    "test",
                    Sample {
                        success: true,
                        at: now(),
                        first: Some(first),
                        tps: Some(tps),
                        output: Some(output),
                        ..Default::default()
                    },
                );
            }
            for (active, success, at) in [
                (true, true, now()),
                (false, false, now()),
                (false, true, now() - 900_000),
            ] {
                routes.observe(
                    name,
                    1,
                    "test",
                    Sample {
                        active,
                        success,
                        at,
                        first: Some(first),
                        tps: Some(tps),
                        output: Some(9000),
                        ..Default::default()
                    },
                );
            }
        }
        let base = json!({"kind":"chat","name":"test","tuning":{"maxError":50,"window":60}});
        let mut learn = base.clone();
        learn["tuning"]["learnOutput"] = json!(true);
        let mut query = RouteQuery {
            model: &base,
            policy: "adaptive",
            lanes: &lanes,
            stream: true,
            sample: Usage {
                input: 200,
                output: 512,
                ..Default::default()
            },
            tried: &HashSet::new(),
            exclusions: &HashMap::new(),
            seed: "",
            continuity: None,
            ceiling: None,
        };
        let long = routes.preview(&query).unwrap();
        assert_eq!(long["selected"], "fast");
        assert_eq!(long["rows"][0]["finishMs"], 5760);
        query.model = &learn;
        let short = routes.preview(&query).unwrap();
        assert_eq!(short["selected"], "early");
        assert_eq!(
            short["rows"][0]["horizon"],
            json!({"p75":8,"samples":8,"tokens":8})
        );
        assert_eq!(short["rows"][0]["finishMs"], 360);
        assert_eq!(query.sample.output, 512);
        query.sample.output = 1;
        assert_eq!(routes.preview(&query).unwrap()["rows"][0]["finishMs"], 80);
        query.stream = false;
        assert!(routes.preview(&query).unwrap()["rows"][0]["horizon"].is_null());
    }
}
