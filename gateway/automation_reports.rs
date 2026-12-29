//! Deliberately small, allowlisted report projections. Avoid serializing raw
//! requests, mutable settings, credentials, ledger comments or audit subjects.
use super::*;
use crate::{money::usd, routing::Routes};
use std::collections::BTreeMap;

fn invalid() -> Error {
    Error::invalid("不支持的查询参数、时间范围或游标。")
}
fn numeric(value: &str) -> Result<i64> {
    value
        .parse::<i64>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(invalid)
}
fn query(q: &Query, allowed: &[&str], max: i64) -> Result<i64> {
    if !q.keys().all(|name| allowed.contains(&name.as_str())) {
        return Err(invalid());
    }
    let size = q
        .get("limit")
        .map(|v| numeric(v))
        .transpose()?
        .unwrap_or(max);
    if size > max {
        return Err(invalid());
    }
    Ok(size)
}

struct Window {
    hours: i64,
    end: i64,
    before: i64,
    after: i64,
    limit: i64,
}
impl Window {
    fn parse(q: &Query) -> Result<Self> {
        let limit = query(q, &["window", "cursor", "limit"], 1000)?;
        let hours = match q.get("window").map(String::as_str).unwrap_or("24h") {
            "1h" => 1,
            "24h" => 24,
            "7d" => 168,
            _ => return Err(invalid()),
        };
        let t = now();
        let mut w = Self {
            hours,
            end: t,
            before: t,
            after: 0,
            limit,
        };
        if let Some(cursor) = q.get("cursor") {
            let bits = cursor.split('.').map(numeric).collect::<Result<Vec<_>>>()?;
            let [end, before, after, window] = bits.as_slice() else {
                return Err(invalid());
            };
            if *end > t
                || *end < t - 24 * HOUR
                || *before > *end
                || *before < *end - hours * HOUR
                || *window != hours
            {
                return Err(invalid());
            }
            w.end = *end;
            w.before = *before;
            w.after = *after;
        }
        Ok(w)
    }
    fn start(&self) -> i64 {
        self.end - self.hours * HOUR
    }
    fn next(&self, rows: &mut Vec<V>) -> Option<String> {
        if rows.len() <= self.limit as usize {
            return None;
        }
        rows.pop();
        let last = rows.last()?;
        Some(format!(
            "{}.{}.{}.{}",
            self.end, last["at"], last["cursor"], self.hours
        ))
    }
}

