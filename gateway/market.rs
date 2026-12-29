//! Model discovery. Never return upstream identifiers or per-key information.
use crate::{
    access,
    auth::Session,
    catalog,
    db::{Store, now},
    error::{Error, Result, choice, flag, number, strings, text},
    money::{self, Usage},
    server::Query,
};
use serde_json::{Value as V, json};
use std::collections::BTreeMap;

pub fn attach(db: &Store, m: &mut V) -> Result<()> {
    let name = m["name"].as_str().ok_or_else(Error::internal)?;
    let card = db.setting(&format!("modelCard:{name}"))?;
    if card.is_object() {
        m["card"] = card;
    }
    Ok(())
}
pub fn publish(db: &Store, actor: &str, d: &V) -> Result<V> {
    let name = text(d, "name", 160)?;
    catalog::get(db, name)?;
    let key = format!("modelCard:{name}");
    let old = db.setting(&key)?;
    catalog::revision(&old, d)?;
    let version = old["version"].as_i64().unwrap_or(0) + 1;
    let mut card = json!({"version":version,"updated":now()});
    for (k, len) in [("vendor", 36), ("description", 150)] {
        let v = d
            .get(k)
            .map_or(Some(""), V::as_str)
            .ok_or_else(|| Error::invalid("请输入文本"))?;
        card[k] = json!(crate::status::clean(v, len)?);
    }
    let logo = choice(
        d["logo"].as_str().unwrap_or(""),
        &[
            "",
            "mark",
            "openai",
            "claude",
            "gemini",
            "deepseek",
            "qwen",
            "kimi",
            "mistral",
            "flux",
            "grok",
            "elevenlabs",
            "cohere",
            "meta",
            "zhipu",
            "perplexity",
            "google",
            "bytedance",
            "anthropic",
        ],
    )?;
    let tags = strings(&d["tags"], 6)?;
    for tag in &tags {
        crate::status::clean(tag, 14)?;
    }
    card["tags"] = json!(tags);
    card["logo"] = json!(logo);
    card["featured"] = json!(flag(d, "featured", false)?);
    card["vision"] = json!(flag(d, "vision", false)?);
    card["tools"] = json!(flag(d, "tools", false)?);
    db.set(&key, &card)?;
    db.audit(actor, "models.card", name, json!({"version":version}))?;
    Ok(card)
}

// Same price window, tier, cache and rounding semantics as actual settlement.
// A guest may only quote explicitly published models. No private model probes.
pub fn compare(db: &Store, s: Option<&Session>, d: &V) -> Result<V> {
    let names = strings(&d["models"], 4)?;
    if names.is_empty() {
        return Err(Error::invalid("请先选择模型"));
    }
    let allowed = if let Some(s) = s {
        if s.is_admin() {
            V::Null
        } else {
            access::rules(db, s.project())?["models"].clone()
        }
    } else {
        let site = crate::api::homepage(db)?;
        if site["published"] != true || site["models"].as_array().is_none_or(Vec::is_empty) {
            return Err(Error::missing());
        }
        site["models"].clone()
    };
    let usage = Usage::parse(&d["usage"])?;
    let batch = flag(d, "batch", false)?;
    let n = number(d, "requests", 1, 1, 1_000_000)?;
    let ts = now();
    let mut items = vec![];
    for name in names {
        if !access::includes(&allowed, &name) {
            return Err(Error::missing());
        }
        let m = catalog::get(db, &name)
            .map_err(|e| if e.status == 404 { Error::missing() } else { e })?;
        if m["enabled"] != true {
            return Err(Error::missing());
        }
        let card = &m["rate"];
        let option = &d["options"][&name];
        let spec = option["spec"]
            .as_str()
            .or_else(|| {
                card["values"]
                    .as_object()?
                    .keys()
                    .next()
                    .map(String::as_str)
            })
            .unwrap_or("");
        let qty = number(
            option,
            "quantity",
            if card["unit"] == "second" { 4 } else { 1 },
            1,
            if card["mode"] == "metered" {
                card["maxQuantity"].as_i64().unwrap_or(1)
            } else {
                30
            },
        )?;
        let rate = money::selection(card, spec, qty)?;
        let mut selected = crate::tariff::select(&rate, ts, batch)?;
        if let Some(s) = s
            && !s.is_admin()
        {
            crate::agreements::bind(db, s.project(), &name, ts, &mut selected)?
        }
        let bill = money::invoice(&selected, usage)?;
        // Return projected nano-USD as a decimal integer string, even above 2^53.
        let total = (i128::from(bill.amount) * i128::from(n)).to_string();
        items.push(json!({"name":name,"priceId":m["priceId"],"window":selected["priceWindow"],"amount":bill.amount,
            "totalNano":total,"agreement":selected["agreement"],"threshold":bill.threshold,"lines":bill.lines,"serviceBps":crate::tariff::service_factor(&selected,usage),"batchBps":crate::tariff::factor(&selected)}));
    }
    Ok(json!({"at":ts,"items":items}))
}

