//! A closed, ordered list of mutually exclusive tariff decisions. Conditions
//! use metered facts only. No AST evaluation, scripting, URL or request lookup.
use super::{Bill, EXTRAS, FACTORS, FIELDS, Usage, V, canonical, units};
use crate::error::{Error, Result, number, text};
use serde_json::json;

const METRICS: [&str; 8] = [
    "total",
    "input",
    "read",
    "write",
    "write1h",
    "output",
    "reasoning",
    "tokens",
];
const MAX: i64 = 100_000_000;
fn metric(v: &V) -> Result<usize> {
    METRICS
        .iter()
        .position(|&k| v["metric"] == k)
        .ok_or_else(|| Error::invalid("请选择可核算的 Token 指标"))
}
fn sequence<'a>(v: &'a V, key: &str) -> impl Iterator<Item = &'a V> {
    v[key].as_array().into_iter().flatten()
}
fn keys(v: &V, allowed: &[&str]) -> Result<()> {
    if v.as_object()
        .is_none_or(|m| m.keys().any(|k| !allowed.contains(&k.as_str())))
    {
        return Err(Error::invalid("条件计费包含未知字段或结构"));
    }
    Ok(())
}
fn metrics(u: Usage) -> [i64; 8] {
    [
        u.total_in(),
        u.input,
        u.read,
        u.write,
        u.write1h,
        u.output,
        u.detail.reasoning,
        u.total_in() + u.output,
    ]
}

/// Closed integer bounds, indexed by METRICS. Intersection can overestimate
/// attainable combinations, never exclude a usage that satisfies the branch.
#[derive(Clone, Copy)]
pub(super) struct Bounds {
    lo: [i64; 8],
    pub hi: [i64; 8],
}
impl Bounds {
    pub fn new(min: i64, input: i64, output: i64) -> Self {
        let mut lo = [0; 8];
        lo[0] = min;
        lo[7] = min;
        let part = input.min(MAX);
        Self {
            lo,
            hi: [
                input,
                part,
                part,
                part,
                part,
                output,
                output,
                input + output,
            ],
        }
    }
    pub fn for_branch(mut self, rule: &V) -> Result<Option<Self>> {
        for test in sequence(rule, "when") {
            let i = metric(test)?;
            let value = number(test, "value", -1, 0, 5 * MAX)?;
            match test["op"].as_str() {
                Some("gt") => self.lo[i] = self.lo[i].max(value + 1),
                Some("gte") => self.lo[i] = self.lo[i].max(value),
                Some("lt") => self.hi[i] = self.hi[i].min(value - 1),
                Some("lte") => self.hi[i] = self.hi[i].min(value),
                Some("eq") => {
                    self.lo[i] = self.lo[i].max(value);
                    self.hi[i] = self.hi[i].min(value);
                }
                _ => return Err(Error::invalid("条件只允许比较大小或相等")),
            }
        }
        self.lo[5] = self.lo[5].max(self.lo[6]);
        self.lo[0] = self.lo[0].max(self.lo[1..=4].iter().sum());
        self.hi[0] = self.hi[0].min(self.hi[1..=4].iter().sum());
        self.lo[7] = self.lo[7].max(self.lo[0] + self.lo[5]);
        self.hi[7] = self.hi[7].min(self.hi[0] + self.hi[5]);
        self.lo[0] = self.lo[0].max(self.lo[7] - self.hi[5]);
        self.hi[0] = self.hi[0].min(self.hi[7] - self.lo[5]);
        self.lo[5] = self.lo[5].max(self.lo[7] - self.hi[0]);
        self.hi[5] = self.hi[5].min(self.hi[7] - self.lo[0]);
        self.hi[6] = self.hi[6].min(self.hi[5]);
        for i in 1..=4 {
            self.hi[i] = self.hi[i].min(self.hi[0]);
        }
        Ok((0..8).all(|i| self.lo[i] <= self.hi[i]).then_some(self))
    }
    pub fn covers(&self, other: &Self) -> bool {
        (0..8).all(|i| self.lo[i] <= other.lo[i] && self.hi[i] >= other.hi[i])
    }
}