fn summary(db: &Store, pid: &str, kind: &str, q: &Query) -> Result<V> {
    let w = Window::parse(q)?;
    // Bound work even for very busy projects. The cursor holds a fixed upper
    // timestamp and row tie-breaker, so equally timed requests are not dropped.
    let mut rows = if kind == "usage" {
        db.all("SELECT rowid AS cursor,started AS at,status,input,output,cached,charged,hold FROM requests
       WHERE project=?1 AND started BETWEEN ?2 AND ?3 AND (started<?3 OR rowid>?4)
       ORDER BY started DESC,rowid ASC LIMIT ?5",
       params![pid,w.start(),w.before,w.after,w.limit+1])?
    } else {
        db.all("SELECT id AS cursor,at,action FROM audit WHERE at BETWEEN ?1 AND ?2 AND (at<?2 OR id>?3)
       ORDER BY at DESC,id ASC LIMIT ?4",params![w.start(),w.before,w.after,w.limit+1])?
    };
    let next = w.next(&mut rows);
    let mut counts = BTreeMap::<String, usize>::new();
    let mut totals = [0i64; 5];
    for row in &rows {
        let field = if kind == "usage" { "status" } else { "action" };
        let key = row[field]
            .as_str()
            .filter(|s| {
                s.len() <= 64
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            })
            .unwrap_or("other");
        *counts.entry(key.into()).or_default() += 1;
        if kind == "usage" {
            for (n, k) in totals
                .iter_mut()
                .zip(["input", "output", "cached", "charged", "hold"])
            {
                *n = n
                    .checked_add(row[k].as_i64().unwrap_or(0))
                    .ok_or_else(Error::internal)?;
            }
        }
    }
    let mut out = json!({"from":w.start(),"through":w.end,"count":rows.len(),"nextCursor":next});
    if kind == "usage" {
        let [input, output, cached, charged, held] = totals;
        out["project"] = json!(pid);
        out["statuses"] = json!(counts);
        out["tokens"] = json!({"input":input,"output":output,"cached":cached});
        out["chargedUsd"] = json!(usd(charged));
        out["heldUsd"] = json!(usd(held));
    } else {
        out["actions"] = json!(counts);
    }
    Ok(out)
}

fn decimal(row: &mut V, field: &str) {
    if let Some(n) = row[field].as_i64() {
        row[field] = json!(usd(n));
    }
}
pub(super) fn read(db: &Store, routes: &Routes, pid: &str, path: &str, q: &Query) -> Result<V> {
    if path == "usage" || path == "audit" {
        return summary(db, pid, path, q);
    }
    let limit = query(q, &["cursor", "limit"], 100)?;
    let before = q
        .get("cursor")
        .map(|v| numeric(v))
        .transpose()?
        .unwrap_or(i64::MAX);
    let mut rows=match path{
   "ledger"=>db.all("SELECT id AS cursor,id,at,kind,amount AS amountUsd,balance AS balanceUsd FROM movements
      WHERE project=? AND id<? ORDER BY id DESC LIMIT ?",params![pid,before,limit+1])?,
   "keys"=>db.all("SELECT rowid AS cursor,id,created,lastUsed,expires,revoked,enabled AS 'enabled:bool',rpm,parallel,period,budget AS budgetUsd FROM keys
      WHERE project=? AND rowid<? ORDER BY rowid DESC LIMIT ?",params![pid,before,limit+1])?,
   "health"=>db.all("SELECT rowid AS cursor,id,enabled AS 'enabled:bool' FROM channels
      WHERE archived=0 AND rowid<? ORDER BY rowid DESC LIMIT ?",params![before,limit+1])?,
   _=>return Err(Error::missing()),
 };
    let next = if rows.len() > limit as usize {
        rows.pop();
        rows.last().map(|last| last["cursor"].to_string())
    } else {
        None
    };
    let health = if path == "health" {
        routes.health()
    } else {
        V::Null
    };
    for row in &mut rows {
        row.as_object_mut()
            .ok_or_else(Error::internal)?
            .remove("cursor");
        match path {
            "ledger" => {
                decimal(row, "amountUsd");
                decimal(row, "balanceUsd");
            }
            "keys" => decimal(row, "budgetUsd"),
            "health" => {
                let metrics = &health[text(row, "id", 96)?];
                row["state"] = if row["enabled"] == false {
                    json!("disabled")
                } else {
                    json!(metrics["state"].as_str().unwrap_or("unknown"))
                };
                for field in ["failures", "inFlight", "rpm", "tpm"] {
                    row[field] = json!(metrics[field].as_i64().unwrap_or(0));
                }
            }
            _ => unreachable!(),
        }
    }
    let mut data = json!({"items":rows,"nextCursor":next});
    if path != "health" {
        data["project"] = json!(pid)
    }
    if path == "ledger" {
        let mut wallet=db.one("SELECT coalesce(r.prepaid,0) AS 'prepaid:bool',w.balance AS balanceUsd,w.held AS heldUsd,w.balance-w.held AS availableUsd
      FROM projects p LEFT JOIN wallets w ON w.project=p.id LEFT JOIN project_rules r ON r.project=p.id WHERE p.id=?",[pid])?;
        for col in ["balanceUsd", "heldUsd", "availableUsd"] {
            decimal(&mut wallet, col)
        }
        data["wallet"] = wallet;
    }
    Ok(data)
}
