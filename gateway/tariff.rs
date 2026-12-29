//! Advanced token pricing. All calculations use integer microdollars per
//! million tokens, a basis-point factor and a single cumulative rounding.
use crate::{
    error::{Error, Result, choice, number},
    meter::EXTRAS,
    money::{self, FIELDS, Invoice, Usage, bound, canonical, units},
};
use serde_json::{Value as V, json};

pub fn tiers(rate: &V) -> impl Iterator<Item = &V> {
    std::iter::once(rate)
        .chain(rate.get("tier"))
        .chain(rate["extraTiers"].as_array().into_iter().flatten())
}
pub fn limits(rate: &V) -> Vec<i64> {
    tiers(rate)
        .skip(1)
        .filter_map(|v| v["above"].as_i64())
        .collect()
}
fn extras(raw: &V, result: &mut V) -> Result<()> {
    if !raw["extra"].is_null() {
        let entries = raw["extra"]
            .as_object()
            .ok_or_else(|| Error::invalid("细分单价须为对象"))?;
        for (key, value) in entries {
            if !EXTRAS.iter().any(|(k, _)| key == k) {
                return Err(Error::invalid("未识别的细分计价项目"));
            }
            result["extra"][key] = canonical(value)?;
        }
    }
    Ok(())
}
pub fn normalize_rates(raw: &V, result: &mut V) -> Result<()> {
    extras(raw, result)?;
    let mut previous = 0;
    let mut cards = Vec::new();
    if !raw["extraTiers"].is_null()
        && (raw["tier"].is_null() || raw["extraTiers"].as_array().is_none_or(|a| a.len() > 7))
    {
        return Err(Error::invalid(
            "请先设置第一档长上下文价格，最多可添加 8 档",
        ));
    }
    for entry in raw
        .get("tier")
        .filter(|v| !v.is_null())
        .into_iter()
        .chain(raw["extraTiers"].as_array().into_iter().flatten())
    {
        let above = number(entry, "above", 0, 1, 10_000_000)?;
        if above <= previous {
            return Err(Error::invalid("输入阈值须逐档递增，不能重复"));
        }
        if ["tier", "extraTiers", "fees", "schedule", "batch"]
            .iter()
            .any(|k| !entry[*k].is_null())
        {
            return Err(Error::invalid("附加费和批处理折扣请在基础价表中设置"));
        }
        let mut tier = money::card(entry)?;
        extras(entry, &mut tier)?;
        tier["above"] = json!(above);
        if previous == 0 {
            result["tier"] = tier
        } else {
            cards.push(tier)
        }
        previous = above;
    }
    if !cards.is_empty() {
        result["extraTiers"] = V::Array(cards)
    }
    Ok(())
}
pub fn options(raw: &V, rate: &mut V) -> Result<()> {
    if rate["mode"] != "tokens"
        && ["tier", "extraTiers", "fees", "extra"]
            .iter()
            .any(|k| !raw[*k].is_null())
    {
        return Err(Error::invalid("细分价格、阶梯和附加费用须按用量计费"));
    }
    if !raw["serviceBps"].is_null() {
        let bands = raw["serviceBps"]
            .as_object()
            .filter(|_| rate["mode"] == "tokens")
            .ok_or_else(|| Error::invalid("服务档位仅适用于按用量模型"))?;
        for key in bands.keys() {
            choice(key, &["priority", "fast", "flex", "scale", "batch"])?;
            let n = number(&raw["serviceBps"], key, 10_000, 1, 1_000_000)?;
            if n != 10_000 {
                rate["serviceBps"][key] = json!(n);
            }
        }
    }
    if !raw["fees"].is_null() {
        let map = raw["fees"]
            .as_object()
            .ok_or_else(|| Error::invalid("附加费规则无效"))?;
        for (k, v) in map {
            match k.as_str() {
                "perRequest" | "minimum" | "webSearch" | "webFetch" => {
                    let n = canonical(v)?;
                    if n != "0" {
                        rate["fees"][k] = n;
                    }
                }
                "toolLimit" => {}
                _ => return Err(Error::invalid("未识别的附加费用")),
            }
        }
        if ["webSearch", "webFetch"]
            .iter()
            .any(|k| !rate["fees"][*k].is_null())
        {
            rate["fees"]["toolLimit"] = json!(number(&raw["fees"], "toolLimit", 1, 1, 1000)?);
        }
    }
    if !raw["batch"].is_null() {
        let b = &raw["batch"];
        if !matches!(rate["mode"].as_str(), Some("tokens" | "request"))
            || b.as_object()
                .is_none_or(|o| o.keys().any(|k| !matches!(k.as_str(), "bps" | "cache")))
        {
            return Err(Error::invalid("批处理价仅适用于按次或按用量模型"));
        }
        let bps = number(b, "bps", 0, 1, 10000)?;
        let cache = choice(
            b["cache"].as_str().unwrap_or("normal"),
            &["normal", "input"],
        )?;
        rate["batch"] = json!({"bps":bps,"cache":cache});
    }
    Ok(())
}
/// Only the internal batch admission path sets this flag. A caller cannot
/// request a discount via metadata, headers or service_tier.
pub fn select(rate: &V, ts: i64, batch: bool) -> Result<V> {
    let mut rate = crate::bands::at(rate, ts)?;
    if batch {
        rate["batchApplied"] = json!(true)
    }
    Ok(rate)
}
pub fn bind_tools(rate: &mut V, body: &V) {
    if rate["fees"]["toolLimit"].is_null() {
        return;
    }
    let mut search = false;
    let mut fetch = false;
    for tool in body["tools"].as_array().into_iter().flatten() {
        let t = tool["type"].as_str().unwrap_or_default();
        search |= t == "web_search" || t.starts_with("web_search_");
        fetch |= t == "web_fetch" || t.starts_with("web_fetch_");
    }
    rate["reserveSearch"] = json!(search);
    rate["reserveFetch"] = json!(fetch);
}
pub fn factor(rate: &V) -> i128 {
    if rate["batchApplied"] == true {
        rate["batch"]["bps"].as_i64().unwrap_or(10000) as i128
    } else {
        10000
    }
}
fn flat_cache(rate: &V) -> bool {
    rate["batchApplied"] == true && rate["batch"]["cache"] == "input"
}
// Apply independent basis-point factors before rounding the entire invoice.
const BASE: i128 = 10000;
const FACTORS: i128 = BASE * BASE * BASE;
const SCALE: i128 = 1_000 * FACTORS;
pub fn service_factor(rate: &V, u: Usage) -> i128 {
    i128::from(
        rate["serviceBps"][u.detail.service_tier.label()]
            .as_i64()
            .unwrap_or(10_000),
    )
}
pub fn max_service(rate: &V) -> i128 {
    rate["serviceBps"]
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
        .filter_map(V::as_i64)
        .max()
        .unwrap_or(10000)
        .max(10000)
        .into()
}
const PER_CALL: i128 = 1_000_000;
fn fee(rate: &V, k: &str) -> Result<i128> {
    if rate["fees"][k].is_null() {
        Ok(0)
    } else {
        units(&rate["fees"][k])
    }
}
struct Bill {
    subtotal: i128,
    amount: i64,
    lines: Vec<V>,
}
impl Bill {
    fn push(&mut self, kind: &str, n: i64, price: &V, factor: i128, call: bool) -> Result<()> {
        if n == 0 {
            return Ok(());
        }
        self.subtotal += i128::from(n) * units(price)? * factor * if call { PER_CALL } else { 1 };
        let next = bound((self.subtotal + SCALE / 2) / SCALE)?;
        let mut row = json!({"kind":kind,"quantity":n,"unit":price,"amount":next-self.amount});
        if factor != FACTORS {
            row["factorBps"] = if factor % (BASE * BASE) == 0 {
                json!(factor / (BASE * BASE))
            } else {
                json!(factor as f64 / (BASE * BASE) as f64)
            };
        }
        self.lines.push(row);
        self.amount = next;
        Ok(())
    }
}
fn extra<'a>(rate: &'a V, card: &'a V, key: &str) -> &'a V {
    card["extra"].get(key).unwrap_or(&rate["extra"][key])
}
pub fn invoice(rate: &V, u: Usage) -> Result<Invoice> {
    let mut bill = Bill {
        subtotal: 0,
        amount: 0,
        lines: Vec::with_capacity(6),
    };
    let bps = factor(rate) * service_factor(rate, u) * crate::agreements::factor(rate);
    let card = tiers(rate)
        .take_while(|v| v["above"].as_i64().is_none_or(|n| u.total_in() > n))
        .last()
        .unwrap_or(rate);
    if rate["mode"] == "request" {
        bill.push("request", 1, &rate["each"], bps, true)?;
    } else {
        let mut base = u.values();
        let flat = flat_cache(rate);
        let mut extras = vec![];
        for ((k, parent), count) in EXTRAS.into_iter().zip(u.detail.counts()) {
            if extra(rate, card, k).is_null() || flat && matches!(parent, "read" | "write") {
                continue;
            }
            if u.detail.ambiguous_media && matches!(parent, "input" | "read") {
                return Err(Error::new(
                    400,
                    "ambiguous_usage",
                    "缓存与多模态用量无法拆分，需人工核对",
                ));
            }
            if count > 0 {
                let idx = FIELDS
                    .iter()
                    .position(|v| *v == parent)
                    .ok_or_else(Error::internal)?;
                base[idx] -= count;
                extras.push((k, count))
            }
        }
        for (key, count) in FIELDS.iter().zip(base) {
            let k = if flat && matches!(*key, "read" | "write" | "write1h") {
                "input"
            } else {
                *key
            };
            bill.push(key, count, &card[k], bps, false)?;
        }
        for (key, count) in extras {
            bill.push(key, count, extra(rate, card, key), bps, false)?;
        }
        for (key, count) in [
            ("perRequest", 1),
            ("webSearch", u.detail.web_search),
            ("webFetch", u.detail.web_fetch),
        ] {
            if !rate["fees"][key].is_null() {
                bill.push(key, count, &rate["fees"][key], FACTORS, true)?;
            }
        }
        let minimum = bound(fee(rate, "minimum")? * 1000)?;
        if minimum > bill.amount {
            bill.lines.push(json!({"kind":"minimum","quantity":1,"unit":rate["fees"]["minimum"],"amount":minimum-bill.amount}));
            bill.amount = minimum;
        }
    }
    let threshold = card["above"].as_i64();
    Ok(Invoice {
        amount: bill.amount,
        tier: threshold.is_some(),
        threshold,
        lines: bill.lines,
    })
}
pub fn ceiling(rate: &V, input: i64, output: i64) -> Result<i64> {
    let bps = factor(rate) * crate::agreements::factor(rate);
    if rate["mode"] == "request" {
        return bound((units(&rate["each"])? * 1000 * bps + BASE * BASE - 1) / (BASE * BASE));
    }
    // Providers can serve a different tier (regional availability or auto).
    // Reserve the worst configured tier, then release any difference.
    let bps = bps * max_service(rate);
    let flat = flat_cache(rate);
    // Evaluate each reachable interval at its right edge. A lower next tier
    // must never reduce the hold below a shorter, more expensive request.
    let mut bands = tiers(rate).peekable();
    let mut exposure = 0;
    while let Some(c) = bands.next() {
        if c["above"].as_i64().is_some_and(|n| n >= input) {
            break;
        }
        let cap = bands
            .peek()
            .and_then(|v| v["above"].as_i64())
            .unwrap_or(input)
            .min(input);
        let (mut max_in, mut max_out) = (0, 0);
        for (k, parent) in EXTRAS {
            let price = extra(rate, c, k);
            if price.is_null() || flat && matches!(parent, "read" | "write") {
                continue;
            }
            let value = units(price)?;
            if parent == "output" {
                max_out = max_out.max(value)
            } else {
                max_in = max_in.max(value)
            }
        }
        let mut unit = max_in.max(units(&c["input"])?);
        if !flat {
            for k in ["read", "write", "write1h"] {
                unit = unit.max(units(&c[k])?)
            }
        }
        exposure = exposure
            .max(i128::from(cap) * unit + i128::from(output) * max_out.max(units(&c["output"])?));
    }
    let mut addons = fee(rate, "perRequest")?;
    for (k, enabled) in [("webSearch", "reserveSearch"), ("webFetch", "reserveFetch")] {
        if rate[enabled] != false {
            addons += fee(rate, k)? * i128::from(rate["fees"]["toolLimit"].as_i64().unwrap_or(1))
        }
    }
    bound(((exposure * bps + SCALE - 1) / SCALE + addons * 1000).max(fee(rate, "minimum")? * 1000))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::money::price;
    #[test]
    fn multiple_bands_and_batch_rate() {
        let raw = json!({"mode":"tokens","input":"10","output":"10","read":"1","tier":{"above":10,"input":"3","output":"2"},"extraTiers":[{"above":20,"input":"1","output":"1"},{"above":40,"input":"5","output":"7"}],"batch":{"bps":5000,"cache":"input"}});
        let r = price(&raw).unwrap();
        for (n, amount) in [
            (10, 100000),
            (11, 33000),
            (20, 60000),
            (21, 21000),
            (40, 40000),
            (41, 205000),
        ] {
            assert_eq!(
                invoice(
                    &r,
                    Usage {
                        input: n,
                        ..Default::default()
                    }
                )
                .unwrap()
                .amount,
                amount
            );
        }
        assert_eq!(ceiling(&r, 25, 0).unwrap(), 100000);
        let cached = Usage {
            read: 8,
            ..Default::default()
        };
        assert_eq!(invoice(&r, cached).unwrap().amount, 8000);
        let batch = select(&r, 0, true).unwrap();
        assert_eq!(invoice(&batch, cached).unwrap().amount, 40000);
        assert_eq!(ceiling(&batch, 25, 0).unwrap(), 50000);
        let mut invalid = raw;
        invalid["extraTiers"][0]["above"] = json!(10);
        assert!(price(&invalid).is_err())
    }
    #[test]
    fn metered_fees_and_rounding() {
        let mut r=price(&json!({"mode":"tokens","input":"1","output":"2","read":"0.1","write":"1","extra":{"write30m":"1.25","write12h":"2.5","reasoning":"3","audioInput":"4"},"fees":{"minimum":"0.001","perRequest":"0.0001","webSearch":"0.01","toolLimit":2}})).unwrap();
        let usage=Usage::read_from("openai",&json!({"input_tokens":12000,"output_tokens":200,"input_tokens_details":{"cached_tokens":4000,"cache_write_tokens":7000,"cache_write_tokens_details":{"ttl_30m_tokens":3000,"ttl_12h_tokens":4000}},"output_tokens_details":{"reasoning_tokens":55}})).unwrap();
        let bill = invoice(&r, usage).unwrap();
        assert_eq!(bill.amount, 15_705_000);
        assert_eq!(
            bill.lines
                .iter()
                .map(|l| l["amount"].as_i64().unwrap())
                .sum::<i64>(),
            bill.amount
        );
        bind_tools(&mut r, &json!({}));
        assert_eq!(ceiling(&r, 1, 1).unwrap(), 1000000);
        bind_tools(&mut r, &json!({"tools":[{"type":"web_search_20250305"}]}));
        assert_eq!(ceiling(&r, 1, 1).unwrap(), 20107000);
        let usage=Usage::read_from("anthropic",&json!({"input_tokens":0,"output_tokens":0,"server_tool_use":{"web_search_requests":2}})).unwrap();
        assert_eq!(invoice(&r, usage).unwrap().amount, 20_100_000);
        assert_eq!(invoice(&r, Usage::default()).unwrap().amount, 1_000_000);
    }
}
