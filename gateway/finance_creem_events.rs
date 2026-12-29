//! Authoritative one-time payment confirmation and exception handling.
use super::{checkout_id, environment, identifier, matches_mode, mismatch, orders, portal};
use crate::{
    commerce,
    crypto::{id, same, sha},
    db::{Store, now},
    error::{Error, Result, text},
    money::MAX,
};
use hmac::{Hmac, Mac};
use rusqlite::params;
use serde_json::{Value as V, json};
use sha2::Sha256;

fn invalid() -> Error {
    Error::new(
        400,
        "invalid_creem_notification",
        "Creem 通知签名或格式无效",
    )
}
pub(super) fn signed(secret: &str, header: &str, raw: &[u8]) -> Result<V> {
    if header.len() != 64 || !header.bytes().all(|x| x.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| invalid())?;
    mac.update(raw);
    let tag = format!("{:x}", mac.finalize().into_bytes());
    if !same(&tag, &header.to_ascii_lowercase()) {
        return Err(invalid());
    }
    serde_json::from_slice::<V>(raw)
        .ok()
        .filter(V::is_object)
        .ok_or_else(invalid)
}
fn identifier_of(v: &V) -> Option<&str> {
    v.as_str()
        .or_else(|| v["id"].as_str())
        .filter(|s| identifier(s))
}
fn receipt(db: &Store, o: &V, status: &str, decision: &str) -> Result<V> {
    let key = text(o, "id", 128)?;
    if o["status"] != status || o["decision"] != decision {
        db.execute(
            "UPDATE deposits SET status=?,decision=?,updated=? WHERE id=?",
            params![status, decision, now(), key],
        )?;
        db.audit(
            "creem",
            &format!("creem.{status}"),
            key,
            json!({"project":o["project"],"amount":o["amount"],"decision":decision}),
        )?;
    }
    Ok(json!({"id":key,"status":status}))
}
// Never undo a binding or settlement that raced the HTTP failure. A
// checkout might exist after the POST, so its order stays reconcilable.
pub(super) fn interrupted(db: &Store, key: &str, submitted: bool) -> Result<()> {
    let o = orders::load(db, key)?;
    if o["status"] != "checkout"
        || !o["remote"].is_null()
        || o["requested"].is_null() == submitted
        || o["state"] == "blocked"
    {
        return Ok(());
    }
    if submitted {
        receipt(
            db,
            &o,
            "review",
            "尚未收到支付页编号。请管理员核对原订单，请勿重复支付。",
        )?;
    } else {
        receipt(
            db,
            &o,
            "declined",
            "商品校验未通过，未发起支付。请重新核对充值档位。",
        )?;
    }
    Ok(())
}

fn bind(db: &Store, o: &V, remote: &str) -> Result<()> {
    if !checkout_id(remote) || (!o["remote"].is_null() && o["remote"] != remote) {
        return Err(mismatch());
    }
    if o["remote"].is_null() {
        if db.exists("SELECT 1 FROM deposits WHERE remote=?", [remote])? {
            return Err(mismatch());
        }
        db.execute(
            "UPDATE deposits SET remote=?,updated=? WHERE id=? AND remote IS NULL",
            params![remote, now(), o["id"].as_str()],
        )?;
    }
    Ok(())
}

