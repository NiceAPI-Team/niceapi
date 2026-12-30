//! One USD = 10^9 ledger units. Token rates have six fractional places per
//! million. Keep intermediate products in i128 and round exactly once.
use crate::error::{Error, Result, choice, number, text};
use serde::{Deserialize, Serialize};
use serde_json::{Value as V, json};

pub const MAX: i64 = 1_000_000_000_000_000;
pub(crate) const FIELDS: [&str; 5] = ["input", "read", "write", "write1h", "output"];
pub(crate) fn bound(n: i128) -> Result<i64> {
    if !(0..=MAX as i128).contains(&n) {
        return Err(Error::new(400, "amount_out_of_range", "金额超过单笔上限"));
    }
    Ok(n as i64)
}
fn decimal(v: &V, digits: u32) -> Result<i64> {
    let value = match v {
        V::String(s) => s.clone(),
        V::Number(n) => n.to_string(),
        _ => return Err(Error::invalid("请输入非负十进制金额")),
    };
    let (whole, tail) = value.split_once('.').unwrap_or((&value, ""));
    if whole.is_empty()
        || whole.len() > 7
        || (whole.len() > 1 && whole.starts_with('0'))
        || value.ends_with('.')
        || !whole
            .bytes()
            .chain(tail.bytes())
            .all(|c| c.is_ascii_digit())
        || tail.len() > digits as usize
    {
        return Err(Error::invalid(format!(
            "金额需使用十进制，最多 {digits} 位小数"
        )));
    }
    let n = whole
        .parse::<i64>()
        .map_err(|_| Error::invalid("金额超出范围"))?
        * 10_i64.pow(digits)
        + tail.parse::<i64>().unwrap_or(0) * 10_i64.pow(digits - tail.len() as u32);
    if n > 1_000_000 * 10_i64.pow(digits) {
        return Err(Error::invalid("金额超过上限"));
    }
    Ok(n)
}
fn format_units(n: i64, digits: u32) -> String {
    let scale = 10_u64.pow(digits);
    let v = n.unsigned_abs();
    let fraction = format!("{:0width$}", v % scale, width = digits as usize);
    let fraction = fraction.trim_end_matches('0');
    format!(
        "{}{}{}{}",
        if n < 0 { "-" } else { "" },
        v / scale,
        if fraction.is_empty() { "" } else { "." },
        fraction
    )
}
pub fn usd(n: i64) -> String {
    format_units(n, 9)
}
pub fn amount(v: &V) -> Result<i64> {
    decimal(v, 9)
}
pub fn budget(v: &V) -> Result<Option<i64>> {
    if v.is_null() || v == "" {
        Ok(None)
    } else {
        amount(v).map(Some)
    }
}
pub(crate) fn units(v: &V) -> Result<i128> {
    Ok(decimal(v, 6)? as i128)
}
pub(crate) fn canonical(v: &V) -> Result<V> {
    Ok(V::String(format_units(decimal(v, 6)?, 6)))
}
pub(crate) fn card(a: &V) -> Result<V> {
    let input = canonical(&a["input"])?;
    let fallback = |v: &V, default: &V| -> Result<V> {
        if v.is_null() {
            Ok(default.clone())
        } else {
            canonical(v)
        }
    };
    let write = fallback(&a["write"], &input)?;
    let c = json!({"input":input,"read":fallback(&a["read"],&input)?,"write":write,"write1h":fallback(&a["write1h"],&write)?,"output":canonical(&a["output"])?});
    if FIELDS.iter().all(|&k| c[k] == "0") {
        return Err(Error::invalid("全部为零时请明确选择免费"));
    }
    Ok(c)
}
fn valid_spec(unit: &str, key: &str) -> bool {
    let Some((a, b)) = key.split_once(':') else {
        return false;
    };
    if unit == "second" {
        return matches!(a, "480p" | "720p" | "1080p" | "4k" | "native")
            && matches!(b, "silent" | "audio");
    }
    let size = |n: &str| {
        (2..=5).contains(&n.len()) && !n.starts_with('0') && n.bytes().all(|b| b.is_ascii_digit())
    };
    (a == "auto" || a.split_once('x').is_some_and(|(w, h)| size(w) && size(h)))
        && matches!(b, "auto" | "low" | "medium" | "high" | "standard" | "hd")
}
pub fn price(raw: &V) -> Result<V> {
    let mut card = base_price(raw)?;
    crate::tariff::options(raw, &mut card)?;
    if !raw["schedule"].is_null() {
        card["schedule"] = crate::bands::normalize(&raw["schedule"], &card)?;
    }
    Ok(card)
}
pub(crate) fn base_price(raw: &V) -> Result<V> {
    match raw["mode"].as_str() {
        Some("free") => Ok(json!({"mode":"free"})),
        Some("request") => {
            let each = canonical(&raw["each"])?;
            if each == "0" {
                return Err(Error::invalid("按次价格需大于零"));
            }
            Ok(json!({"mode":"request","each":each}))
        }
        Some("tokens") => {
            let mut p = card(raw)?;
            p["mode"] = json!("tokens");
            crate::tariff::normalize_rates(raw, &mut p)?;
            Ok(p)
        }
        Some("metered") => crate::media::normalize(raw),
        Some("variants") => {
            let unit = choice(text(raw, "unit", 12)?, &["image", "second"])?;
            let entries = raw["values"]
                .as_object()
                .filter(|x| (1..=64).contains(&x.len()))
                .ok_or_else(|| Error::invalid("请填写 1 至 64 个规格"))?;
            let max = if unit == "image" {
                number(raw, "maxQuantity", 1, 1, 10)?
            } else {
                30
            };
            let mut values = json!({});
            for (key, val) in entries {
                if !valid_spec(unit, key) || units(val)? <= 0 {
                    return Err(Error::invalid("规格或价格无效"));
                }
                bound(units(val)? * 1000 * i128::from(max))?;
                values[key] = canonical(val)?;
            }
            let mut card = json!({"mode":"variants","unit":unit,"values":values});
            if unit == "image" && max > 1 {
                card["maxQuantity"] = json!(max)
            }
            Ok(card)
        }
        _ => Err(Error::invalid("计价方式无效")),
    }
}
pub fn selection(rate: &V, spec: &str, qty: i64) -> Result<V> {
    if rate["mode"] == "metered" {
        return crate::media::select(rate, qty);
    }
    if rate["mode"] != "variants" {
        return Ok(rate.clone());
    }
    if rate["values"][spec].is_null()
        || !(if rate["unit"] == "image" {
            1..=rate["maxQuantity"].as_i64().unwrap_or(1)
        } else {
            4..=30
        })
        .contains(&qty)
    {
        return Err(Error::new(
            400,
            "unpriced_variant",
            "此规格未定价或计费数量无效",
        ));
    }
    Ok(
        json!({"mode":"variant","unit":rate["unit"],"spec":spec,"quantity":qty,"each":rate["values"][spec]}),
    )
}
#[derive(Debug, Copy, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Usage {
    pub input: i64,
    pub read: i64,
    pub write: i64,
    pub write1h: i64,
    pub output: i64,
    #[serde(skip_serializing_if = "crate::meter::Detail::empty")]
    pub detail: crate::meter::Detail,
}
impl Usage {
    pub(crate) fn values(self) -> [i64; 5] {
        [self.input, self.read, self.write, self.write1h, self.output]
    }
    pub fn valid(self) -> bool {
        self.values().iter().all(|x| (0..=100_000_000).contains(x)) && self.detail.valid(self)
    }
    pub fn total_in(self) -> i64 {
        self.input + self.read + self.write + self.write1h
    }
    pub fn parse(v: &V) -> Result<Self> {
        serde_json::from_value::<Self>(v.clone())
            .ok()
            .filter(|u| u.valid())
            .ok_or_else(|| Error::invalid("Token 数须为有效的非负整数"))
    }
    pub fn read_from(family: &str, data: &V) -> Option<Self> {
        let u = data
            .get("billing_usage")
            .filter(|v| v.is_object())
            .unwrap_or(data);
        if !u.is_object() {
            return None;
        }
        let get = |v: &V| {
            if v.is_null() {
                Some(0)
            } else {
                v.as_i64().filter(|i| (0..=100_000_000).contains(i))
            }
        };
        let required = |v: &V| v.as_i64().filter(|i| (0..=100_000_000).contains(i));
        let first = |list: &[&V]| {
            list.iter()
                .find(|v| !v.is_null())
                .map_or(Some(0), |x| get(x))
        };
        let mut result = Self::default();
        match family {
            "anthropic" => {
                result.input = required(&u["input_tokens"])?;
                result.output = required(&u["output_tokens"])?;
                result.read = get(&u["cache_read_input_tokens"])?;
                result.write1h = get(&u["cache_creation"]["ephemeral_1h_input_tokens"])?;
                result.write = if u["cache_creation_input_tokens"].is_null() {
                    get(&u["cache_creation"]["ephemeral_5m_input_tokens"])?
                } else {
                    get(&u["cache_creation_input_tokens"])? - result.write1h
                };
            }
            "gemini" => {
                result.read = get(&u["cachedContentTokenCount"])?;
                result.input = required(&u["promptTokenCount"])? - result.read
                    + get(&u["toolUsePromptTokenCount"])?;
                result.output = get(&u["candidatesTokenCount"])? + get(&u["thoughtsTokenCount"])?;
            }
            _ => {
                let d = if !u["prompt_tokens_details"].is_null() {
                    &u["prompt_tokens_details"]
                } else {
                    &u["input_tokens_details"]
                };
                // DeepSeek can supply both OpenAI-compatible details and its
                // own counters. These are aliases, never additional tokens.
                let hits = [
                    &u["prompt_cache_hit_tokens"],
                    &d["cached_tokens"],
                    &u["cache_read_input_tokens"],
                ];
                result.read = first(&hits)?;
                if hits
                    .iter()
                    .any(|v| !v.is_null() && required(v) != Some(result.read))
                {
                    return None;
                }
                result.write = first(&[
                    &d["cache_write_tokens"],
                    &d["cache_creation_tokens"],
                    &u["cache_creation_input_tokens"],
                ])?;
                let prompt = if !u["prompt_tokens"].is_null() {
                    required(&u["prompt_tokens"])?
                } else {
                    required(&u["input_tokens"])?
                };
                if !u["prompt_cache_miss_tokens"].is_null() {
                    let misses = required(&u["prompt_cache_miss_tokens"])?;
                    if hits.iter().all(|v| v.is_null()) {
                        result.read = prompt - misses;
                    } else if result.read + misses != prompt {
                        return None;
                    }
                }
                result.input = prompt - result.read - result.write;
                result.output = if !u["completion_tokens"].is_null() {
                    required(&u["completion_tokens"])?
                } else if family == "embedding" {
                    get(&u["output_tokens"])?
                } else {
                    required(&u["output_tokens"])?
                };
            }
        }
        result.detail = crate::meter::Detail::read(family, u, result)?;
        result.valid().then_some(result)
    }
}
#[derive(Debug, Serialize)]
pub struct Invoice {
    pub amount: i64,
    pub tier: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threshold: Option<i64>,
    pub lines: Vec<V>,
}
pub fn invoice(rate: &V, usage: Usage) -> Result<Invoice> {
    if !rate["schedule"].is_null() {
        return invoice(&crate::bands::at(rate, crate::db::now())?, usage);
    }
    if !usage.valid() {
        return Err(Error::invalid("用量超出范围"));
    }
    match rate["mode"].as_str() {
        Some("tokens" | "request") => crate::tariff::invoice(rate, usage),
        Some("free") => Ok(Invoice {
            amount: 0,
            tier: false,
            threshold: None,
            lines: vec![json!({"kind":"free","quantity":1,"unit":"0","amount":0})],
        }),
        Some("metered") => crate::media::invoice(rate, usage),
        Some("variant") => {
            let mut q = number(rate, "quantity", 0, 1, 30)?;
            if rate["unit"] == "image" && usage.detail.images > 0 {
                q = q.min(usage.detail.images);
            }
            let n = bound(
                (units(&rate["each"])? * 1000 * i128::from(q) * crate::agreements::factor(rate)
                    + 5000)
                    / 10_000,
            )?;
            Ok(Invoice {
                amount: n,
                tier: false,
                threshold: None,
                lines: vec![
                    json!({"kind":rate["unit"],"spec":rate["spec"],"quantity":q,"unit":rate["each"],"factorBps":rate["agreement"]["bps"],"amount":n}),
                ],
            })
        }
        _ => Err(Error::new(400, "unpriced_variant", "请指定可计费规格")),
    }
}
pub fn ceiling(rate: &V, input: i64, output: i64) -> Result<i64> {
    if !rate["schedule"].is_null() {
        return ceiling(&crate::bands::at(rate, crate::db::now())?, input, output);
    }
    if !matches!(rate["mode"].as_str(), Some("tokens" | "request")) {
        return Ok(invoice(rate, Usage::default())?.amount);
    }
    if !(0..=100_000_000).contains(&input) || !(0..=100_000_000).contains(&output) {
        return Err(Error::invalid("预估用量过大"));
    }
    crate::tariff::ceiling(rate, input, output)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn money_is_exact() {
        assert_eq!(amount(&json!("0.000000001")).unwrap(), 1);
        assert!(amount(&json!("10.1234567891")).is_err());
        assert!(amount(&json!("-0.1")).is_err());
        assert_eq!(usd(-1500000000), "-1.5");
        let r = price(&json!({"mode":"tokens","input":"0.000001","output":"0.000001"})).unwrap();
        let a = invoice(
            &r,
            Usage {
                input: 300,
                output: 300,
                ..Usage::default()
            },
        )
        .unwrap();
        assert_eq!(a.amount, 1);
        assert_eq!(a.lines[0]["amount"], 0);
        assert_eq!(a.lines[1]["amount"], 1);
    }
    #[test]
    fn cache_fields_are_disjoint() {
        let mut usage =
            json!({"prompt_tokens":100,"prompt_cache_miss_tokens":30,"completion_tokens":2});
        let read = |u: &V| Usage::read_from("openai", u);
        assert_eq!(
            read(&usage).unwrap(),
            Usage {
                input: 30,
                read: 70,
                output: 2,
                ..Default::default()
            }
        );
        usage["prompt_cache_hit_tokens"] = json!(71);
        assert!(read(&usage).is_none());
        usage["prompt_cache_hit_tokens"] = json!(70);
        usage["prompt_tokens_details"] = json!({"cached_tokens":70});
        assert_eq!(read(&usage).unwrap().total_in(), 100);
        usage["prompt_tokens_details"]["cached_tokens"] = json!(0);
        assert!(read(&usage).is_none());
    }
    #[test]
    fn cache_and_tier() {
        let p=price(&json!({"mode":"tokens","input":"3","output":"8","tier":{"above":10,"input":"2","read":"0.2","output":"4"}})).unwrap();
        let u=Usage::read_from("openai",&json!({"prompt_tokens":11,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":5}})).unwrap();
        assert_eq!(u.input, 6);
        assert_eq!(invoice(&p, u).unwrap().amount, 21_000);
        assert_eq!(ceiling(&p, 11, 2).unwrap(), 46_000);
        assert!(Usage::read_from("openai",&json!({"prompt_tokens":1,"completion_tokens":2,"prompt_tokens_details":{"cached_tokens":5}})).is_none());
    }
}
