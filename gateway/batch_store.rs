//! Encrypted, per-key text and JSONL storage. A line is only made downloadable
//! after its request's settlement and the batch's final transition.
use crate::{
    access::Access,
    crypto::id,
    db::{Store, from_json, now},
    error::{Error, Result, choice, text},
    money::usd,
    server::{App, Query},
};
use axum::{
    body::Body,
    response::{IntoResponse, Response},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::HashSet;
pub const DAY: i64 = 86400000;
pub const FILE_LIMIT: usize = 2 * 1024 * 1024;
pub fn n(v: &V, k: &str) -> i64 {
    v[k].as_i64().unwrap_or_default()
}
pub fn string<'a>(v: &'a V, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or_else(Error::internal)
}
pub fn allow(k: &Access) -> Result<()> {
    let rules = &k.rules["protection"];
    if rules["batches"] != true || rules["stateless"] == true {
        return Err(Error::new(
            403,
            "batch_disabled",
            "项目未开放批处理，请联系管理员确认数据保护设置",
        ));
    }
    if k.grace.is_some() {
        return Err(Error::new(
            403,
            "batch_key_retired",
            "批处理必须使用当前密钥",
        ));
    }
    Ok(())
}
pub fn storage(db: &Store, k: &Access) -> Result<()> {
    let (count,used,owned,size):(i64,i64,i64,i64)=db.query_row("SELECT count(*),coalesce(sum(bytes),0),coalesce(sum(owner=?1),0),coalesce(sum((owner=?1)*bytes),0) FROM batch_files",[&k.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
    if count >= 2048 || used >= 256 * 1024 * 1024 {
        return Err(Error::new(503, "batch_storage_full", "文件存储已满"));
    }
    if owned >= 60 || size >= 64 * 1024 * 1024 {
        return Err(Error::new(429, "batch_file_limit", "请清理不再使用的文件"));
    }
    Ok(())
}
pub fn new_file(db: &Store, k: &Access, role: &str, name: &str, ttl: i64) -> Result<String> {
    let fid = id("file");
    let t = now();
    let sealed = db.vault.seal(name, &format!("name:{fid}"))?;
    db.execute("INSERT INTO batch_files(id,owner,project,role,name,created,expires,visible) VALUES(?,?,?,?,?,?,?,?)",params![fid,k.id,k.project,role,sealed,t,t+ttl,role=="input"||crate::library::document(role)])?;
    Ok(fid)
}
pub fn append(db: &Store, fid: &str, seq: i64, row: &V) -> Result<()> {
    append_text(db, fid, seq, &format!("{row}\n"))
}
pub(crate) fn append_text(db: &Store, fid: &str, seq: i64, data: &str) -> Result<()> {
    let sealed = db.vault.seal(data, &format!("{fid}:{seq}"))?;
    db.execute(
        "INSERT INTO batch_chunks VALUES(?,?,?)",
        params![fid, seq, sealed],
    )?;
    db.execute(
        "UPDATE batch_files SET bytes=bytes+? WHERE id=?",
        params![data.len() as i64, fid],
    )?;
    Ok(())
}
pub(crate) fn chunk(db: &Store, fid: &str, seq: i64) -> Result<String> {
    let value: String = db.query_row(
        "SELECT content FROM batch_chunks WHERE file=? AND seq=?",
        params![fid, seq],
        |r| r.get(0),
    )?;
    db.vault.open(&value, &format!("{fid}:{seq}"))
}
pub fn line(db: &Store, fid: &str, seq: i64) -> Result<V> {
    from_json(&chunk(db, fid, seq)?)
}
pub fn file(db: &Store, k: &Access, fid: &str) -> Result<V> {
    db.find("SELECT * FROM batch_files WHERE id=? AND owner=? AND project=? AND visible=1 AND expires>?",params![fid,k.id,k.project,now()])?.ok_or_else(Error::missing)
}
pub fn batch(db: &Store, k: &Access, bid: &str) -> Result<V> {
    db.find(
        "SELECT * FROM batches WHERE id=? AND owner=? AND project=? AND (purge IS NULL OR purge>?)",
        params![bid, k.id, k.project, now()],
    )?
    .ok_or_else(Error::missing)
}
pub fn file_info(db: &Store, v: &V) -> Result<V> {
    let fid = string(v, "id")?;
    let name = db.vault.open(string(v, "name")?, &format!("name:{fid}"))?;
    let purpose = match string(v, "role")? {
        "input" => "batch",
        "user_data" => "user_data",
        "assistants" => "assistants",
        _ => "batch_output",
    };
    Ok(
        json!({"object":"file","id":fid,"bytes":v["bytes"],"created_at":n(v,"created")/1000,"expires_at":n(v,"expires")/1000,"filename":name,"purpose":purpose,"status":"processed"}),
    )
}
pub fn delete(db: &Store, k: &Access, fid: &str) -> Result<V> {
    if k.grace.is_some() {
        return Err(Error::forbidden());
    }
    let f = file(db, k, fid)?;
    if db.exists(
        "SELECT 1 FROM batches WHERE source=? AND ended IS NULL",
        [fid],
    )? {
        return Err(Error::new(
            409,
            "file_in_use",
            "批次正在使用该输入文件，请先取消并等待完成",
        ));
    }
    db.execute("DELETE FROM batch_files WHERE id=?", [fid])?;
    db.audit(
        &format!("key:{}", k.id),
        if crate::library::document(string(&f, "role")?) {
            "document.deleted"
        } else {
            "batch.file.deleted"
        },
        fid,
        json!({"role":f["role"]}),
    )?;
    Ok(json!({"id":fid,"object":"file","deleted":true}))
}
pub fn sent(b: &V) -> Result<Vec<i64>> {
    serde_json::from_str(string(b, "sent")?).map_err(|_| Error::internal())
}
pub fn info(db: &Store, b: &V) -> Result<V> {
    let id = string(b, "id")?;
    let available = |k: &str| -> Result<V> {
        if !b["ended"].is_null()
            && b[k].is_string()
            && db.exists(
                "SELECT 1 FROM batch_files WHERE id=? AND visible=1 AND expires>?",
                params![b[k].as_str(), now()],
            )?
        {
            return Ok(b[k].clone());
        }
        Ok(V::Null)
    };
    let admitted = sent(b)?.len() as i64;
    let meta = if let Some(value) = b["metadata"].as_str() {
        from_json(&db.vault.open(value, &format!("meta:{id}"))?)?
    } else {
        V::Null
    };
    let sec = |k: &str| b[k].as_i64().map(|t| t / 1000);
    let end = |status: &str| {
        if b["status"] == status {
            sec("ended")
        } else {
            None
        }
    };
    let remaining =
        b["restored"] == 0 && n(b, "total") > admitted && available("source")?.is_string();
    let mut out = json!({"id":id,"object":"batch","endpoint":b["endpoint"],"errors":null,"input_file_id":b["source"],"completion_window":"24h","status":b["status"],"output_file_id":available("output")?,"error_file_id":available("errors")?,"created_at":sec("created"),"in_progress_at":sec("started"),"expires_at":sec("expires"),"finalizing_at":end("completed"),"completed_at":end("completed"),"failed_at":end("failed"),"expired_at":end("expired"),"cancelling_at":sec("cancelling"),"cancelled_at":end("cancelled"),"request_counts":{"total":b["total"],"completed":b["completed"],"failed":b["failed"]},"metadata":meta});
    out["niceapi"] = json!({"model":b["model"],"price_version":b["price"],"reserve_usd":usd(n(b,"reserve")),"admitted_reserve_usd":usd(n(b,"allocated")),"waiting_for":b["wait"],"restored":b["restored"]==1,"processing":!b["running"].is_null(),"admitted":admitted,"unsubmitted":n(b,"total")-admitted,"remaining_file_available":remaining});
    Ok(out)
}
pub fn list(db: &Store, k: &Access, q: &Query, files: bool) -> Result<V> {
    let limit = q
        .get("limit")
        .map(|v| {
            v.parse::<i64>()
                .ok()
                .filter(|n| (1..=100).contains(n))
                .ok_or_else(|| Error::invalid("每页需为 1 至 100 条"))
        })
        .unwrap_or(Ok(20))?;
    let desc = choice(
        q.get("order").map(String::as_str).unwrap_or("desc"),
        &["desc", "asc"],
    )? == "desc";
    let (order, cmp) = if desc { ("DESC", "<") } else { ("ASC", ">") };
    let p = &k.rules["protection"];
    let docs = p["documents"] == true;
    let batch = p["batches"] == true;
    let scope = if files {
        match q.get("purpose").map(String::as_str) {
            Some("batch") if batch => "batch_files WHERE visible=1 AND expires>?3 AND role='input'",
            Some("batch_output") if batch => {
                "batch_files WHERE visible=1 AND expires>?3 AND role IN ('output','error')"
            }
            Some("user_data") if docs => {
                "batch_files WHERE visible=1 AND expires>?3 AND role='user_data'"
            }
            Some("assistants") if docs => {
                "batch_files WHERE visible=1 AND expires>?3 AND role='assistants'"
            }
            Some("batch" | "batch_output" | "user_data" | "assistants") => {
                return Err(Error::forbidden());
            }
            None if !docs => {
                "batch_files WHERE visible=1 AND expires>?3 AND role IN ('input','output','error')"
            }
            None if !batch => {
                "batch_files WHERE visible=1 AND expires>?3 AND role IN ('user_data','assistants')"
            }
            Some(_) => return Err(Error::invalid("文件用途无效")),
            None => "batch_files WHERE visible=1 AND expires>?3",
        }
    } else {
        "batches WHERE (purge IS NULL OR purge>?3)"
    };
    let scope = format!("{scope} AND owner=?1 AND project=?2");
    let t = now();
    let cursor = if let Some(after) = q.get("after") {
        db.one(
            &format!("SELECT rowid cursor,created FROM {scope} AND id=?4"),
            params![k.id, k.project, t, after],
        )?
    } else {
        V::Null
    };
    let rows=db.all(&format!("SELECT * FROM {scope} AND (?4 IS NULL OR (created,rowid){cmp}(?4,?5)) ORDER BY created {order},rowid {order} LIMIT ?6"),params![k.id,k.project,t,cursor["created"].as_i64(),cursor["cursor"].as_i64(),limit+1])?;
    let data = rows
        .iter()
        .take(limit as usize)
        .map(|v| if files { file_info(db, v) } else { info(db, v) })
        .collect::<Result<Vec<_>>>()?;
    Ok(
        json!({"object":"list","first_id":data.first().map(|v|&v["id"]),"last_id":data.last().map(|v|&v["id"]),"has_more":rows.len()>limit as usize,"data":data}),
    )
}
pub fn download(db: &Store, app: App, f: &V, skip: Option<Vec<i64>>) -> Result<Response> {
    let id = text(f, "id", 128)?.to_owned();
    let name = if skip.is_some() { "unsent" } else { &id };
    let filename = format!("attachment; filename=\"{name}.jsonl\"");
    let omit = skip.unwrap_or_default().into_iter().collect::<HashSet<_>>();
    let indexes = db
        .all(
            "SELECT seq FROM batch_chunks WHERE file=? ORDER BY seq",
            [&id],
        )?
        .into_iter()
        .map(|row| n(&row, "seq"))
        .filter(|i| !omit.contains(i))
        .collect::<Vec<_>>();
    let stream = futures_util::stream::iter(indexes).then(move |seq| {
        let fid = id.clone();
        let db = app.db.clone();
        async move {
            db.call(move |db| chunk(db, &fid, seq))
                .await
                .map_err(|_| std::io::Error::other("batch file unavailable"))
        }
    });
    Ok((
        [
            ("content-type", "application/jsonl; charset=utf-8"),
            ("content-disposition", filename.as_str()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}
use futures_util::StreamExt;
pub fn purge(db: &Store, t: i64) -> Result<()> {
    crate::library::purge(db, t)?;
    db.execute("DELETE FROM batch_files WHERE expires<=? AND visible=1 AND NOT EXISTS (SELECT 1 FROM batches b WHERE b.ended IS NULL AND b.source=batch_files.id)",[t])?;
    db.execute("DELETE FROM batches WHERE purge<=?", [t])?;
    Ok(())
}
pub fn finish(db: &Store, b: &V, status: &str) -> Result<()> {
    if !b["ended"].is_null() || !b["running"].is_null() {
        return Err(Error::conflict());
    }
    let id = string(b, "id")?;
    let t = now();
    for key in ["output", "errors"] {
        let fid = string(b, key)?;
        db.execute("DELETE FROM batch_files WHERE id=? AND bytes=0", [fid])?;
        db.execute(
            "UPDATE batch_files SET visible=1,created=?,expires=? WHERE id=?",
            params![t, t + n(b, "ttl"), fid],
        )?;
    }
    db.execute(
        "UPDATE batches SET status=?,ended=?,wait=NULL,grant=NULL,purge=? WHERE id=?",
        params![status, t, t + DAY, id],
    )?;
    db.audit(&format!("key:{}",string(b,"owner")?),&format!("batch.{status}"),id,json!({"count":b["total"],"completed":b["completed"],"failed":b["failed"],"admitted":sent(b)?.len()}))?;
    Ok(())
}
pub fn cancel(db: &Store, k: &Access, bid: &str) -> Result<V> {
    let b = batch(db, k, bid)?;
    if matches!(b["status"].as_str(), Some("cancelled" | "cancelling")) {
        return info(db, &b);
    }
    if !b["ended"].is_null() {
        return Err(Error::new(409, "batch_finished", "批次已结束"));
    }
    db.execute(
        "UPDATE batches SET status='cancelling',cancelling=?,wait=NULL WHERE id=?",
        params![now(), bid],
    )?;
    if b["running"].is_null() {
        finish(db, &b, "cancelled")?
    }
    info(db, &batch(db, k, bid)?)
}
pub fn settle(db: &Store, b: &V, row: &V, ok: bool) -> Result<()> {
    let seq = n(b, "completed") + n(b, "failed");
    append(
        db,
        string(b, if ok { "output" } else { "errors" })?,
        seq,
        row,
    )?;
    let bid = string(b, "id")?;
    db.execute("UPDATE batches SET running=NULL,completed=completed+?,failed=failed+?,wait=NULL,due=? WHERE id=?",params![ok,!ok,now()+40,bid])?;
    let live = db.one("SELECT * FROM batches WHERE id=?", [bid])?;
    if live["status"] == "cancelling" {
        finish(db, &live, "cancelled")?
    } else if n(&live, "completed") + n(&live, "failed") == n(&live, "total") {
        finish(db, &live, "completed")?
    } else if n(&live, "expires") <= now() {
        finish(db, &live, "expired")?
    }
    Ok(())
}
pub fn failure(b: &V, custom: &V, code: &str, status: u16, rid: Option<&str>, receipt: &V) -> V {
    let issue = json!({"code":code,"message":"该项未成功，请使用错误码及请求编号核对。"});
    let response = rid
        .map(|request| json!({"request_id":request,"status_code":status,"body":{"error":issue}}));
    json!({"id":id("batch_req"),"custom_id":custom,"response":response,"error":if rid.is_some(){V::Null}else{issue},"niceapi":{"batch_id":b["id"],"admitted":rid.is_some(),"billing":receipt["status"],"charged_usd":usd(n(receipt,"charged"))}})
}
pub fn recover(db: &Store) -> Result<()> {
    for b in db.all(
        "SELECT * FROM batches WHERE running IS NOT NULL AND ended IS NULL",
        [],
    )? {
        let row = line(
            db,
            string(&b, "source")?,
            n(&b, "completed") + n(&b, "failed"),
        )?;
        let receipt = db.one(
            "SELECT status,charged FROM requests WHERE id=?",
            [b["running"].as_str()],
        )?;
        settle(
            db,
            &b,
            &failure(
                &b,
                &row["custom_id"],
                "restart_unknown",
                503,
                b["running"].as_str(),
                &receipt,
            ),
            false,
        )?;
    }
    for b in db.all(
        "SELECT * FROM batches WHERE ended IS NULL AND (status='cancelling' OR restored=1)",
        [],
    )? {
        finish(db, &b, "cancelled")?;
    }
    purge(db, now())
}
