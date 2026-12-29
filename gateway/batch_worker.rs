//! Admission, reservation and the sent index are a single transaction.
//! Settlement and output storage are a second transaction. Recovery never
//! retries a row for which the first transaction produced a request ID.
use crate::{
    access::{self, Identity},
    admission::{Plan, Prepared},
    batch_store::{self as store, n, string},
    batches, catalog,
    crypto::id,
    db::{Store, from_json, now},
    error::{Error, Result},
    ledger,
    money::usd,
    server::App,
};
use futures_util::{StreamExt, stream};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{net::IpAddr, sync::Arc, time::Duration};
fn read(db: &Store, key: &str) -> Result<V> {
    db.one("SELECT * FROM batches WHERE id=?", [key])
}
fn finish_early(db: &Store, b: &V) -> Result<bool> {
    if !b["ended"].is_null() || !b["running"].is_null() {
        return Ok(true);
    }
    if b["status"] == "cancelling" {
        store::finish(db, b, "cancelled")?;
        return Ok(true);
    }
    if n(b, "expires") <= now() {
        store::finish(db, b, "expired")?;
        return Ok(true);
    }
    Ok(false)
}
fn admit(db: &Store, app: &App, key: &str) -> Result<Option<(Arc<Plan>, V)>> {
    let b = read(db, key)?;
    if finish_early(db, &b)? {
        return Ok(None);
    }
    if db.scalar(
        "SELECT coalesce(sum(bytes),0) FROM batch_files WHERE id IN (?,?)",
        params![b["output"].as_str(), b["errors"].as_str()],
    )? >= 16 * 1024 * 1024
        || db.scalar("SELECT coalesce(sum(bytes),0) FROM batch_files", [])? >= 256 * 1024 * 1024
    {
        return Err(Error::new(413, "batch_storage_full", "批处理输出空间不足"));
    }
    let grant = from_json(
        &db.vault
            .open(string(&b, "grant")?, &format!("grant:{key}"))?,
    )?;
    let identity = Identity::Key(string(&grant, "digest")?.to_owned());
    let peer: IpAddr = string(&grant, "peer")?
        .parse()
        .map_err(|_| Error::internal())?;
    let owner = access::authorize(db, &identity, peer)?;
    store::allow(&owner)?;
    if b["owner"] != owner.id || b["project"] != owner.project {
        return Err(Error::new(401, "invalid_api_key", "批次身份已失效"));
    }
    let model = catalog::get(db, string(&b, "model")?)
        .map_err(|_| Error::new(404, "model_not_found", "未找到模型"))?;
    if model["priceId"] != b["price"] {
        return Err(Error::new(409, "price_changed", "价格已经变更"));
    }
    if model["version"] != b["version"] {
        return Err(Error::new(409, "configuration_changed", "模型设置已经变更"));
    }
    let seq = n(&b, "completed") + n(&b, "failed");
    let row = store::line(db, string(&b, "source")?, seq)?;
    if row["body"]["model"] != b["model"] || row["url"] != b["endpoint"] {
        return Err(Error::conflict());
    }
    let mut admission = batches::admission(&row, identity, peer, Some(n(&b, "price")))?;
    admission.headers.frozen_agreement = Some(grant["agreement"].clone());
    let Prepared::Forward(mut plan) =
        admission.prepare_at(db, &app.routes, n(&b, "created"), true)?
    else {
        return Err(Error::internal());
    };
    Arc::get_mut(&mut plan).ok_or_else(Error::internal)?.batch = Some(key.to_owned());
    if app.routes.preview(&plan.query(&Default::default()))?["selected"].is_null() {
        return Err(Error::new(503, "no_route", "等待可用线路"));
    }
    let ticket = &plan.ticket;
    if n(&b, "allocated").saturating_add(ticket.reserved) > n(&b, "reserve") {
        return Err(Error::new(
            402,
            "batch_limit_exceeded",
            "累计预留超过批次上限",
        ));
    }
    let mut sent = store::sent(&b)?;
    if sent.contains(&seq) {
        return Err(Error::new(409, "batch_changed", "该项已经发送"));
    }
    sent.push(seq);
    if db.execute("UPDATE batches SET running=?,allocated=allocated+?,started=coalesce(started,?),sent=?,wait=NULL WHERE id=? AND running IS NULL AND status='in_progress'",params![ticket.id,ticket.reserved,ticket.ts,json!(sent).to_string(),key])?!=1{return Err(Error::conflict())}
    Ok(Some((plan, row["custom_id"].clone())))
}
fn reject(db: &Store, key: &str, e: &Error) -> Result<()> {
    let b = read(db, key)?;
    if finish_early(db, &b)? {
        return Ok(());
    }
    let delay = match e.code {
        "rate_limit" | "project_rate_limit" => 5000,
        "project_concurrency" | "concurrency_limit" => 500,
        "no_route" | "price_calendar_failed" | "busy" => 2000,
        _ => 0,
    };
    if delay > 0 {
        db.execute(
            "UPDATE batches SET wait=?,due=? WHERE id=?",
            params![e.code, (now() + delay).min(n(&b, "expires")), key],
        )?;
        return Ok(());
    }
    let row = store::line(
        db,
        string(&b, "source")?,
        n(&b, "completed") + n(&b, "failed"),
    )?;
    store::settle(
        db,
        &b,
        &store::failure(
            &b,
            &row["custom_id"],
            e.code,
            e.status.as_u16(),
            None,
            &V::Null,
        ),
        false,
    )?;
    if matches!(
        e.code,
        "price_changed"
            | "configuration_changed"
            | "invalid_api_key"
            | "batch_disabled"
            | "batch_key_retired"
            | "project_expired"
            | "source_denied"
            | "batch_storage_full"
            | "model_not_found"
            | "batch_changed"
            | "batch_limit_exceeded"
    ) {
        let updated = read(db, key)?;
        if updated["ended"].is_null() {
            store::finish(db, &updated, "failed")?
        }
    }
    Ok(())
}
async fn work(app: &App, key: String) -> Result<()> {
    let a = app.clone();
    let id1 = key.clone();
    let (plan, custom) = match app.db.write(move |db| admit(db, &a, &id1)).await {
        Ok(Some(pair)) => pair,
        Ok(None) => return Ok(()),
        Err(e) if e.code == "internal" => return Err(e),
        Err(e) => return app.db.write(move |db| reject(db, &key, &e)).await,
    };
    let (out, result) = crate::relay::collect(app, &plan).await;
    app.db.write(move|db|{
        let b=read(db,&key)?;
        if b["running"]!=plan.ticket.id{return Err(Error::conflict())}
        let receipt=ledger::complete(db,&plan.ticket,&out)?;
        let ok=result.is_ok();
        let row=match result{
            Ok(body)=>json!({"id":id("batch_req"),"custom_id":custom,"response":{"status_code":200,"request_id":plan.ticket.id,"body":body},"error":null,"niceapi":{"batch_id":key,"admitted":true,"billing":receipt["status"],"charged_usd":usd(n(&receipt,"charged"))}}),
            Err(err)=>store::failure(&b,&custom,err.code,err.status.as_u16(),Some(&plan.ticket.id),&receipt)
        };
        store::settle(db,&b,&row,ok)
    }).await
}
async fn next(app: &App) -> Result<i64> {
    app.db.call(|db|{
        let t=now();
        let due=db.scalar("SELECT coalesce(min(due),?) FROM batches WHERE ended IS NULL AND running IS NULL",[t+3600000])?;
        let expiry=db.scalar("SELECT coalesce(min(expires),?) FROM batch_files f WHERE visible=1 AND NOT EXISTS (SELECT 1 FROM batches b WHERE b.source=f.id AND b.ended IS NULL)",[t+3600000])?;
        let purge=db.scalar("SELECT coalesce(min(purge),?) FROM batches WHERE purge IS NOT NULL",[t+3600000])?;
        Ok((due.min(expiry).min(purge)-t).clamp(0,3600000))
    }).await
}
async fn tick(app: &App) -> Result<()> {
    let ids=app.db.write(|db|{
        let t=now();
        store::purge(db,t)?;
        db.all("SELECT id FROM batches WHERE ended IS NULL AND running IS NULL AND due<=? ORDER BY due,created LIMIT 2",[t])
    }).await?;
    let results = stream::iter(ids)
        .map(|b| async move { work(app, string(&b, "id")?.to_owned()).await })
        .buffer_unordered(2)
        .collect::<Vec<_>>()
        .await;
    for v in results {
        v?
    }
    Ok(())
}
pub async fn run(app: App) {
    loop {
        if let Ok(ms) = next(&app).await {
            if ms > 0 {
                tokio::select! {
                    _=app.batches.notified()=>continue,
                    _=tokio::time::sleep(Duration::from_millis(ms as u64))=>{}
                }
            }
            if tick(&app).await.is_ok() {
                continue;
            }
        }
        // tick joins all admitted rows. If writing any result failed, preserve
        // the reservation for review and advance without re-sending that row.
        eprintln!("batch worker: checking interrupted rows");
        tokio::time::sleep(Duration::from_secs(3)).await;
        let _=app.db.write(|db|{
            db.execute("UPDATE requests SET status='review',ended=?1,elapsed=?1-started,error='settlement_error' WHERE status='pending' AND id IN (SELECT running FROM batches WHERE running IS NOT NULL)",[now()])?;
            store::recover(db)
        }).await;
    }
}
