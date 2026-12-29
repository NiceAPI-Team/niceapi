//! A request has one durable reservation and at most one terminal write.
//! The v16 triggers maintain daily rollups, prepaid balances and plan shares.
use crate::{
    access::{Access, PERIODS},
    crypto::{id, sha},
    db::{Store, boundary, now},
    error::{Error, Result, choice, number, text},
    money::{self, Usage, invoice, usd},
    plans::{self, Funds},
};
use rusqlite::params;
use serde_json::{Value as V, json};

pub struct Forecast {
    pub funds: Funds,
    pub limits: Vec<V>,
    pub constraint: V,
    pub remaining: Option<i64>,
}
impl Forecast {
    pub fn available(&self) -> Option<i64> {
        self.remaining.into_iter().chain(self.funds.available).min()
    }
    pub fn check(&self, amount: i64) -> Result<()> {
        if self.funds.paused {
            return Err(Error::new(
                403,
                "subscription_expired",
                "项目套餐已到期或扣费方式不可用",
            ));
        }
        if self
            .remaining
            .is_some_and(|n| amount > n && self.funds.available.is_none_or(|f| n <= f))
        {
            return Err(Error::new(
                402,
                "budget_exceeded",
                "预算不足以预留本次请求上限",
            ));
        }
        if self.funds.available.is_some_and(|n| amount > n) {
            return Err(Error::new(
                402,
                if self.funds.sub["active"] == true {
                    "subscription_limit"
                } else {
                    "insufficient_balance"
                },
                "项目可用额度不足",
            ));
        }
        Ok(())
    }
}
pub fn forecast(db: &Store, k: &Access, name: &str, ts: i64) -> Result<Forecast> {
    limits_for(
        db,
        &k.project,
        &k.rules,
        k.record["projectBudget"].as_i64(),
        Some(k),
        name,
        ts,
    )
}
pub fn project_funds(
    db: &Store,
    project: &str,
    rules: &V,
    monthly: Option<i64>,
    ts: i64,
) -> Result<Forecast> {
    limits_for(db, project, rules, monthly, None, "", ts)
}
fn limits_for(
    db: &Store,
    project: &str,
    rules: &V,
    monthly: Option<i64>,
    key: Option<&Access>,
    name: &str,
    ts: i64,
) -> Result<Forecast> {
    let mut limits = Vec::new();
    let funds = plans::funding(db, project, rules, ts)?;
    let key_id = key.map(|k| k.id.as_str());
    let sub = &funds.sub;
    let mut remaining = None;
    let mut constraint = V::Null;
    let mut add = |source: &str, period: &str, cap: i64| -> Result<()> {
        let start = boundary(ts, db.zone, period);
        let row=match source{
            "project"=>db.one("SELECT coalesce(sum(charged),0) charged,coalesce(sum(hold),0) held FROM usage_daily WHERE project=? AND accountDay>=?",params![project,start])?,
            "model"=>db.one("SELECT coalesce(sum(charged),0) charged,coalesce(sum(hold),0) held FROM usage_daily WHERE key=? AND model=? AND accountDay>=?",params![key_id,name,start])?,
            "subscription"=>db.one("SELECT coalesce(sum(charged),0) charged,coalesce(sum(held),0) held FROM subscription_daily WHERE subscription=? AND accountDay>=?",params![sub["id"].as_str(),start])?,
            _=>db.one("SELECT coalesce(sum(charged),0) charged,coalesce(sum(hold),0) held FROM usage_daily WHERE key=? AND accountDay>=?",params![key_id,start])?
        };
        let charged = row["charged"].as_i64().unwrap();
        let held = row["held"].as_i64().unwrap();
        let left = (cap - charged - held).max(0);
        let reset = if period == "lifetime" {
            None
        } else {
            Some(plans::cycle(0, i64::MAX, ts, &json!({"cycle":period}), db.zone)?.1)
        };
        let (start, reset) = if source == "subscription" {
            let ends = sub["ends"].as_i64().ok_or_else(Error::internal)?;
            (
                start.max(sub["starts"].as_i64().ok_or_else(Error::internal)?),
                Some(reset.unwrap_or(ends).min(ends)),
            )
        } else {
            (start, reset)
        };
        if remaining.is_none_or(|v| left < v) {
            remaining = Some(left);
            constraint = json!({"scope":source,"period":period,"reset_ms":reset});
        }
        limits.push(json!({"scope":source,"period":period,"since_ms":start,"reset_ms":reset,"limit":usd(cap),"spent":usd(charged),"held":usd(held),"remaining":usd(left)}));
        Ok(())
    };
    let period = key
        .and_then(|k| k.record["period"].as_str())
        .unwrap_or("month");
    for p in PERIODS {
        if let Some(cap) = if p == "month" {
            monthly
        } else {
            rules["windows"][p].as_i64()
        } {
            add("project", p, cap)?
        }
        if let Some(k) = key {
            let requested = if p == period {
                k.record["budget"].as_i64()
            } else {
                k.record["windows"][p].as_i64()
            };
            let enforced = k.rules["perKey"][p].as_i64();
            if let Some(limit) = requested.into_iter().chain(enforced).min() {
                add(
                    if Some(limit) == enforced {
                        "project_key"
                    } else {
                        "key"
                    },
                    p,
                    limit,
                )?
            }
        }
        if let Some(limit) = sub["terms"]["windows"][p].as_i64() {
            add("subscription", p, limit)?
        }
    }
    if !name.is_empty()
        && let Some(k) = key
        && let Some(cap) = k.record["modelCaps"][name].as_i64()
    {
        add("model", period, cap)?
    }
    if funds
        .available
        .is_some_and(|n| remaining.is_none_or(|left| n < left))
    {
        let scope = if funds.paused {
            "expired"
        } else if sub["active"] == true && funds.billing != "wallet" {
            if funds.wallet { "plan_wallet" } else { "plan" }
        } else {
            "wallet"
        };
        constraint = json!({"scope":scope,"period":sub["terms"]["cycle"],"reset_ms":sub["end"]});
    }
    Ok(Forecast {
        funds,
        limits,
        remaining,
        constraint,
    })
}
pub struct Admit<'a> {
    pub endpoint: &'a str,
    pub stream: bool,
    pub input: i64,
    pub output: i64,
    pub idem: Option<&'a str>,
}
#[derive(Debug, Clone)]
pub struct Ticket {
    pub id: String,
    pub ts: i64,
    pub rate: V,
    pub reserved: i64,
}
pub fn admit(db: &Store, k: &Access, m: &V, params: Admit<'_>) -> Result<Ticket> {
    admit_at(db, k, m, params, now())
}
pub(crate) fn admit_at(
    db: &Store,
    k: &Access,
    m: &V,
    params: Admit<'_>,
    ts: i64,
) -> Result<Ticket> {
    let name = text(m, "name", 160)?;
    if !k.allows(name) {
        return Err(Error::new(404, "model_not_found", "模型不可用"));
    }
    let reserved = money::ceiling(&m["rate"], params.input, params.output)?;
    let dedup = if let Some(key) = params.idem {
        let key = key.trim();
        if key.is_empty() || key.len() > 160 {
            return Err(Error::invalid("幂等标识长度需为 1 至 160 字节"));
        }
        let digest = sha(key);
        if let Some(row) = db.find(
            "SELECT id FROM requests WHERE key=? AND dedup=?",
            params![k.id, digest],
        )? {
            return Err(Error::new(
                409,
                "duplicate_request",
                format!("幂等标识已使用，原请求 {}", row["id"].as_str().unwrap()),
            ));
        }
        Some(digest)
    } else {
        None
    };
    for (field, selector, values, rate_err, concurrency_err) in [
        (
            "project",
            &k.project,
            &k.rules,
            "project_rate_limit",
            "project_concurrency",
        ),
        ("key", &k.id, &k.record, "rate_limit", "concurrency_limit"),
    ] {
        let parallel = values["parallel"].as_i64().unwrap_or(0);
        if parallel > 0
            && db.scalar(
                &format!("SELECT count(*) FROM requests WHERE {field}=? AND status='pending'"),
                [selector],
            )? >= parallel
        {
            return Err(Error::new(429, concurrency_err, "并发请求数量已达到上限"));
        }
        let rpm = values["rpm"].as_i64().unwrap_or(0);
        if rpm > 0
            && db.scalar(
                &format!("SELECT count(*) FROM requests WHERE {field}=? AND started>?"),
                params![selector, ts - 60_000],
            )? >= rpm
        {
            return Err(Error::new(429, rate_err, "每分钟请求次数已达到上限"));
        }
    }
    let units = params.input.saturating_add(params.output);
    crate::capacity::check(db, k, ts, units)?;
    let f = forecast(db, k, name, ts)?;
    f.check(reserved)?;
    let rid = id("req");
    db.execute("INSERT INTO requests(id,started,key,project,model,endpoint,stream,status,hold,reserved,price,rate,dedup,accountDay) VALUES(?,?,?,?,?,?,?,'pending',?,?,?,?,?,?)",
        params![rid,ts,k.id,k.project,name,params.endpoint,params.stream,reserved,reserved,m["priceId"].as_i64(),m["rate"].to_string(),dedup,boundary(ts,db.zone,"day")])?;
    crate::capacity::hold(db, k, &rid, ts, units)?;
    plans::reserve(db, k, &rid, reserved, &f.funds)?;
    db.execute("UPDATE keys SET lastUsed=? WHERE id=?", params![ts, k.id])?;
    if let Some(until)=k.grace&&db.execute("UPDATE key_grace SET lastUsed=?1,accepted=accepted+1 WHERE key=?2 AND expires=?3 AND expires>?1",params![ts,k.id,until])?!=1{return Err(Error::new(401,"invalid_api_key","旧密钥过渡期已结束"))}
    Ok(Ticket {
        id: rid,
        ts,
        rate: m["rate"].clone(),
        reserved,
    })
}
#[derive(Debug, Default)]
pub struct Outcome {
    pub status: &'static str,
    pub code: u16,
    pub error: Option<&'static str>,
    pub delivered: bool,
    pub uncertain: bool,
    pub force_review: bool,
    pub empty_tool: bool,
    pub provider: Option<String>,
    pub channel: Option<String>,
    pub upstream: Option<String>,
    pub returned: Option<String>,
    pub trail: Vec<V>,
    pub usage: Option<Usage>,
    pub wholesale: Option<V>,
    pub ttft: Option<i64>,
}
impl Outcome {
    pub fn failed(code: u16, reason: &'static str) -> Self {
        Self {
            status: "failed",
            code,
            error: Some(reason),
            ..Self::default()
        }
    }
}
fn receipt(rate: &V, usage: Usage, reserved: i64) -> Result<V> {
    crate::media::verify(rate, usage)?;
    let bill = invoice(rate, usage)?;
    let mut receipt = json!({"amount":bill.amount.min(reserved),"uncovered":(bill.amount-reserved).max(0),"reserved":reserved,"tier":bill.tier,"lines":bill.lines});
    if let Some(n) = bill.threshold {
        receipt["threshold"] = json!(n)
    }
    if rate["agreement"].is_object() {
        let mut public = rate.clone();
        crate::agreements::apply(&mut public, V::Null);
        receipt["agreement"] = rate["agreement"].clone();
        if let Ok(list) = invoice(&public, usage) {
            receipt["listAmount"] = json!(list.amount);
            receipt["savings"] = json!((list.amount - bill.amount).max(0))
        }
    }
    if rate["batchApplied"] == true {
        receipt["batchApplied"] = json!(true);
        receipt["factorBps"] = json!(crate::tariff::factor(rate) as i64);
    }
    if !usage.detail.service_tier.missing() || !rate["serviceBps"].is_null() {
        receipt["serviceTier"] = json!(usage.detail.service_tier.label());
        receipt["serviceBps"] = json!(crate::tariff::service_factor(rate, usage));
    }
    if !rate["priceWindow"].is_null() {
        for k in ["priceWindow", "timeZone", "pricedAt"] {
            receipt[k] = rate[k].clone();
        }
    }
    Ok(receipt)
}
pub fn complete(db: &Store, ticket: &Ticket, out: &Outcome) -> Result<V> {
    complete_at(db, ticket, out, now())
}
pub(crate) fn complete_at(db: &Store, ticket: &Ticket, out: &Outcome, ended: i64) -> Result<V> {
    let billable = out.status == "ok" || out.delivered;
    let mut review = out.force_review
        || out.usage.is_none()
            && (out.uncertain && ticket.reserved > 0
                || billable && ticket.rate["mode"] == "tokens");
    let used = out.usage.unwrap_or_default();
    let mut issue = out.error;
    let mut cost = None;
    if out.empty_tool {
        cost = out.wholesale.as_ref().map(|_| 0)
    } else if let Some(wholesale) = out.wholesale.as_ref()
        && (out.usage.is_some() || wholesale["mode"] != "tokens" && out.status == "ok")
    {
        match crate::media::verify(wholesale, used).and_then(|_| invoice(wholesale, used)) {
            Ok(b) => cost = Some(b.amount),
            Err(e) => {
                review = true;
                issue = Some(e.code)
            }
        }
    }
    let bill = if out.empty_tool && billable && !review {
        Some(
            json!({"amount":0,"reserved":ticket.reserved,"uncovered":0,"lines":[],"emptyResult":true}),
        )
    } else if billable && !review {
        match receipt(&ticket.rate, used, ticket.reserved) {
            Ok(v) => Some(v),
            Err(e) => {
                review = true;
                issue = Some(e.code);
                None
            }
        }
    } else {
        None
    };
    let charged = bill
        .as_ref()
        .and_then(|v| v["amount"].as_i64())
        .unwrap_or(0);
    let status = if review { "review" } else { out.status };
    if review && issue.is_none() {
        issue = Some("missing_usage")
    }
    let held = if review { ticket.reserved } else { 0 };
    let n=db.execute("UPDATE requests SET ended=?,provider=?,channel=?,upstream=?,returned=?,status=?,http=?,error=?,hold=?,charged=?,cost=?,wholesale=?,usage=?,receipt=?,trail=?,input=?,output=?,cached=?,elapsed=?,ttft=?,outcome=? WHERE id=? AND status='pending'",
        params![ended,out.provider,out.channel,out.upstream,out.returned,status,out.code,issue,held,charged,cost,out.wholesale.as_ref().map(V::to_string),out.usage.map(|u|json!(u).to_string()),bill.as_ref().map(V::to_string),json!(out.trail).to_string(),used.total_in(),used.output,used.read,(ended-ticket.ts).max(0),out.ttft,out.status,ticket.id])?;
    if n != 1 {
        return Err(Error::new(
            409,
            "already_settled",
            "请求已完成，不能重复结算",
        ));
    }
    Ok(
        json!({"id":ticket.id,"status":status,"charged":charged,"held":held,"reserved":ticket.reserved}),
    )
}
pub fn reconcile(db: &Store, actor: &str, rid: &str, d: &V) -> Result<V> {
    let action = choice(text(d, "action", 16)?, &["release", "confirm"])?;
    let note = text(d, "note", 260)?;
    let row=db.find("SELECT rate AS 'rate:json',wholesale AS 'wholesale:json',reserved,hold FROM requests WHERE id=? AND status='review'",[rid])?.ok_or_else(||Error::new(409,"already_settled","请求无需核对或已处理"))?;
    let release = action == "release";
    let usage = if release {
        Usage::default()
    } else {
        Usage::parse(&d["usage"])?
    };
    let bill = if release {
        V::Null
    } else {
        receipt(&row["rate"], usage, row["reserved"].as_i64().unwrap())?
    };
    let cost = if !release && !row["wholesale"].is_null() {
        crate::media::verify(&row["wholesale"], usage)?;
        Some(invoice(&row["wholesale"], usage)?.amount)
    } else {
        None
    };
    let charged = bill["amount"].as_i64().unwrap_or(0);
    db.execute("UPDATE requests SET status=?,hold=0,charged=?,cost=?,usage=?,receipt=?,input=?,output=?,cached=?,note=? WHERE id=? AND status='review'",params![if release{"released"}else{"confirmed"},charged,cost,(!release).then(||json!(usage).to_string()),(!release).then(||bill.to_string()),usage.total_in(),usage.output,usage.read,note,rid])?;
    db.audit(
        actor,
        &format!("review.{action}"),
        rid,
        json!({"note":note,"charged":usd(charged)}),
    )?;
    Ok(json!({"charged":charged,"released":row["hold"].as_i64().unwrap()-charged}))
}
pub fn refund(db: &Store, actor: &str, rid: &str, d: &V) -> Result<V> {
    let note = text(d, "note", 260)?;
    let amount = crate::commerce::positive(&d["amount"])?;
    let expected = number(d, "expected", -1, 0, money::MAX)?;
    if amount > expected {
        return Err(Error::invalid("退款不能超过实付"));
    }
    let mut row = db
        .find(
            "SELECT receipt AS 'bill:json' FROM requests WHERE id=? AND charged=?",
            params![rid, expected],
        )?
        .ok_or_else(Error::conflict)?;
    let bill = &mut row["bill"];
    if !bill.is_object() {
        return Err(Error::conflict());
    }
    if bill["credits"].is_null() {
        bill["credits"] = json!([])
    }
    let credits = bill["credits"].as_array_mut().ok_or_else(Error::internal)?;
    let seq = credits.len() as i64;
    let at = now();
    let refund = id("rf");
    credits.push(json!({"amount":amount,"note":note,"at":at}));
    db.execute(
        "UPDATE requests SET charged=charged-?,receipt=? WHERE id=? AND charged=?",
        params![amount, bill.to_string(), rid, expected],
    )?;
    db.execute(
        "INSERT INTO refunds VALUES(?,?,?,?,?)",
        params![refund, rid, seq, at, amount],
    )?;
    db.audit(
        actor,
        "request.refund",
        rid,
        json!({"note":note,"amount":usd(amount),"refundId":refund}),
    )?;
    Ok(json!({"charged":expected-amount,"refundId":refund}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn debit_never_exceeds_hold() {
        let rate = money::price(&json!({"mode":"tokens","input":"1","output":"2"})).unwrap();
        let value = receipt(
            &rate,
            Usage {
                input: 100,
                output: 100,
                ..Usage::default()
            },
            100_000,
        )
        .unwrap();
        assert_eq!(value["amount"], 100_000);
        assert_eq!(value["uncovered"], 200_000);
    }
}
