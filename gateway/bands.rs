//! Resolve a recurring price at admission. Quotes, holds, settlement and review
//! share a snapshot, so a clock change during a stream cannot alter its price.
use crate::{
    error::{Error, Result, text},
    money,
};
use chrono::{Datelike, NaiveDate, TimeZone, Timelike};
use chrono_tz::Tz;
use serde_json::{Value as V, json};
use std::collections::BTreeSet;

fn minute(s: &str) -> Option<u32> {
    if s.len() != 5
        || !s.is_ascii()
        || s.as_bytes()[2] != b':'
        || !s[..2]
            .bytes()
            .chain(s[3..].bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let h = s[..2].parse::<u32>().ok()?;
    let m = s[3..].parse::<u32>().ok()?;
    (m < 60 && (h < 24 || h == 24 && m == 0)).then_some(h * 60 + m)
}
fn interval(s: &V) -> Result<(u32, u32)> {
    let parse = || {
        let (a, b) = s.as_str()?.split_once('-')?;
        let pair = (minute(a)?, minute(b)?);
        (pair.0 < pair.1).then_some(pair)
    };
    parse().ok_or_else(|| Error::invalid("时段请用 09:00-12:00 格式，跨午夜请拆成两段"))
}
fn zone(schedule: &V) -> Result<Tz> {
    text(schedule, "zone", 80)?
        .parse()
        .map_err(|_| Error::invalid("请选择有效的 IANA 计价时区"))
}

pub fn normalize(raw: &V, base: &V) -> Result<V> {
    if !matches!(base["mode"].as_str(), Some("tokens" | "request")) {
        return Err(Error::invalid("分时计价适用于按 Token 或按次计费"));
    }
    if raw.as_object().is_none_or(|o| {
        o.keys().any(|k| {
            !matches!(
                k.as_str(),
                "zone" | "days" | "periods" | "offDates" | "peak"
            )
        })
    }) {
        return Err(Error::invalid("分时规则包含无法识别的选项"));
    }
    let tz = zone(raw)?;
    let days = raw["days"]
        .as_array()
        .filter(|a| (1..=7).contains(&a.len()))
        .ok_or_else(|| Error::invalid("请选择高峰日"))?;
    let mut weekdays = BTreeSet::new();
    for day in days {
        let d = day
            .as_u64()
            .filter(|n| (1..=7).contains(n))
            .ok_or_else(|| Error::invalid("高峰日应为周一至周日"))?;
        if !weekdays.insert(d) {
            return Err(Error::invalid("高峰日不能重复"));
        }
    }
    let list = raw["periods"]
        .as_array()
        .filter(|a| (1..=12).contains(&a.len()))
        .ok_or_else(|| Error::invalid("每天可设 1 至 12 个高峰时段"))?;
    let mut periods = list
        .iter()
        .map(|p| Ok((interval(p)?, p)))
        .collect::<Result<Vec<_>>>()?;
    periods.sort_by_key(|v| v.0);
    let mut end = 0;
    for &((a, b), _) in &periods {
        if a < end {
            return Err(Error::invalid("高峰时段不能重叠"));
        }
        end = b
    }
    let mut dates = BTreeSet::new();
    if !raw["offDates"].is_null() {
        let list = raw["offDates"]
            .as_array()
            .filter(|a| a.len() <= 400)
            .ok_or_else(|| Error::invalid("最多设置 400 个全天低峰日"))?;
        for day in list {
            let s = day.as_str().unwrap_or_default();
            if s.len() != 10
                || !NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok_and(|v| v.to_string() == s)
                || !dates.insert(s)
            {
                return Err(Error::invalid(
                    "全天低峰日请填写不重复的有效日期，如 2027-01-01",
                ));
            }
        }
    }
    if !raw["peak"]["schedule"].is_null() || raw["peak"]["mode"] != base["mode"] {
        return Err(Error::invalid("高峰与低峰须使用同一计价方式，不可嵌套时段"));
    }
    let peak = money::base_price(&raw["peak"])?;
    if ["fees", "batch", "serviceBps", "conditions"]
        .iter()
        .any(|k| !raw["peak"][k].is_null())
    {
        return Err(Error::invalid(
            "条件计费、服务档、附加费和批处理规则请在统一价表中设置",
        ));
    }
    if crate::tariff::limits(&peak) != crate::tariff::limits(base) {
        return Err(Error::invalid("高峰与低峰的长上下文门槛须一致"));
    }
    Ok(
        json!({"zone":tz.name(),"days":weekdays,"periods":periods.into_iter().map(|p|p.1).collect::<Vec<_>>(),"offDates":dates,"peak":peak}),
    )
}
pub fn calendar(rate: &V) -> V {
    let mut s = rate["schedule"].clone();
    if let Some(o) = s.as_object_mut() {
        o.remove("peak");
    }
    s
}
/// Share every non-window modifier across admission, simulator and release preview.
pub(crate) fn peak_rate(rate: &V) -> V {
    let mut peak = rate["schedule"]["peak"].clone();
    for k in ["fees", "batch", "serviceBps", "conditions"] {
        if !rate[k].is_null() {
            peak[k] = rate[k].clone();
        }
    }
    peak
}
pub fn at(rate: &V, ts: i64) -> Result<V> {
    let s = &rate["schedule"];
    if s.is_null() {
        return Ok(rate.clone());
    }
    let local = zone(s)?
        .timestamp_millis_opt(ts)
        .single()
        .ok_or_else(Error::internal)?;
    let minute = local.hour() * 60 + local.minute();
    let weekday = local.weekday().number_from_monday();
    let date = local.date_naive().to_string();
    let mut peak = false;
    if s["days"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .any(|v| v == weekday)
        && !s["offDates"]
            .as_array()
            .ok_or_else(Error::internal)?
            .iter()
            .any(|v| v == &date)
    {
        for p in s["periods"].as_array().ok_or_else(Error::internal)? {
            let (a, b) = interval(p)?;
            if (a..b).contains(&minute) {
                peak = true;
                break;
            }
        }
    }
    let mut pick = if peak { peak_rate(rate) } else { rate.clone() };
    pick.as_object_mut()
        .ok_or_else(Error::internal)?
        .remove("schedule");
    pick["priceWindow"] = json!(if peak { "peak" } else { "off_peak" });
    pick["timeZone"] = s["zone"].clone();
    pick["pricedAt"] = json!(ts);
    Ok(pick)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::money::{Usage, ceiling, invoice, price};
    fn raw() -> V {
        json!({"mode":"tokens","input":"0.15","read":"0.003","output":"0.60","schedule":{"zone":"Asia/Shanghai","days":[5,1,2,4,3],"periods":["14:00-18:00","09:00-12:00"],"offDates":["2027-01-01"],"peak":{"mode":"tokens","input":"0.30","read":"0.006","output":"1.20"}}})
    }
    fn instant(s: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(s)
            .unwrap()
            .timestamp_millis()
    }
    #[test]
    fn price_follows_local_clock_and_receipt_stays_locked() {
        let rate = price(&raw()).unwrap();
        assert_eq!(rate["schedule"]["periods"][0], "09:00-12:00");
        assert_eq!(price(&rate).unwrap(), rate);
        let usage=Usage::read_from("openai",&json!({"prompt_tokens":10000,"prompt_cache_hit_tokens":8000,"prompt_cache_miss_tokens":2000,"completion_tokens":1000,"completion_tokens_details":{"reasoning_tokens":450}})).unwrap();
        for (ts, peak) in [
            ("2026-12-28T00:59:59Z", false),
            ("2026-12-28T01:00:00Z", true),
            ("2026-12-28T03:59:59.999Z", true),
            ("2026-12-28T04:00:00Z", false),
            ("2026-12-28T06:00:00Z", true),
            ("2026-12-28T10:00:00Z", false),
            ("2027-01-01T02:00:00Z", false),
            ("2027-01-02T02:00:00Z", false),
        ] {
            let locked = at(&rate, instant(ts)).unwrap();
            assert_eq!(
                locked["priceWindow"],
                if peak { "peak" } else { "off_peak" }
            );
            assert_eq!(
                at(&locked, instant("2026-12-28T01:00:00Z")).unwrap(),
                locked
            );
            assert_eq!(
                invoice(&locked, usage).unwrap().amount,
                if peak { 1_848_000 } else { 924_000 }
            );
            assert_eq!(
                ceiling(&locked, 10000, 1000).unwrap(),
                if peak { 4_200_000 } else { 2_100_000 }
            );
        }
    }
    #[test]
    fn validate_calendar_and_tiers() {
        for (k, v) in [
            ("days", json!([])),
            ("days", json!([1, 1])),
            ("days", json!([8])),
            ("periods", json!(["09:00-12:00", "11:59-15:00"])),
            ("periods", json!(["23:00-01:00"])),
            ("periods", json!(["00:00-24:01"])),
            ("zone", json!("Invalid/Place")),
            ("offDates", json!(["2027-02-29"])),
            ("peak", json!({"mode":"free"})),
        ] {
            let mut r = raw();
            r["schedule"][k] = v;
            assert!(price(&r).is_err());
        }
        let mut r = raw();
        r["tier"] = json!({"above":100,"input":"1","output":"1"});
        assert!(price(&r).is_err());
        r["schedule"]["peak"]["tier"] = json!({"above":100,"input":"2","output":"2"});
        let resolved = at(&price(&r).unwrap(), instant("2026-12-28T01:00:00Z")).unwrap();
        assert_eq!(
            invoice(
                &resolved,
                Usage {
                    input: 101,
                    ..Default::default()
                }
            )
            .unwrap()
            .amount,
            202_000
        );
        let once = json!({"mode":"request","each":"0.01","schedule":{"zone":"America/New_York","periods":["01:00-02:00","20:00-24:00"],"days":[7],"peak":{"mode":"request","each":"0.02"}}});
        for ts in ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"] {
            assert_eq!(
                at(&price(&once).unwrap(), instant(ts)).unwrap()["each"],
                "0.02"
            )
        }
    }
}
