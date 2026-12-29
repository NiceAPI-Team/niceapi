//! Batch metadata never contains a plaintext redemption code. The initial
//! create response is the only point at which the operator receives them.
use super::{commerce, search};
use crate::{
    auth::Session,
    crypto::{id, sha, token},
    db::{Store, now},
    error::{Error, Result, choice, number, strings, text},
    filters::{field, integer},
    server::Query,
};
use rusqlite::params;
use serde_json::{Value as V, json};

pub fn issue(db: &Store, s: &Session, d: &V, p: Option<&str>) -> Result<V> {
    s.admin()?;
    let amount = commerce::positive(&d["amount"])?;
    let count = number(d, "count", 1, 1, 100)?;
    let days = number(d, "days", 30, 1, 365)?;
    let t = now();
    let expires = t + days * 86_400_000;
    let intent = commerce::optional_intent(d)?;
    let label = match d.get("label") {
        None => "",
        Some(v) => crate::status::clean(
            v.as_str()
                .ok_or_else(|| Error::invalid("批次名称需要文本"))?,
            60,
        )?,
    };
    if let Some(key)=intent&&let Some(old)=db.find("SELECT id,project,amount,count,label,created,expires FROM finance_batches WHERE actor=? AND intent=?",params![s.id,key])?{
    if old["project"].as_str()!=p||old["amount"]!=amount||old["count"]!=count||old["label"]!=label||
       old["expires"].as_i64().unwrap_or_default()-old["created"].as_i64().unwrap_or_default()!=days*86_400_000 {
       return Err(Error::conflict());
    }
    // Do not mint another batch after a dropped response. Do not reconstruct
    // secrets either. The operator can invalidate the unclaimed remainder.
    return Ok(json!({"batch":old["id"],"codes":[],"expires":old["expires"],"repeated":true}));
 }
    let batch = id("vb");
    db.execute("INSERT INTO finance_batches(id,actor,intent,label,project,amount,count,created,expires) VALUES(?,?,?,?,?,?,?,?,?)",
   params![batch,s.id,intent,label,p,amount,count,t,expires])?;
    let mut codes = Vec::with_capacity(count as usize);
    let mut add = db.prepare_cached(
        "INSERT INTO vouchers(id,hash,prefix,amount,project,created,expires) VALUES(?,?,?,?,?,?,?)",
    )?;
    let mut link = db.prepare_cached("INSERT INTO finance_codes VALUES(?,?)")?;
    for _ in 0..count {
        let raw = format!("nv_{}", token());
        let cid = id("v");
        add.execute(params![cid, sha(&raw), &raw[..9], amount, p, t, expires])?;
        link.execute(params![cid, batch])?;
        codes.push(json!({"id":cid,"token":raw}));
    }
    db.audit(
        &s.name,
        "voucher.issue",
        p.unwrap_or("*"),
        json!({"amount":amount,"count":count,"batch":batch,"expires":expires}),
    )?;
    Ok(json!({"batch":batch,"codes":codes,"expires":expires}))
}