#[derive(Default)]
struct Sample {
    calls: u32,
    ok: u32,
    first: Vec<i64>,
    speed: Vec<i64>,
    recent: Vec<i64>,
}
fn pct(data: &[i64], percent: usize) -> Option<i64> {
    data.get((data.len() * percent).div_ceil(100).saturating_sub(1))
        .copied()
}

pub fn performance(db: &Store, s: &Session, q: &Query) -> Result<V> {
    let project = q.get("project").map_or(s.project(), String::as_str);
    s.scope(project)?;
    let allowed = if s.is_admin() {
        V::Null
    } else {
        access::rules(db, project)?["models"].clone()
    };
    let end = now();
    let days = match q.get("range").map(String::as_str) {
        None | Some("7d") => 7,
        Some("24h") => 1,
        Some("30d") => 30,
        _ => return Err(Error::invalid("请选择有效时间范围")),
    };
    // Limit work even for a very active project. Derive speed only from streamed
    // output, never synthetic whole-request averages or a different project's traffic.
    let mut st = db.prepare_cached(
        "SELECT model,outcome,http,error,endpoint,stream,ttft,elapsed,output
        FROM requests WHERE project=? AND started>=? ORDER BY started DESC LIMIT 10001",
    )?;
    let mut rows = st.query(rusqlite::params![project, end - days * 86_400_000_i64])?;
    let mut data = BTreeMap::<String, Sample>::new();
    let mut count = 0;
    while let Some(r) = rows.next()? {
        count += 1;
        if count > 10000 {
            break;
        }
        let model = r.get::<_, String>(0)?;
        if !access::includes(&allowed, &model) {
            continue;
        }
        let outcome = r.get::<_, Option<String>>(1)?.unwrap_or_default();
        let code = r.get::<_, Option<i64>>(2)?.unwrap_or_default();
        let error = r.get::<_, Option<String>>(3)?.unwrap_or_default();
        if code == 499
            || error == "cancelled"
            || !matches!(outcome.as_str(), "ok" | "partial" | "failed")
            || (outcome == "failed" && code < 500 && !matches!(code, 408 | 429))
            || matches!(
                r.get::<_, String>(4)?.as_str(),
                "countMessages" | "countGenerate" | "countResponses"
            )
        {
            continue;
        }
        let entry = data.entry(model).or_default();
        entry.calls += 1;
        if outcome != "ok" {
            continue;
        }
        entry.ok += 1;
        if !r.get::<_, bool>(5)? {
            continue;
        }
        if let Some(ttft) = r.get::<_, Option<i64>>(6)?.filter(|v| *v >= 0) {
            entry.first.push(ttft);
            if entry.recent.len() < 24 {
                entry.recent.push(ttft);
            }
            let spent = r.get::<_, Option<i64>>(7)?.unwrap_or_default() - ttft;
            let out = r.get::<_, i64>(8)?;
            if spent >= 50 && out > 1 {
                entry.speed.push((out - 1).saturating_mul(1000) / spent);
            }
        }
    }
    let mut items = vec![];
    for (name, mut v) in data {
        v.first.sort_unstable();
        v.speed.sort_unstable();
        v.recent.reverse();
        items.push(json!({"name":name,"requests":v.calls,"success":v.ok,"first":pct(&v.first,50),"p95":pct(&v.first,95),
            "speed":pct(&v.speed,50),"streams":v.first.len(),"decoded":v.speed.len(),"trend":v.recent}));
    }
    Ok(json!({"at":end,"days":days,"items":items,"truncated":count>10000}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nearest_rank_and_no_data() {
        assert_eq!(pct(&[], 50), None);
        assert_eq!(pct(&[10, 20, 30, 300], 50), Some(20));
        assert_eq!(pct(&[10, 20, 30, 300], 95), Some(300));
    }
}
