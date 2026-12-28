//! Wallet and refund reporting. Customer exports never include internal
//! transfer notes, upstream identities, account credentials or actors.
use crate::{
    auth::Session,
    commerce,
    db::{Store, date, now},
    error::{Error, Result, choice},
    filters::{Filter, field, integer, period},
    money::usd,
    server::Query,
};
use axum::response::{IntoResponse, Response};
use chrono::{DateTime, SecondsFormat};
use chrono_tz::Tz;
use rusqlite::{params, params_from_iter};
use serde_json::{Value as V, json};

pub fn large() -> Error {
    Error::new(
        400,
        "export_limit",
        "超过单次导出上限 10000 条，请缩小日期范围或增加筛选条件",
    )
}
pub fn movements(db: &Store, s: &Session, q: &Query, export: bool) -> Result<V> {
    let pid = field(q, "project").unwrap_or_else(|| s.project());
    s.scope(pid)?;
    let p = period(q, db.zone, now(), "all")?;
    let kind = field(q, "kind");
    if let Some(k) = kind {
        choice(
            k,
            &[
                "credit", "debit", "voucher", "usage", "refund", "reward", "purchase", "deposit",
                "payment", "redeem", "adjust",
            ],
        )?;
    }
    let cursor = if export {
        i64::MAX
    } else {
        integer(q, "before", i64::MAX, i64::MAX)?
    };
    let limit = if export { 10000 } else { 50 };
    let extra = if s.is_admin() && !export {
        ",actor,note"
    } else {
        ""
    };
    let sql = format!(
        "SELECT id,project,at,kind,amount,balance,ref{extra} FROM movements WHERE project=?1 AND id<?2 AND at>=?3 AND at<?4 AND (?5 IS NULL OR kind=?5) ORDER BY id DESC LIMIT ?6"
    );
    let mut rows = db.all(
        &sql,
        params![pid, cursor, p.start, p.end, kind, limit as i64 + 1],
    )?;
    let more = rows.len() > limit;
    if more && export {
        return Err(large());
    }
    rows.truncate(limit);
    if export {
        rows.reverse()
    }
    let totals=db.one("SELECT count(*) n,coalesce(sum(max(amount,0)),0) incoming,coalesce(sum(max(-amount,0)),0) outgoing,coalesce(sum(amount),0) net FROM movements WHERE project=?1 AND at>=?2 AND at<?3 AND (?4 IS NULL OR kind=?4)",params![pid,p.start,p.end,kind])?;
    Ok(
        json!({"wallet":commerce::wallet(db,pid)?,"totals":totals,"rows":rows,"more":more,"from":p.start,"to":p.end}),
    )
}
pub fn posted(
    db: &Store,
    s: &Session,
    q: &Query,
    p: crate::filters::Period,
    posted: bool,
) -> Result<V> {
    let f = Filter::new(q, s, p, true, posted)?;
    db.one(&format!("SELECT count(*) n,count(DISTINCT f.request) requests,coalesce(sum(f.amount),0) amount {}",f.sql),params_from_iter(&f.args))
}
pub fn refunds(db: &Store, s: &Session, q: &Query, export: bool) -> Result<V> {
    let p = period(q, db.zone, now(), "today")?;
    let at = choice(
        field(q, "basis").unwrap_or("posted"),
        &["posted", "original"],
    )? == "posted";
    let mut f = Filter::new(q, s, p, true, at)?;
    let page = if export {
        1
    } else {
        integer(q, "page", 1, 1_000_000)?
    };
    let size = if export { 10000 } else { 15 };
    let extra = if s.is_admin() {
        ",r.channel,c.name channelName"
    } else {
        ""
    };
    let sql = format!(
        "SELECT f.id,f.at,f.amount,f.request,r.started,r.project,p.name projectName,r.key,k.name keyName,r.model,r.endpoint{extra} {} ORDER BY f.at DESC,f.id DESC LIMIT ? OFFSET ?",
        f.sql
    );
    f.args.extend([
        rusqlite::types::Value::Integer(size + 1),
        ((page - 1) * size).into(),
    ]);
    let mut rows = db.all(&sql, params_from_iter(&f.args))?;
    let more = rows.len() > size as usize;
    if more && export {
        return Err(large());
    }
    rows.truncate(size as usize);
    let mut body = posted(db, s, q, p, at)?;
    body.as_object_mut().ok_or_else(Error::internal)?.extend(
        json!({"rows":rows,"page":page,"size":size,"more":more,"from":p.start,"to":p.end})
            .as_object()
            .unwrap()
            .clone(),
    );
    Ok(body)
}
fn cell(s: &str) -> String {
    let prefix =
        if s.trim_start().starts_with(['+', '-', '=', '@']) || s.starts_with(['\t', '\r', '\n']) {
            "'"
        } else {
            ""
        };
    format!(
        "\"{prefix}{}\"",
        s.replace('"', "\"\"").replace(['\r', '\n'], " ")
    )
}
fn utc(ts: i64) -> String {
    DateTime::from_timestamp_millis(ts)
        .map(|d| d.to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_default()
}
pub fn csv(path: &str, data: &V, zone: Tz, admin: bool) -> Response {
    let wallet = path == "movements.csv";
    let refunds = path == "refunds.csv";
    let (name, fields) = if wallet {
        (
            "wallet",
            "id,utc,billingDate,project,kind,amountUSD,balanceUSD,reference",
        )
    } else if refunds {
        (
            "refunds",
            "id,refundUTC,request,requestUTC,projectName,keyName,model,endpoint,refundedUSD",
        )
    } else {
        (
            "usage",
            "id,time_ms,model,key,status,input,output,charged_usd,held_usd,ttft_ms,project,endpoint,cached_tokens,refunded_usd,elapsed_ms,price_version",
        )
    };
    let mut output = format!("\u{feff}{fields}");
    if admin && !wallet {
        output.push_str(if refunds {
            ",channelName"
        } else {
            ",channelName,cost_usd"
        })
    }
    output.push_str("\r\n");
    for r in data["rows"].as_array().into_iter().flatten() {
        let txt = |k: &str| cell(r[k].as_str().unwrap_or_default());
        let n = |k: &str| r[k].as_i64().unwrap_or_default();
        let int = |k: &str| r[k].as_i64().map(|v| v.to_string()).unwrap_or_default();
        let price = |k: &str| r[k].as_i64().map(usd).unwrap_or_default();
        let mut row = if wallet {
            vec![
                int("id"),
                cell(&utc(n("at"))),
                cell(&date(n("at"), zone)),
                txt("project"),
                txt("kind"),
                price("amount"),
                price("balance"),
                txt("ref"),
            ]
        } else if refunds {
            vec![
                txt("id"),
                cell(&utc(n("at"))),
                txt("request"),
                cell(&utc(n("started"))),
                txt("projectName"),
                txt("keyName"),
                txt("model"),
                txt("endpoint"),
                price("amount"),
            ]
        } else {
            vec![
                txt("id"),
                int("started"),
                txt("model"),
                txt("keyName"),
                txt("status"),
                int("input"),
                int("output"),
                price("charged"),
                price("hold"),
                int("ttft"),
                txt("projectName"),
                txt("endpoint"),
                int("cached"),
                price("refunded"),
                int("elapsed"),
                int("price"),
            ]
        };
        if admin && !wallet {
            row.push(txt("channelName"));
            if !refunds {
                row.push(price("cost"))
            }
        }
        output.push_str(&row.join(","));
        output.push_str("\r\n");
    }
    (
        [
            ("content-type", "text/csv; charset=utf-8".to_owned()),
            (
                "content-disposition",
                format!("attachment; filename=\"niceapi-{name}.csv\""),
            ),
        ],
        output,
    )
        .into_response()
}