pub(super) fn normalize(raw: &V) -> Result<V> {
    let rules = raw
        .as_array()
        .filter(|r| (1..=8).contains(&r.len()))
        .ok_or_else(|| Error::invalid("条件计费请设置 1 至 8 条分支"))?;
    let mut output: Vec<V> = Vec::with_capacity(rules.len());
    let mut domains: Vec<Bounds> = Vec::new();
    let whole = Bounds::new(0, 4 * MAX, MAX);
    for rule in rules {
        keys(rule, &["name", "when", "rates", "fee", "bands"])?;
        let name = text(rule, "name", 28)?;
        if !name
            .chars()
            .all(|c| c.is_alphanumeric() || " -_./·".contains(c))
            || output.iter().any(|r| r["name"] == name)
        {
            return Err(Error::invalid(
                "分支名须唯一，只能使用文字、数字、空格及 - _ . / ·",
            ));
        }
        let tests = rule["when"]
            .as_array()
            .filter(|a| a.len() <= 4)
            .ok_or_else(|| Error::invalid("每个分支必须有条件列表，最多 4 个条件"))?;
        for test in tests {
            keys(test, &["metric", "op", "value"])?;
            number(test, "value", -1, 0, whole.hi[metric(test)?])?;
        }
        let domain = whole
            .for_branch(rule)?
            .ok_or_else(|| Error::invalid(format!("「{name}」条件相互冲突，无法命中")))?;
        if domains.iter().any(|d| d.covers(&domain)) {
            return Err(Error::invalid(format!(
                "「{name}」被前面的分支完全覆盖，请调整顺序或阈值"
            )));
        }
        domains.push(domain);
        let mut row = json!({"name":name,"when":tests});
        if let Some(prices) = rule.get("rates") {
            let prices = prices
                .as_object()
                .filter(|m| !m.is_empty())
                .ok_or_else(|| Error::invalid("请填写要改用的单价"))?;
            for (key, value) in prices {
                if !FIELDS.contains(&key.as_str()) && !EXTRAS.iter().any(|(k, _)| key == k) {
                    return Err(Error::invalid("无法识别条件分支的计价项"));
                }
                row["rates"][key] = canonical(value)?;
            }
        }
        if let Some(fee) = rule.get("fee") {
            if units(fee)? == 0 {
                return Err(Error::invalid("条件附加费须大于零"));
            }
            row["fee"] = canonical(fee)?;
        }
        if let Some(bands) = rule.get("bands") {
            let bands = bands
                .as_array()
                .filter(|a| (1..=6).contains(&a.len()))
                .ok_or_else(|| Error::invalid("每个分支最多设置 6 段累进加收"))?;
            let mut end = [0; 8];
            let mut parts = Vec::new();
            for band in bands {
                keys(band, &["metric", "after", "through", "unit"])?;
                let i = metric(band)?;
                let after = number(band, "after", -1, 0, whole.hi[i] - 1)?;
                let through = number(band, "through", whole.hi[i], after + 1, whole.hi[i])?;
                if after < end[i] || after >= domain.hi[i] || units(&band["unit"])? == 0 {
                    return Err(Error::invalid(format!(
                        "「{name}」同指标区间须递增、不重叠、能命中，且加收单价大于零"
                    )));
                }
                end[i] = through;
                let mut part = band.clone();
                part["unit"] = canonical(&band["unit"])?;
                parts.push(part);
            }
            row["bands"] = V::Array(parts);
        }
        if row["bands"].is_null() && row["fee"].is_null() && row["rates"].is_null() {
            return Err(Error::invalid(format!(
                "「{name}」请至少设置一项单价、累进加收或附加费"
            )));
        }
        output.push(row);
    }
    Ok(V::Array(output))
}