struct Alert<'a> {
    kind: &'a str,
    event: &'a str,
    remote: &'a str,
    amount: Option<i64>,
    currency: Option<&'a str>,
}
// Provider retries preserve event id, dashboard resends may not. Deduplicate
// the underlying refund/dispute too. Never debit a settled wallet automatically.
fn flag(db: &Store, o: &V, alert: Alert<'_>) -> Result<V> {
    let key = text(o, "id", 128)?;
    let case = id("case");
    let kind = alert.kind;
    let added=db.execute("INSERT INTO finance_creem_cases(id,deposit,kind,created,amount,currency,event,remote) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
 params![case,key,kind,now(),alert.amount,alert.currency,alert.event,alert.remote])?;
    if added == 0 {
        if !db.exists("SELECT 1 FROM finance_creem_cases WHERE kind=? AND remote=? AND deposit=? AND amount IS ? AND currency IS ?",params![kind,alert.remote,key,alert.amount,alert.currency])?{
     return Err(mismatch())
   }
        return Ok(json!({"id":key,"status":o["status"],"repeated":true}));
    }
    db.execute(
        "UPDATE finance_creem_orders SET state='blocked' WHERE deposit=?",
        [key],
    )?;
    db.audit(
        "creem",
        "creem.case.open",
        key,
        json!({"case":case,"kind":kind,"amount":alert.amount,"currency":alert.currency}),
    )?;
    let status = match o["status"].as_str() {
        Some("settled") => "settled",
        Some("test") => "test",
        _ => "review",
    };
    let desc = match kind {
        "refund" => "支付渠道已通知退款，请联系管理员核对",
        "dispute" => "支付渠道已通知争议，请联系管理员核对",
        _ => "支付信息与原订单不一致，未自动入账",
    };
    receipt(db, o, status, desc)
}

fn product(v: &V) -> Option<&str> {
    identifier_of(&v["product"]).or_else(|| identifier_of(&v["product_id"]))
}
fn money_matches(o: &V, r: &V) -> bool {
    let Some(price) = o["price"].as_i64() else {
        return false;
    };
    let tax = match &r["tax_amount"] {
        V::Null => 0,
        value => match value.as_i64() {
            Some(v) => v,
            None => return false,
        },
    };
    let Some(paid) = r["amount_paid"].as_i64() else {
        return false;
    };
    let same_base =
        r["amount"] == price && r["currency"] == o["currency"] && r["amount_due"] == paid;
    let no_discount =
        (r["discount_amount"].is_null() || r["discount_amount"] == 0) && r["discount"].is_null();
    let one_unit = product(r) == o["product"].as_str()
        && matches!(
            r["type"].as_str(),
            Some("onetime" | "one_time" | "one-time" | "payment")
        );
    same_base
        && no_discount
        && one_unit
        && (0..=price).contains(&tax)
        && (paid == price || paid == price + tax)
}
fn payment_amount(r: &V) -> Result<(i64, &str)> {
    let fx = !r["fx_currency"].is_null();
    let currency = text(r, if fx { "fx_currency" } else { "currency" }, 3)?;
    let amount = r[if fx { "fx_amount_paid" } else { "amount_paid" }]
        .as_i64()
        .filter(|v| (1..=9_000_000_000_000_000).contains(v))
        .ok_or_else(mismatch)?;
    if currency.len() != 3
        || !currency.bytes().all(|b| b.is_ascii_uppercase())
        || fx && r["fx_amount_due"] != amount
    {
        return Err(mismatch());
    }
    Ok((amount, currency))
}