pub fn list(db: &Store, q: &Query) -> Result<V> {
    let t = now();
    let project = field(q, "project");
    let term = search(q)?;
    let batch = field(q, "batch");
    let page = integer(q, "page", 1, 100000)?;
    let status = field(q, "status");
    if let Some(v) = status {
        choice(v, &["available", "claimed", "revoked", "expired"])?;
    }
    let filter=" FROM vouchers v
 LEFT JOIN finance_codes c ON c.voucher=v.id LEFT JOIN finance_batches b ON b.id=c.batch
 LEFT JOIN users u ON v.claimant=u.id
 WHERE (?2 IS NULL OR (?2='*' AND v.project IS NULL) OR v.project=?2)
 AND (?3 IS NULL OR (?3='legacy' AND c.batch IS NULL) OR c.batch=?3)
 AND (?4 IS NULL OR instr(lower(v.prefix||' '||v.id||' '||coalesce(b.label,'')||' '||coalesce(c.batch,'')||' '||coalesce(u.name,'')),lower(?4))>0)";
    let state = "CASE WHEN v.claimed IS NOT NULL THEN 'claimed' WHEN v.revoked IS NOT NULL THEN 'revoked' WHEN v.expires<=?1 THEN 'expired' ELSE 'available' END";
    let mut rows=db.all(&format!("SELECT v.id,v.prefix,v.amount,v.created,v.expires,v.project,v.claimed,v.target,v.revoked,u.name claimant,b.label,c.batch,{state} status {filter}
    AND (?5 IS NULL OR ({state})=?5) ORDER BY v.created DESC,v.id DESC LIMIT 21 OFFSET ?6"),
    params![t,project,batch,term,status,(page-1)*20])?;
    let more = rows.len() > 20;
    rows.truncate(20);
    let counts = db.all(
        &format!("SELECT {state} status,count(*) n {filter} GROUP BY 1"),
        params![t, project, batch, term],
    )?;
    let batches=db.all("SELECT b.id,b.label,b.project,b.created,b.expires,b.amount,b.count,u.name actor,
   (SELECT count(*) FROM finance_codes c JOIN vouchers v ON v.id=c.voucher WHERE c.batch=b.id AND v.claimed IS NULL AND v.revoked IS NULL AND v.expires>?1) available,
   (SELECT count(*) FROM finance_codes c JOIN vouchers v ON v.id=c.voucher WHERE c.batch=b.id AND v.claimed IS NOT NULL) claimed
 FROM finance_batches b JOIN users u ON b.actor=u.id WHERE (?2 IS NULL OR (?2='*' AND b.project IS NULL) OR b.project=?2)
 ORDER BY b.id=?3 DESC,b.created DESC,b.id DESC LIMIT 40",params![t,project,batch])?;
    Ok(json!({"rows":rows,"counts":counts,"batches":batches,"more":more,"at":t}))
}

pub fn void(db: &Store, s: &Session, d: &V) -> Result<V> {
    let ts = now();
    let reason = text(d, "reason", 160)?;
    let batch = d.get("batch").map(|_| text(d, "batch", 128)).transpose()?;
    let ids = if let Some(batch) = batch {
        if !d["ids"].is_null() {
            return Err(Error::invalid("请按批次或勾选记录作废，不能同时选择"));
        }
        db.all("SELECT v.id FROM finance_codes c JOIN vouchers v ON v.id=c.voucher WHERE c.batch=? AND v.claimed IS NULL AND v.revoked IS NULL AND v.expires>? LIMIT 101",params![batch,ts])?
   .into_iter().filter_map(|r|r["id"].as_str().map(str::to_owned)).collect::<Vec<_>>()
    } else {
        strings(&d["ids"], 100)?
    };
    if ids.is_empty()
        || ids.len() > 100
        || ids.len() as i64 != number(d, "expectedCount", 0, 1, 100)?
    {
        return Err(Error::conflict());
    }
    let mut total = 0i64;
    for key in &ids {
        let value=db.find("SELECT amount FROM vouchers WHERE id=? AND claimed IS NULL AND revoked IS NULL AND expires>?",params![key,ts])?.ok_or_else(Error::conflict)?;
        total = total
            .checked_add(value["amount"].as_i64().ok_or_else(Error::internal)?)
            .ok_or_else(Error::internal)?;
    }
    if d["expectedNano"].as_str() != Some(total.to_string().as_str()) {
        return Err(Error::conflict());
    }
    for key in &ids {
        if db.execute("UPDATE vouchers SET revoked=? WHERE id=? AND claimed IS NULL AND revoked IS NULL AND expires>?",params![ts,key,ts])?!=1{return Err(Error::conflict());}
    }
    let reference = id("void");
    db.audit(
        &s.name,
        "voucher.void",
        &reference,
        json!({"batch":batch,"ids":ids,"reason":reason,"totalNano":total.to_string()}),
    )?;
    Ok(json!({"count":ids.len(),"totalNano":total.to_string(),"id":reference}))
}