pub(super) fn matched(rate: &V, u: Usage) -> Result<&V> {
    let actual = Bounds {
        lo: metrics(u),
        hi: metrics(u),
    };
    for rule in sequence(rate, "conditions") {
        if actual.for_branch(rule)?.is_some() {
            return Ok(rule);
        }
    }
    Ok(&V::Null)
}
pub(super) fn price<'a>(rule: &'a V, key: &str, original: &'a V) -> &'a V {
    rule["rates"].get(key).unwrap_or(original)
}
fn quantity(band: &V, facts: &[i64; 8]) -> Result<i64> {
    let count = facts[metric(band)?];
    let after = number(band, "after", -1, 0, 5 * MAX)?;
    let through = number(band, "through", 5 * MAX, after + 1, 5 * MAX)?;
    Ok((count.min(through) - after).max(0))
}
pub(super) fn add_lines(bill: &mut Bill, rule: &V, u: Usage, bps: i128) -> Result<()> {
    if rule.is_null() {
        return Ok(());
    }
    let facts = metrics(u);
    let mut checks = rule["when"].clone();
    for test in checks.as_array_mut().ok_or_else(Error::internal)? {
        test["actual"] = json!(facts[metric(test)?]);
    }
    // Keep the branch evidence even if the rule has no flat charge. Every
    // line, including the marker, participates in the same cumulative sum.
    let zero = json!("0");
    bill.push(
        "condition",
        1,
        rule.get("fee").unwrap_or(&zero),
        FACTORS,
        true,
    )?;
    let row = bill.lines.last_mut().ok_or_else(Error::internal)?;
    row["name"] = rule["name"].clone();
    row["checks"] = checks;
    if let Some(prices) = rule.get("rates") {
        row["rates"] = prices.clone();
    }
    for band in sequence(rule, "bands") {
        let n = quantity(band, &facts)?;
        if n == 0 {
            continue;
        }
        bill.push("progressive", n, &band["unit"], bps, false)?;
        let row = bill.lines.last_mut().ok_or_else(Error::internal)?;
        for k in ["metric", "after", "through"] {
            if let Some(v) = band.get(k) {
                row[k] = v.clone();
            }
        }
    }
    Ok(())
}
pub(super) fn token_additions(rule: &V, bounds: &Bounds) -> Result<i128> {
    let mut total = 0;
    for band in sequence(rule, "bands") {
        total += i128::from(quantity(band, &bounds.hi)?) * units(&band["unit"])?;
    }
    Ok(total)
}
pub(super) fn call_addition(rule: &V) -> Result<i128> {
    rule.get("fee").map_or(Ok(0), units)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        money::{Usage, ceiling, invoice, price},
        tariff::select,
    };
    fn sample() -> V {
        json!({
            "mode":"tokens","input":"1","output":"2","read":"0.1",
            "tier":{"above":20,"input":"0.5","read":"0.1","output":"2"},
            "batch":{"bps":5000},"serviceBps":{"priority":15000},
            "conditions":[
              {"name":"长推理","when":[{"metric":"total","op":"gt","value":10},{"metric":"output","op":"gte","value":2}],
               "rates":{"input":"3.00","read":"0.4","reasoning":"9"},"fee":"0.005",
               "bands":[{"metric":"total","after":10,"through":20,"unit":"2"},{"metric":"total","after":20,"unit":"5"}]},
              {"name":"写入","when":[{"metric":"write","op":"gt","value":0}],"fee":"0.0002"},
              {"name":"其他","when":[],"rates":{"output":"2.1"}}
            ]
        })
    }
    #[test]
    fn cumulative_bill_includes_evidence_and_discounts() {
        let r = price(&sample()).unwrap();
        assert_eq!(r["conditions"][0]["rates"]["input"], "3");
        assert_eq!(price(&r).unwrap(), r);
        let u = Usage::parse(&json!({"input":12,"read":10,"output":4,"detail":{"reasoning":3}}))
            .unwrap();
        let a = invoice(&r, u).unwrap();
        assert_eq!((a.threshold, a.amount), (Some(20), 5_099_000));
        let evidence = a.lines.iter().find(|l| l["kind"] == "condition").unwrap();
        assert_eq!(evidence["name"], "长推理");
        assert_eq!(evidence["checks"][0]["actual"], 22);
        assert_eq!(a.lines.last().unwrap()["quantity"], 2);
        let mut b = select(&r, 0, true).unwrap();
        b["agreement"] = json!({"bps":8000});
        let mut priority = u;
        priority.detail.service_tier = crate::meter::Service::Priority;
        let receipt = invoice(&b, priority).unwrap();
        assert_eq!(receipt.amount, 5_059_400);
        assert_eq!(
            receipt
                .lines
                .iter()
                .map(|v| v["amount"].as_i64().unwrap())
                .sum::<i64>(),
            receipt.amount
        );
        assert!(ceiling(&b, 22, 4).unwrap() >= receipt.amount);
        assert_eq!(
            invoice(
                &r,
                Usage {
                    input: 10,
                    output: 2,
                    ..Usage::default()
                }
            )
            .unwrap()
            .amount,
            14_200
        );
        assert_eq!(
            invoice(
                &r,
                Usage {
                    write: 11,
                    output: 2,
                    ..Usage::default()
                }
            )
            .unwrap()
            .amount,
            5_017_000
        );
        assert_eq!(
            invoice(
                &r,
                Usage {
                    write: 11,
                    output: 1,
                    ..Usage::default()
                }
            )
            .unwrap()
            .amount,
            213_000
        );
        assert!(ceiling(&r, 10, 2).unwrap() < 5_000_000);
    }
    #[test]
    fn every_sample_fits_admission_hold() {
        let mut raw = sample();
        raw["batch"]["cache"] = json!("input");
        raw["conditions"][1]["when"] = json!([{"metric":"tokens","op":"lte","value":11},{"metric":"read","op":"gt","value":1}]);
        raw["conditions"][1]["rates"] = json!({"read":"100","write":"11.25","output":"6.44"});
        raw["conditions"][2]["bands"] = json!([{"metric":"reasoning","after":1,"unit":"0.0005"}]);
        for batch in [true, false] {
            let r = select(&price(&raw).unwrap(), 0, batch).unwrap();
            for &(max_in, max_out) in &[(0, 0), (7, 4), (11, 3), (23, 5)] {
                let hold = ceiling(&r, max_in, max_out).unwrap();
                for n in 0..=max_in {
                    for read in 0..=n {
                        for output in 0..=max_out {
                            let mut u = Usage {
                                read,
                                input: n - read,
                                output,
                                ..Usage::default()
                            };
                            u.detail.reasoning = output;
                            u.detail.service_tier = crate::meter::Service::Priority;
                            assert!(
                                invoice(&r, u).unwrap().amount <= hold,
                                "{u:?} exceeds {hold}"
                            );
                        }
                    }
                }
            }
        }
    }
    #[test]
    fn rules_cannot_be_injected_or_silently_discarded() {
        let first = sample()["conditions"][0].clone();
        let mut tests = vec![
            json!([]),
            json!(vec![first.clone(); 9]),
            json!([first, first]),
            json!([{"name":"空","when":[]}]),
            json!([{"name":"错误","when":[{"metric":"read","op":"gt","value":4},{"metric":"total","op":"lt","value":3}],"fee":"1"}]),
            json!([{"name":"错误","when":[],"fee":"0.0000001"}]),
        ];
        for (ptr, invalid) in [
            ("/when/0/op", json!("eval")),
            ("/when/0/metric", json!("header")),
            ("/rates", json!({"each":"1"})),
            ("/bands/0/through", json!(21)),
            ("/when/0/value", json!(1.5)),
        ] {
            let mut row = first.clone();
            *row.pointer_mut(ptr).unwrap() = invalid;
            tests.push(json!([row]));
        }
        let mut card = sample();
        for invalid in tests {
            card["conditions"] = invalid;
            assert!(price(&card).is_err());
        }
        let mut card = sample();
        card["tier"]["conditions"] = json!([first]);
        assert!(price(&card).is_err());
        assert!(price(&json!({"mode":"request","each":"1","conditions":[first]})).is_err());
    }
}
