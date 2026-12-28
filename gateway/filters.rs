//! Shared, scoped report filters. Dates are civil dates in the installation's
//! configured time zone. Bounds are inclusive start, exclusive end.
use crate::{
    auth::Session,
    db::boundary,
    error::{Error, Result, choice},
    server::Query,
};
use chrono::{Days, Duration, NaiveDate, TimeZone};
use chrono_tz::Tz;
use rusqlite::types::Value as Sql;

#[derive(Clone, Copy)]
pub struct Period {
    pub start: i64,
    pub end: i64,
}
pub fn field<'a>(q: &'a Query, k: &str) -> Option<&'a str> {
    q.get(k).map(String::as_str).filter(|v| !v.is_empty())
}
pub fn integer(q: &Query, key: &str, default: i64, max: i64) -> Result<i64> {
    field(q, key)
        .map(|s| {
            s.parse::<i64>()
                .ok()
                .filter(|n| (1..=max).contains(n))
                .ok_or_else(|| Error::invalid(format!("{key} 超出范围")))
        })
        .unwrap_or(Ok(default))
}
fn bad() -> Error {
    Error::invalid("请使用有效的 YYYY-MM-DD 日期，范围不超过 366 天")
}
fn parse(q: &Query, k: &str) -> Result<NaiveDate> {
    let s = field(q, k).filter(|s| s.len() == 10).ok_or_else(bad)?;
    let day = NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| bad())?;
    if day.to_string() != s {
        return Err(bad());
    }
    Ok(day)
}
fn local(t: i64, tz: Tz) -> Result<NaiveDate> {
    Ok(tz
        .timestamp_millis_opt(t)
        .single()
        .ok_or_else(bad)?
        .date_naive())
}
fn start(date: NaiveDate, tz: Tz) -> Result<i64> {
    let base = date.and_hms_opt(0, 0, 0).ok_or_else(bad)?;
    (0..1440)
        .find_map(|i| {
            tz.from_local_datetime(&(base + Duration::minutes(i)))
                .earliest()
        })
        .map(|v| v.timestamp_millis())
        .ok_or_else(bad)
}
pub fn period(q: &Query, tz: Tz, at: i64, default: &str) -> Result<Period> {
    let range = field(q, "range").unwrap_or(default);
    let end = at + 1;
    let day = local(at, tz)?;
    let back = |days| start(day.checked_sub_days(Days::new(days)).ok_or_else(bad)?, tz);
    let first = match range {
        "all" => 0,
        "today" => back(0)?,
        "24h" => at - 86_400_000,
        "7d" => back(6)?,
        "30d" => back(29)?,
        "month" => boundary(at, tz, "month"),
        "previous" => {
            let end = boundary(at, tz, "month");
            return Ok(Period {
                start: boundary(end - 1, tz, "month"),
                end,
            });
        }
        "custom" => {
            let a = parse(q, "from")?;
            let b = parse(q, "to")?.succ_opt().ok_or_else(bad)?;
            if !(1..=366).contains(&(b - a).num_days()) {
                return Err(bad());
            }
            return Ok(Period {
                start: start(a, tz)?,
                end: start(b, tz)?,
            });
        }
        _ => return Err(Error::invalid("无效统计周期")),
    };
    Ok(Period { start: first, end })
}
pub fn prior(q: &Query, tz: Tz, p: Period) -> Result<Option<Period>> {
    if p.start == 0 || field(q, "range") == Some("all") {
        return Ok(None);
    }
    if field(q, "range") == Some("24h") {
        return Ok(Some(Period {
            start: p.start - 86_400_000,
            end: p.start,
        }));
    }
    let first = local(p.start, tz)?;
    let last = local(p.end - 1, tz)?;
    let span = (last - first).num_days() + 1;
    let from = start(
        first
            .checked_sub_days(Days::new(span as u64))
            .ok_or_else(bad)?,
        tz,
    )?;
    let end = if start(last.succ_opt().ok_or_else(bad)?, tz)? == p.end {
        p.start
    } else {
        (start(first.pred_opt().ok_or_else(bad)?, tz)? + p.end - start(last, tz)?).min(p.start)
    };
    Ok(Some(Period { start: from, end }))
}
pub struct Filter {
    pub sql: String,
    pub args: Vec<Sql>,
}
impl Filter {
    pub fn new(q: &Query, s: &Session, p: Period, refunds: bool, posted: bool) -> Result<Self> {
        let project = field(q, "project").or(s.project.as_deref());
        if let Some(v) = project {
            s.scope(v)?
        } else if !s.is_admin() {
            return Err(Error::forbidden());
        }
        if !s.is_admin() && (field(q, "channel").is_some() || field(q, "missingChannel").is_some())
        {
            return Err(Error::forbidden());
        }
        let table = if refunds {
            " FROM refunds f JOIN requests r ON f.request=r.id"
        } else {
            " FROM requests r"
        };
        let date = if posted { "f.at" } else { "r.started" };
        let mut f = Filter {
            sql: format!(
                "{table} JOIN keys k ON k.id=r.key JOIN projects p ON p.id=r.project LEFT JOIN channels c ON c.id=r.channel WHERE {date}>=? AND {date}<?"
            ),
            args: vec![p.start.into(), p.end.into()],
        };
        if let Some(v) = project {
            f.bind(" AND r.project=?", v)
        }
        for name in [
            "key", "model", "channel", "status", "id", "endpoint", "error", "outcome",
        ] {
            if let Some(value) = field(q, name) {
                if value.len() > 256 {
                    return Err(Error::invalid("筛选内容过长"));
                }
                f.bind(&format!(" AND r.{name}=?"), value)
            }
        }
        if let Some(v) = field(q, "stream") {
            choice(v, &["0", "1"])?;
            f.sql.push_str(" AND r.stream=?");
            f.args.push(i64::from(v == "1").into());
        }
        if field(q, "missingChannel").is_some() {
            f.sql.push_str(" AND r.channel IS NULL")
        }
        if let Some(v) = field(q, "charge") {
            f.sql.push_str(match v {
                "refunded" => " AND EXISTS(SELECT 1 FROM refunds x WHERE x.request=r.id)",
                "charged" => " AND r.charged>0",
                "held" => " AND r.hold>0",
                "uncovered" => " AND json_extract(r.receipt,'$.uncovered')>0",
                "error" => " AND r.error IS NOT NULL",
                _ => return Err(Error::invalid("无效账单条件")),
            })
        }
        if let Some(q) = field(q, "search").or_else(|| field(q, "q")) {
            if q.chars().count() > 160 {
                return Err(Error::invalid("搜索内容超过 160 个字符"));
            }
            f.bind(" AND instr(lower(r.id||' '||r.model||' '||k.name||' '||coalesce(r.error,'')),lower(?))>0",q)
        }
        Ok(f)
    }
    pub fn bind(&mut self, sql: &str, value: &str) {
        self.sql.push_str(sql);
        self.args.push(value.to_owned().into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn days_with_clock_changes_and_partial_comparison() {
        let tz: Tz = "America/New_York".parse().unwrap();
        let q = Query::from([
            ("range".into(), "custom".into()),
            ("from".into(), "2026-03-08".into()),
            ("to".into(), "2026-03-08".into()),
        ]);
        let p = period(&q, tz, 0, "today").unwrap();
        assert_eq!(p.end - p.start, 23 * 3600000);
        let old = prior(&q, tz, p).unwrap().unwrap();
        assert_eq!(old.end - old.start, 24 * 3600000);
        let today = Period {
            start: p.start,
            end: p.start + 10101,
        };
        let past = prior(&Query::new(), tz, today).unwrap().unwrap();
        assert_eq!(past.end - past.start, 10101);
    }
}