pub(super) fn apply(db: &Store, mode: &str, key: &str, c: &V, created: bool) -> Result<V> {
    apply_reviewed(db, mode, key, c, created, None)
}
pub(super) fn apply_reviewed(
    db: &Store,
    mode: &str,
    key: &str,
    c: &V,
    created: bool,
    review: Option<&crate::backup::PaymentReview>,
) -> Result<V> {
    let o = orders::load(db, key)?;
    let remote = identifier_of(c).ok_or_else(mismatch)?;
    if o["mode"] != mode || (!c["mode"].is_null() || !created) && !matches_mode(mode, &c["mode"]) {
        return Err(environment());
    }
    if o["requested"].is_null()
        || !checkout_id(remote)
        || product(c) != o["product"].as_str()
        || (!c["request_id"].is_null() && c["request_id"] != key)
        || (!c["metadata"]["niceapi_order"].is_null() && c["metadata"]["niceapi_order"] != key)
        || (!c["units"].is_null() && c["units"] != 1)
        || !c["custom_price"].is_null()
        || !c["subscription"].is_null()
    {
        return Err(mismatch());
    }
    if !created
        && o["remote"].is_null()
        && (c["request_id"] != key || c["metadata"]["niceapi_order"] != key)
    {
        return Err(mismatch());
    }
    bind(db, &o, remote)?;
    promote_early_alerts(db, &o, remote)?;
    let o = orders::load(db, key)?;
    if o["state"] == "blocked"
        || matches!(
            o["status"].as_str(),
            Some("settled" | "test" | "declined" | "expired")
        )
    {
        return Ok(json!({"id":key,"status":o["status"]}));
    }
    let status = text(c, "status", 24)?;
    if status == "expired" {
        return receipt(db, &o, "expired", "支付已失效");
    }
    if status == "pending" || status == "processing" {
        if crate::backup::held_payment(db, &o)? {
            return Ok(json!({"id":key,"status":"review"}));
        }
        let mut out = if o["status"] == "review" && o["state"] == "requested" {
            receipt(db, &o, "checkout", "")?
        } else {
            json!({"id":key,"status":o["status"]})
        };
        if status == "pending"
            && out["status"] == "checkout"
            && let Some(url) = c["checkout_url"].as_str()
        {
            if !portal(url) {
                return Err(mismatch());
            }
            out["url"] = json!(url);
        }
        return Ok(out);
    }
    if status != "completed" || c["request_id"] != key {
        return Err(mismatch());
    }
    let order = &c["order"];
    let merchant = identifier_of(order).ok_or_else(mismatch)?;
    let txn = identifier_of(&order["transaction"]).ok_or_else(mismatch)?;
    if order["status"]!="paid"||(!order["mode"].is_null()&&!matches_mode(mode,&order["mode"]))||
    (!o["merchant_order"].is_null()&&o["merchant_order"]!=merchant)||(!o["txn"].is_null()&&o["txn"]!=txn)||
    db.exists("SELECT 1 FROM finance_creem_orders WHERE (merchant_order=?1 OR txn=?2) AND deposit!=?3",params![merchant,txn,key])?{
      return Err(mismatch())
 }
    if !money_matches(&o, order) {
        return flag(
            db,
            &o,
            Alert {
                kind: "mismatch",
                event: &format!("mismatch:{merchant}"),
                remote: merchant,
                amount: order["amount_paid"].as_i64(),
                currency: order["currency"].as_str().filter(|x| x.len() == 3),
            },
        );
    }
    let (paid, currency) = payment_amount(order)?;
    db.execute("UPDATE finance_creem_orders SET merchant_order=?,txn=?,paid=?,paid_currency=?,tax=?,state='paid' WHERE deposit=?",
 params![merchant,txn,paid,currency,order["tax_amount"].as_i64().unwrap_or(0),key])?;
    if mode == "test" {
        return receipt(db, &o, "test", "测试支付完成，余额不变");
    }
    let p = text(&o, "project", 128)?;
    let credit =
        o["credit"].as_i64().ok_or_else(mismatch)? + o["bonus"].as_i64().ok_or_else(mismatch)?;
    if o["amount"] != credit || credit <= 0 || credit > MAX {
        return Err(mismatch());
    }
    if !db.exists("SELECT 1 FROM wallets w JOIN project_rules r ON r.project=w.project JOIN projects p ON p.id=w.project WHERE w.project=? AND p.enabled=1 AND r.prepaid=1 AND (r.expires IS NULL OR r.expires>?) AND w.balance<=?",params![p,now(),MAX-credit])?{
    return receipt(db,&o,"review","已支付，请先核对项目状态或钱包余额上限，再查询原订单")
 }
    if !crate::backup::PaymentReview::can_credit(db, &o, review)? {
        return receipt(
            db,
            &o,
            "review",
            "收到支付成功通知，等待管理员复核旧站流水后入账。",
        );
    }
    commerce::post(db, "creem", p, "deposit", credit, key, "Creem 固定档充值")?;
    receipt(db, &o, "settled", "")
}

