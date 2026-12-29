use crate::{
    access::Access,
    auth::Session,
    crypto::sha,
    db::{Store, boundary, date, now},
    error::{Error, Result},
    filters::{Filter, field, integer, period},
    money::usd,
    server::Query,
};
use axum::response::{IntoResponse, Response};
use chrono::{Days, TimeZone};
use rusqlite::{params, params_from_iter};
use serde_json::{Value as V, json};

pub fn desk(db: &Store, project: Option<&str>) -> Result<V> {
    let end = now();
    let start = boundary(end, db.zone, "day");
    let month = boundary(end, db.zone, "month");
    let first = db
        .zone
        .timestamp_millis_opt(start)
        .single()
        .unwrap()
        .checked_sub_days(Days::new(6))
        .ok_or_else(Error::internal)?
        .timestamp_millis();
    let totals=db.one("SELECT count(*) requests,COALESCE(sum(charged),0) charged,COALESCE(sum(hold),0) held,COALESCE(sum(input+output),0) tokens,COALESCE(sum(status IN ('ok','confirmed')),0) successes,cast(avg(ttft) AS INTEGER) latency FROM requests WHERE started>=?1 AND (?2 IS NULL OR project=?2)",params![start,project])?;
    let monthly=db.one("SELECT coalesce(sum(charged),0) spent,coalesce(sum(hold),0) held FROM usage_daily WHERE accountDay>=?1 AND (?2 IS NULL OR project=?2)",params![month,project])?;
    let days=db.all("SELECT accountDay day,count(*) requests,sum(charged) charged,sum(input+output) tokens,cast(avg(ttft) AS INTEGER) latency FROM requests WHERE accountDay>=?1 AND (?2 IS NULL OR project=?2) GROUP BY accountDay ORDER BY accountDay",params![first,project])?;
    let mut series = vec![];
    for n in (0..7).rev() {
        let t = db
            .zone
            .timestamp_millis_opt(start)
            .single()
            .unwrap()
            .checked_sub_days(Days::new(n))
            .ok_or_else(Error::internal)?
            .timestamp_millis();
        let mut item =
            days.iter().find(|r| r["day"] == t).cloned().unwrap_or_else(
                || json!({"day":t,"requests":0,"charged":0,"tokens":0,"latency":null}),
            );
        item["date"] = json!(date(t, db.zone));
        series.push(item)
    }
    let recent=db.all("SELECT id,started,model,status,charged,hold,ttft,input,output,project FROM requests WHERE ?1 IS NULL OR project=?1 ORDER BY started DESC LIMIT 8",[project])?;
    let models=db.all("SELECT model,count(*) requests,sum(charged) charged,sum(input+output) tokens,cast(avg(ttft) AS INTEGER) latency FROM requests WHERE started>=?1 AND (?2 IS NULL OR project=?2) GROUP BY model ORDER BY requests DESC LIMIT 30",params![first,project])?;
    Ok(json!({"today":totals,"monthly":monthly,"series":series,"recent":recent,"models":models}))
}
const COLUMNS: &str = "r.id,r.project,r.key,k.name keyName,r.model,r.endpoint,r.stream AS 'stream:bool',r.status,r.outcome,r.http,r.error,r.started,r.ended,r.elapsed,r.ttft,r.input,r.output,r.cached,r.price,r.charged,r.hold,r.reserved";
const DETAILS: &str = ",r.usage AS 'usage:json',r.rate AS 'rate:json',r.receipt AS 'receipt:json'";
pub fn handles(p: &str) -> bool {
    matches!(
        p,
        "logs"
            | "market"
            | "pulse"
            | "finance/summary"
            | "finance/adjustments"
            | "finance/vouchers"
            | "finance/orders"
            | "reports"
            | "requests"
            | "logs.csv"
            | "export.csv"
            | "insights"
            | "overview"
            | "movements"
            | "movements.csv"
            | "refunds"
            | "refunds.csv"
    ) || p.starts_with("logs/")
}
pub fn handle(db: &Store, s: &Session, p: &str, q: &Query) -> Result<Response> {
    let export = p.ends_with(".csv");
    let data = match p {
        "finance/summary" | "finance/adjustments" | "finance/vouchers" | "finance/orders" => {
            crate::finance::read(db, s, p, q)?
        }
        "market" => crate::market::performance(db, s, q)?,
        "pulse" => crate::pulse::overview(db, s, q)?,
        "insights" | "overview" => crate::insights::summary(db, s, q)?,
        "movements" | "movements.csv" => crate::statements::movements(db, s, q, export)?,
        "refunds" | "refunds.csv" => crate::statements::refunds(db, s, q, export)?,
        _ => logs(db, s, q, p.strip_prefix("logs/"), export)?,
    };
    if export {
        Ok(crate::statements::csv(p, &data, db.zone, s.is_admin()))
    } else {
        Ok(axum::Json(data).into_response())
    }
}
fn logs(db: &Store, s: &Session, q: &Query, id: Option<&str>, export: bool) -> Result<V> {
    let span = period(q, db.zone, now(), "all")?;
    let mut filter = Filter::new(q, s, span, false, false)?;
    if let Some(id) = id {
        filter.bind(" AND r.id=?", id)
    }
    let limit = if export {
        10000
    } else {
        integer(q, "limit", 60, 200)?
    };
    let page = if export {
        1
    } else {
        integer(q, "page", 1, 100000)?
    };
    let admin = if s.is_admin() {
        ",r.provider,r.channel,c.name channelName,r.cost,r.upstream"
    } else {
        ""
    };
    let detail = if id.is_some() && s.is_admin() {
        format!(
            "{DETAILS},r.trail AS 'trail:json',r.wholesale AS 'wholesale:json',r.returned,r.note"
        )
    } else if id.is_some() {
        DETAILS.to_owned()
    } else {
        String::new()
    };
    let totals = if id.is_none()
        && !export
        && (field(q, "page").is_some() || field(q, "totals") == Some("1"))
    {
        db.one(&format!("SELECT count(*) n,coalesce(sum(r.charged),0) charged,coalesce(sum(coalesce(json_extract(r.receipt,'$.amount'),r.charged)-r.charged),0) refunded,coalesce(sum(r.hold),0) held {}",filter.sql),params_from_iter(&filter.args))?
    } else {
        V::Null
    };
    if field(q, "before").is_some() && !export {
        filter.sql.push_str(" AND (r.started,r.id)<(?,?)");
        filter
            .args
            .push(integer(q, "before", i64::MAX, i64::MAX)?.into());
        filter
            .args
            .push(field(q, "beforeId").unwrap_or_default().to_owned().into());
    }
    let sql = format!(
        "SELECT {COLUMNS}{admin}{detail},p.name projectName,coalesce(json_extract(r.receipt,'$.amount'),r.charged)-r.charged AS refunded {} ORDER BY r.started DESC,r.id DESC LIMIT ? OFFSET ?",
        filter.sql
    );
    filter.args.extend([
        rusqlite::types::Value::Integer(limit + 1),
        ((page - 1) * limit).into(),
    ]);
    let mut rows = db.all(&sql, params_from_iter(&filter.args))?;
    if id.is_some() {
        let mut row = rows.pop().ok_or_else(Error::missing)?;
        if !s.is_admin()
            && let Some(credits) = row["receipt"]["credits"].as_array_mut()
        {
            for v in credits {
                if let Some(o) = v.as_object_mut() {
                    o.remove("note");
                }
            }
        }
        let paid=db.one("SELECT coalesce((SELECT reserved FROM coverage WHERE request=?1),0) covered,EXISTS(SELECT 1 FROM reservations WHERE request=?1) AS 'wallet:bool'",[id])?;
        let split = |k: &str| {
            let total = row[k].as_i64().unwrap_or_default();
            let plan = paid["covered"].as_i64().unwrap_or_default().min(total);
            let remainder = total - plan;
            json!({"subscription":plan,"wallet":if paid["wallet"]==true{remainder}else{0},"budget":if paid["wallet"]!=true{remainder}else{0}})
        };
        row["funding"] =
            json!({"reserved":split("reserved"),"charged":split("charged"),"held":split("hold")});
        return Ok(row);
    }
    let more = rows.len() > limit as usize;
    if more && export {
        return Err(crate::statements::large());
    }
    rows.truncate(limit as usize);
    Ok(
        json!({"rows":rows,"more":more,"totals":totals,"count":totals["n"],"page":page,"limit":limit,"from":span.start,"to":span.end}),
    )
}
fn money(v: &V, k: &str) -> String {
    usd(v[k].as_i64().unwrap_or(0))
}
fn receipt(r: &V, detail: bool) -> V {
    let mut billing = json!({"currency":"USD","price_version":r["price"],"reserved":money(r,"reserved"),"held":money(r,"hold"),"charged":money(r,"charged")});
    let mut out = json!({"object":"request","id":r["id"],"model":r["model"],"endpoint":r["endpoint"],"stream":r["stream"],"started_ms":r["started"],"ended_ms":r["ended"],"elapsed_ms":r["elapsed"],"first_content_ms":r["ttft"],"status":r["status"],"outcome":r["outcome"],"http_status":r["http"]});
    if detail {
        let bill = &r["receipt"];
        out["usage"] = r["usage"].clone();
        let trail = r["trail"].as_array().map(Vec::as_slice).unwrap_or_default();
        out["converted_to"] = trail
            .last()
            .map(|v| v["bridge"].clone())
            .unwrap_or_default();
        out["first_content_switched"] = json!(
            trail.len() > 1
                && trail[0]["firstLimit"].as_u64().is_some_and(|n| n > 0)
                && matches!(
                    trail[0]["error"].as_str(),
                    Some("first_content_timeout" | "empty_response")
                )
        );
        if let Some(id) = r["taskId"].as_str() {
            out["task"] = json!({"id":id,"status":r["taskStatus"]})
        }
        billing["legacy_total_only"] = json!(bill["legacy"] == true);
        billing["rate"] = r["rate"].clone();
        if bill["agreement"].is_object() {
            billing["agreement"] = bill["agreement"].clone();
            billing["savings"] = json!(money(bill, "savings"))
        }
        if !r["rate"]["priceWindow"].is_null() {
            billing["price_window"] = r["rate"]["priceWindow"].clone();
            billing["priced_at_ms"] = r["rate"]["pricedAt"].clone();
            billing["time_zone"] = r["rate"]["timeZone"].clone();
        }
        billing["long_context"] = bill["tier"].clone();
        if bill["threshold"].is_number() {
            billing["input_above"] = bill["threshold"].clone();
        }
        if bill["serviceTier"].is_string() {
            billing["service_tier"] = bill["serviceTier"].clone();
            billing["service_bps"] = bill["serviceBps"].clone();
        }
        if bill["batchApplied"] == true {
            billing["batch_bps"] = bill["factorBps"].clone();
        }
        let mut lines = bill["lines"].as_array().cloned().unwrap_or_default();
        for line in &mut lines {
            line["amount"] = json!(money(line, "amount"))
        }
        billing["lines"] = V::Array(lines);
        billing["credits"] = V::Array(
            bill["credits"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|v| json!({"at_ms":v["at"],"amount":money(v,"amount")}))
                .collect(),
        );
        billing["before_credits"] = json!(money(bill, "amount"));
        billing["uncovered"] = json!(money(bill, "uncovered"));
        let plan = r["covered"].as_i64().unwrap_or(0);
        let source = |k: &str| {
            let n = r[k].as_i64().unwrap_or(0);
            let used = n.min(plan);
            let wallet = if r["prepaid"] == true { n - used } else { 0 };
            (usd(used), usd(wallet), usd(n - used - wallet))
        };
        let (share, wallet, standard) = source("charged");
        let (ph, wh, sh) = source("hold");
        billing["funding"] = json!({"plan":share,"wallet":wallet,"standard":standard,"plan_held":ph,"wallet_held":wh,"standard_held":sh});
    }
    out["billing"] = billing;
    out
}
fn page_limit(q: &Query) -> Result<i64> {
    if q.get("limit").is_some_and(String::is_empty) {
        return Err(Error::invalid("每页应有 1 到 100 条记录"));
    }
    integer(q, "limit", 20, 100)
}
pub fn refunds(db: &Store, k: &Access, q: &Query) -> Result<V> {
    const MAX_MS: i64 = 9_007_199_254_740_991;
    let timestamp = |field: &str, default: i64| -> Result<i64> {
        let Some(raw) = q.get(field) else {
            return Ok(default);
        };
        if raw.len() <= 16
            && raw.bytes().all(|c| c.is_ascii_digit())
            && let Ok(n) = raw.parse::<i64>()
            && n <= MAX_MS
        {
            return Ok(n);
        }
        Err(Error::invalid("时间需使用非负 Unix 毫秒"))
    };
    let limit = page_limit(q)?;
    let from = timestamp("from_ms", 0)?;
    let to = timestamp("to_ms", MAX_MS)?;
    if from >= to {
        return Err(Error::invalid("开始时间应早于结束时间"));
    }
    let model = q
        .get("model")
        .map(|s| crate::catalog::model_name(s))
        .transpose()?;
    let request = q.get("request_id").map(|s| s.trim());
    if request.is_some_and(|s| s.is_empty() || s.len() > 128) {
        return Err(Error::invalid("无效请求编号"));
    }
    let scope = " FROM refunds f JOIN requests r ON r.id=f.request WHERE r.key=?1 AND r.project=?2 AND f.at>=?3 AND f.at<?4 AND (?5 IS NULL OR r.model=?5) AND (?6 IS NULL OR r.id=?6)";
    let sums = db.one(
        &format!("SELECT count(*) n,coalesce(sum(f.amount),0) amount{scope}"),
        params![k.id, k.project, from, to, model, request],
    )?;
    let (at, id) = if let Some(before) = q.get("before") {
        let pivot = db
            .find(
                &format!("SELECT f.at{scope} AND f.id=?7"),
                params![k.id, k.project, from, to, model, request, before],
            )?
            .ok_or_else(|| Error::new(404, "refund_not_found", "找不到该退款记录"))?;
        (
            pivot["at"].as_i64().ok_or_else(Error::internal)?,
            before.as_str(),
        )
    } else {
        (to, "")
    };
    let mut rows=db.all(&format!("SELECT f.id,f.request request_id,f.at at_ms,f.amount,r.started started_ms,r.model,r.endpoint{scope} AND (f.at,f.id)<(?7,?8) ORDER BY f.at DESC,f.id DESC LIMIT ?9"),params![k.id,k.project,from,to,model,request,at,id,limit+1])?;
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    for row in &mut rows {
        row["object"] = json!("refund");
        row["currency"] = json!("USD");
        row["amount"] = json!(money(row, "amount"))
    }
    Ok(
        json!({"object":"list","data":rows,"total_count":sums["n"],"total_amount":money(&sums,"amount"),"currency":"USD","has_more":more,"next_before":if more{rows.last().map(|v|&v["id"])}else{None}}),
    )
}
pub fn receipts(db: &Store, k: &Access, path: &str, q: &Query, idem: Option<&str>) -> Result<V> {
    let list = path == "/v1/requests";
    let handle = path.strip_prefix("/v1/requests/").unwrap_or("");
    let lookup = handle == "by-idempotency-key";
    let missing = || Error::new(404, "request_not_found", "找不到该请求记录");
    let filter = if list {
        None
    } else if lookup {
        Some(sha(idem
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 160)
            .ok_or_else(|| Error::invalid("缺少有效幂等标识"))?))
    } else {
        Some(handle.to_owned())
    };
    let name = if lookup { "dedup" } else { "id" };
    let limit = if list { page_limit(q)? } else { 1 };
    let status = if list {
        q.get("status")
            .map(|s| {
                crate::error::choice(
                    s,
                    &[
                        "pending",
                        "ok",
                        "failed",
                        "partial",
                        "cancelled",
                        "review",
                        "released",
                        "confirmed",
                    ],
                )
            })
            .transpose()?
    } else {
        None
    };
    let model = if list {
        q.get("model")
            .map(|s| crate::catalog::model_name(s))
            .transpose()?
    } else {
        None
    };
    let cursor = if list && let Some(before) = q.get("before") {
        db.find(
            "SELECT id,started FROM requests WHERE key=? AND project=? AND id=?",
            params![k.id, k.project, before],
        )?
        .ok_or_else(missing)?
    } else {
        V::Null
    };
    let columns = if list {
        String::new()
    } else {
        format!(
            "{DETAILS},r.trail AS 'trail:json',(SELECT id FROM video_tasks WHERE request=r.id) taskId,(SELECT phase FROM video_tasks WHERE request=r.id) taskStatus,(SELECT c.reserved FROM coverage c WHERE c.request=r.id) covered,EXISTS(SELECT 1 FROM reservations rs WHERE rs.request=r.id) AS 'prepaid:bool'"
        )
    };
    let sql = format!(
        "SELECT {COLUMNS}{columns} FROM requests r JOIN keys k ON r.key=k.id WHERE r.key=?1 AND r.project=?2 AND (?3 IS NULL OR r.{name}=?3) AND (?4 IS NULL OR r.status=?4) AND (?5 IS NULL OR r.model=?5) AND (r.started,r.id)<(?6,?7) ORDER BY r.started DESC,r.id DESC LIMIT ?8"
    );
    let mut rows = db.all(
        &sql,
        params![
            k.id,
            k.project,
            filter,
            status,
            model,
            cursor["started"].as_i64().unwrap_or(i64::MAX),
            cursor["id"].as_str().unwrap_or(""),
            limit + 1
        ],
    )?;
    if !list {
        return rows.first().map(|r| receipt(r, true)).ok_or_else(missing);
    }
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let items = rows.iter().map(|r| receipt(r, false)).collect::<Vec<_>>();
    Ok(
        json!({"object":"list","data":items,"has_more":more,"next_before":if more{items.last().map(|v|&v["id"])}else{None}}),
    )
}
