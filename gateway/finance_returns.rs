//! Future subscriptions paid from the wallet can only return to that wallet.
//! Keep purchase + debit intact. The compensating credit and schedule change
//! must commit in the same transaction, including on operator termination.
use super::*;
pub fn queued(db: &Store, p: &str, ts: i64) -> Result<V> {
    let mut out=db.one("SELECT count(*) AS count,CAST(coalesce(sum(b.amount),0) AS TEXT) AS totalNano FROM subscriptions s JOIN purchases b ON s.id=b.id WHERE s.project=?1 AND s.starts>?2 AND s.cancelled IS NULL",params![p,ts])?;
    out["tail"]=db.find("SELECT id FROM subscriptions WHERE project=? AND cancelled IS NULL AND starts>? ORDER BY ends DESC LIMIT 1",params![p,ts])?.map_or(V::Null,|r|r["id"].clone());
    Ok(out)
}
fn credit(db: &Store, actor: &str, p: &str, id: &str, amount: i64, ts: i64) -> Result<()> {
    // Even a malformed import must not let a subscription mint funds.
    if amount<=0 || !db.exists("SELECT 1 FROM movements WHERE ref=?1 AND kind='purchase' AND project=?2 AND amount=?3 AND NOT EXISTS(SELECT 1 FROM cycles WHERE subscription=?1) AND NOT EXISTS(SELECT 1 FROM finance_returns WHERE subscription=?1)",params![id,p,-amount])? {
    return Err(Error::conflict())
  }
    db.execute(
        "INSERT INTO finance_returns VALUES(?,?,?,?,?)",
        params![id, p, actor, amount, ts],
    )?;
    commerce::post(
        db,
        actor,
        p,
        "plan_return",
        amount,
        id,
        "未生效套餐退回原项目余额",
    )?;
    Ok(())
}
pub fn return_plan(db: &Store, s: &Session, d: &V) -> Result<V> {
    s.edit()?;
    let p = text(d, "project", 128)?;
    s.scope(p)?;
    commerce::optional_intent(d)?.ok_or_else(|| Error::invalid("请刷新续购记录后重试"))?;
    once(db, s, "return", d, || {
        let sid = text(d, "id", 128)?;
        let row=db.one("SELECT b.buyer,b.amount,t.starts,h.version FROM subscriptions t JOIN purchases b ON b.id=t.id JOIN schedules h ON h.project=t.project WHERE t.id=? AND t.project=? AND t.cancelled IS NULL",params![sid,p])?;
        if !s.is_admin() && row["buyer"] != s.id {
            return Err(Error::forbidden());
        }
        revision(&row, d)?;
        let ts = now();
        if row["amount"] != d["expected"]
            || row["starts"] != d["starts"]
            || queued(db, p, ts)?["tail"] != sid
        {
            return Err(Error::conflict());
        }
        let amount = row["amount"].as_i64().ok_or_else(Error::internal)?;
        credit(db, &s.name, p, sid, amount, ts)?;
        if db.execute("UPDATE subscriptions SET cancelled=?1 WHERE id=?2 AND project=?3 AND cancelled IS NULL AND starts>?1",params![ts,sid,p])?!=1 ||
       db.execute("UPDATE schedules SET version=version+1 WHERE project=? AND version=?",params![p,d["version"].as_i64()])?!=1 {return Err(Error::conflict())}
        db.audit(
            &s.name,
            "subscription.return",
            p,
            json!({"id":sid,"amount":amount,"actor":s.id}),
        )?;
        Ok(json!({"id":sid,"project":p,"amount":amount,"returned":ts}))
    })
}
pub fn stop_returns(db: &Store, actor: &str, p: &str, d: &V, ts: i64) -> Result<V> {
    let summary = queued(db, p, ts)?;
    if (summary["count"] != 0 || d.get("refunds").is_some()) && summary != d["refunds"] {
        return Err(Error::new(
            409,
            "renewals_changed",
            "未生效的付费套餐有变动，请刷新后核对退回金额",
        ));
    }
    if summary["count"] != 0 {
        let rows=db.all("SELECT b.id,b.amount FROM subscriptions s JOIN purchases b ON b.id=s.id WHERE s.project=? AND s.starts>? AND s.cancelled IS NULL",params![p,ts])?;
        for row in rows {
            credit(
                db,
                actor,
                p,
                row["id"].as_str().ok_or_else(Error::internal)?,
                row["amount"].as_i64().ok_or_else(Error::internal)?,
                ts,
            )?
        }
    }
    Ok(summary)
}