fn promote_early_alerts(db: &Store, o: &V, checkout: &str) -> Result<()> {
    let fingerprint = sha(checkout);
    let rows = db.all(
        "SELECT * FROM finance_creem_early WHERE checkout_hash=?",
        [&fingerprint],
    )?;
    for r in rows {
        flag(
            db,
            o,
            Alert {
                kind: text(&r, "kind", 30)?,
                event: text(&r, "event", 128)?,
                remote: text(&r, "remote", 128)?,
                amount: r["amount"].as_i64(),
                currency: r["currency"].as_str(),
            },
        )?;
    }
    db.execute(
        "DELETE FROM finance_creem_early WHERE checkout_hash=?",
        [fingerprint],
    )?;
    Ok(())
}

pub(super) fn event(db: &Store, mode: &str, e: &V) -> Result<()> {
    let kind = e["eventType"].as_str().ok_or_else(invalid)?;
    let object = &e["object"];
    if kind == "checkout.completed" {
        let Some(key) = object["request_id"]
            .as_str()
            .filter(|v| v.starts_with("nco_") && v.len() <= 128)
        else {
            return Ok(());
        };
        if !db.exists("SELECT 1 FROM finance_creem_orders WHERE deposit=?", [key])? {
            return Ok(());
        }
        if object["status"] != "completed" {
            return Err(mismatch());
        }
        apply(db, mode, key, object, false)?;
        return Ok(());
    }
    let (kind, amount, currency) = match kind {
        "refund.created" if object["status"] == "succeeded" => (
            "refund",
            object["refund_amount"].as_i64(),
            object["refund_currency"].as_str(),
        ),
        "dispute.created" => (
            "dispute",
            object["amount"].as_i64(),
            object["currency"].as_str(),
        ),
        _ => return Ok(()),
    };
    let event = identifier_of(e).ok_or_else(invalid)?;
    let remote = identifier_of(object).ok_or_else(invalid)?;
    if !matches_mode(mode, &object["mode"]) {
        return Err(environment());
    }
    let checkout = &object["checkout"];
    let checkout_id = identifier_of(checkout).filter(|s| checkout_id(s));
    let transaction = identifier_of(&object["transaction"]);
    let merchant =
        identifier_of(&object["order"]).or_else(|| identifier_of(&object["transaction"]["order"]));
    let request = checkout["request_id"]
        .as_str()
        .or_else(|| checkout["metadata"]["niceapi_order"].as_str());
    let currency = currency.filter(|x| x.len() == 3 && x.bytes().all(|b| b.is_ascii_uppercase()));
    let Some(row)=db.find("SELECT d.id FROM deposits d JOIN finance_creem_orders c ON d.id=c.deposit WHERE c.mode=? AND (d.remote=? OR c.merchant_order=? OR c.txn=? OR d.id=?)",params![mode,checkout_id,merchant,transaction,request])?else{
    // A dispute can precede the create response and omit request_id. Keep a
    // hashed checkout link only, never a payer identity or full event payload.
    if let Some(c)=checkout_id && request.is_none() &&
       db.exists("SELECT 1 FROM finance_creem_orders c JOIN deposits d ON d.id=c.deposit WHERE c.mode=? AND c.requested IS NOT NULL AND d.remote IS NULL AND d.status IN ('checkout','review') LIMIT 1",[mode])?{
     db.execute("INSERT INTO finance_creem_early(checkout_hash,event,kind,remote,amount,currency) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING",params![sha(c),event,kind,remote,amount,currency])?;
    }
    return Ok(())
 };
    let o = orders::load(db, text(&row, "id", 128)?)?;
    if (request.is_some() && request != o["id"].as_str())
        || (transaction.is_some() && !o["txn"].is_null() && transaction != o["txn"].as_str())
        || (merchant.is_some()
            && !o["merchant_order"].is_null()
            && merchant != o["merchant_order"].as_str())
    {
        return Err(mismatch());
    }
    if let Some(c) = checkout_id {
        bind(db, &o, c)?;
    }
    flag(
        db,
        &o,
        Alert {
            kind,
            event,
            remote,
            amount,
            currency,
        },
    )?;
    Ok(())
}
