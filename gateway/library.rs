//! Short-lived, opt-in text retrieval. File bodies, names, collection metadata
//! and attributes are sealed separately. No upstream requests or model calls.
use crate::{
    access::{self, Access, Identity},
    admission,
    batch_store::{self as store, DAY, n, string},
    crypto::id,
    db::{Store, from_json, now},
    error::{Error, Result, text},
    protect,
    server::{App, Query, json_body},
};
use axum::{
    Json,
    http::{HeaderMap, Method},
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{collections::HashSet, net::IpAddr};
#[path = "library_search.rs"]
mod search;

const FILE_MAX: usize = 128 * 1024;
const STORE_MAX: i64 = 512 * 1024;
const MEMBERS: usize = 12;
const COLLECTIONS: i64 = 8;

pub fn document(role: &str) -> bool {
    matches!(role, "user_data" | "assistants")
}
pub fn allow(k: &Access) -> Result<()> {
    let p = &k.rules["protection"];
    if k.grace.is_some() || p["stateless"] == true || p["documents"] != true {
        return Err(Error::new(
            403,
            "documents_disabled",
            "需管理员开启项目的文档检索，并使用当前访问密钥",
        ));
    }
    Ok(())
}
pub fn purge(db: &Store, time: i64) -> Result<()> {
    db.execute(
        "DELETE FROM config WHERE key GLOB 'library:*' AND value->>'expires'<=?",
        [time],
    )?;
    Ok(())
}
fn clean(k: &Access, mut body: V) -> Result<V> {
    protect::apply(&k.rules["protection"], "documents", &mut body)?;
    Ok(body)
}
pub fn upload(db: &Store, k: &Access, role: &str, name: &str, raw: &str, ttl: i64) -> Result<V> {
    if raw.len() > FILE_MAX
        || raw
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
        || !name.rsplit_once('.').is_some_and(|(_, s)| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "txt" | "md" | "csv" | "tsv"
            )
        })
    {
        return Err(Error::invalid(
            "请上传不超过 128 KiB 的 UTF-8 TXT、Markdown、CSV 或 TSV 文本",
        ));
    }
    let body = clean(k, json!({"filename":name,"text":raw}))?;
    let data = string(&body, "text")?;
    if data.len() > FILE_MAX {
        return Err(Error::invalid("脱敏后的文档超过 128 KiB"));
    }
    store::storage(db, k)?;
    let fid = store::new_file(db, k, role, name, ttl)?;
    store::append_text(db, &fid, 0, data)?;
    db.audit(
        &format!("key:{}", k.id),
        "document.upload",
        &fid,
        json!({"bytes":data.len(),"purpose":role,"redacted":raw!=data}),
    )?;
    let mut out = store::file_info(db, &store::file(db, k, &fid)?)?;
    out["redacted"] = json!(raw != data);
    Ok(out)
}
fn read(db: &Store, k: &Access, f: &V) -> Result<String> {
    let raw = store::chunk(db, string(f, "id")?, 0)?;
    let val = clean(k, json!({"text":raw}))?;
    Ok(string(&val, "text")?.to_owned())
}
pub fn get_file(db: &Store, k: &Access, f: &V, action: &str) -> Result<Response> {
    let info = store::file_info(db, f)?;
    clean(k, json!({"filename":info["filename"]}))?;
    match action {
        "" => Ok(Json(info).into_response()),
        "content" => Ok((
            [
                ("content-type", "text/plain; charset=utf-8"),
                (
                    "content-disposition",
                    "attachment; filename=\"document.txt\"",
                ),
                ("cache-control", "private, no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            read(db, k, f)?,
        )
            .into_response()),
        _ => Err(Error::missing()),
    }
}
fn exact(d: &V, fields: &[&str]) -> Result<()> {
    if !d
        .as_object()
        .is_some_and(|obj| obj.keys().all(|s| fields.contains(&s.as_str())))
    {
        return Err(Error::invalid("存在文档检索暂不支持的参数"));
    }
    Ok(())
}
fn attributes(k: &Access, v: &V, metadata: bool) -> Result<V> {
    if v.is_null() {
        return Ok(json!({}));
    }
    if !v.as_object().is_some_and(|o| {
        o.len() <= 16
            && o.iter().all(|(name, value)| {
                !name.trim().is_empty()
                    && name.chars().count() <= 64
                    && !name.chars().any(char::is_control)
                    && (value.as_str().is_some_and(|s| {
                        s.chars().count() <= 512 && !s.chars().any(char::is_control)
                    }) || !metadata && (value.is_boolean() || value.is_number()))
            })
    }) || v.to_string().len() > 2048
    {
        return Err(Error::invalid(
            "请使用最多 16 个简短属性。资料库元数据仅支持字符串",
        ));
    }
    clean(k, json!({"metadata":v}))?;
    Ok(v.clone())
}
fn key(k: &Access, vs: &str) -> String {
    format!("library:collection:{}:{}:{vs}", k.project, k.id)
}
fn load(db: &Store, k: &Access, vs: &str) -> Result<V> {
    if !vs.starts_with("vs_")
        || vs.len() > 48
        || !vs
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
    {
        return Err(Error::missing());
    }
    let pk = key(k, vs);
    let row = db.setting(&pk)?;
    if n(&row, "expires") <= now() {
        return Err(Error::missing());
    }
    let mut folder = from_json(&db.vault.open(string(&row, "sealed")?, &pk)?)?;
    let mut live = vec![];
    for link in folder["files"].as_array().ok_or_else(Error::internal)? {
        if db.exists("SELECT 1 FROM batch_files WHERE id=? AND owner=? AND project=? AND visible AND role IN ('user_data','assistants') AND expires>?",params![string(link,"id")?,k.id,k.project,now()])?{live.push(link.clone())}
    }
    folder["files"] = V::Array(live);
    Ok(folder)
}
fn save(db: &Store, k: &Access, f: &V, action: &str) -> Result<()> {
    let vs = string(f, "id")?;
    let pk = key(k, vs);
    let sealed = db.vault.seal(&f.to_string(), &pk)?;
    db.set(&pk, &json!({"expires":f["expires"],"sealed":sealed}))?;
    audit(db, k, vs, action)
}
fn audit(db: &Store, k: &Access, vs: &str, action: &str) -> Result<()> {
    db.audit(
        &format!("key:{}", k.id),
        &format!("library.{action}"),
        vs,
        json!({}),
    )
}
fn links(f: &V) -> Result<&Vec<V>> {
    f["files"].as_array().ok_or_else(Error::internal)
}
fn size(f: &V) -> Result<i64> {
    Ok(links(f)?.iter().map(|x| n(x, "usage_bytes")).sum())
}
fn describe(f: &V) -> Result<V> {
    let count = links(f)?.len();
    Ok(
        json!({"object":"vector_store","id":f["id"],"name":f["name"],"metadata":f["metadata"],"status":"completed",
    "created_at":n(f,"created")/1000,"expires_at":n(f,"expires")/1000,"usage_bytes":size(f)?,
    "file_counts":{"completed":count,"total":count,"cancelled":0,"in_progress":0,"failed":0},
    "retrieval":"local_sparse","max_bytes":STORE_MAX}),
    )
}
fn attach(db: &Store, k: &Access, f: &mut V, d: &V) -> Result<V> {
    exact(d, &["file_id", "attributes", "chunking_strategy"])?;
    if !d["chunking_strategy"].is_null() && d["chunking_strategy"] != json!({"type":"auto"}) {
        return Err(Error::invalid("本站仅支持自动文本分段"));
    }
    let fid = text(d, "file_id", 96)?;
    let attr = attributes(k, &d["attributes"], false)?;
    let file = store::file(db, k, fid)?;
    if !document(string(&file, "role")?) {
        return Err(Error::invalid("批处理输入和结果不能用于文档检索"));
    }
    if let Some(link) = links(f)?.iter().find(|r| r["id"] == fid) {
        if link["attributes"] != attr {
            return Err(Error::conflict());
        }
        return Ok(link.clone());
    }
    if links(f)?.len() >= MEMBERS || size(f)? + n(&file, "bytes") > STORE_MAX {
        return Err(Error::invalid(
            "每个资料库最多 12 个文档，合计不超过 512 KiB",
        ));
    }
    let info = store::file_info(db, &file)?;
    clean(k, json!({"filename":info["filename"]}))?;
    let link = json!({"id":fid,"object":"vector_store.file","vector_store_id":f["id"],"filename":info["filename"],
    "created_at":now()/1000,"expires_at":info["expires_at"],"usage_bytes":file["bytes"],"attributes":attr,
    "status":"completed","last_error":null,"chunking_strategy":{"type":"auto"}});
    f["files"]
        .as_array_mut()
        .ok_or_else(Error::internal)?
        .push(link.clone());
    Ok(link)
}
fn name(k: &Access, d: &V) -> Result<String> {
    let title = text(d, "name", 80)?;
    clean(k, json!({"name":title}))?;
    Ok(title.to_owned())
}
fn create(db: &Store, k: &Access, d: &V) -> Result<V> {
    exact(d, &["file_ids", "name", "metadata", "chunking_strategy"])?;
    let title = if d["name"].is_null() {
        "新资料库".to_owned()
    } else {
        name(k, d)?
    };
    if !d["chunking_strategy"].is_null() && d["chunking_strategy"] != json!({"type":"auto"}) {
        return Err(Error::invalid("本站仅支持自动分段"));
    }
    let t = now();
    purge(db, t)?;
    if db.scalar(
        "SELECT count(*) FROM config WHERE key GLOB ?",
        [key(k, "*")],
    )? >= COLLECTIONS
        || db.scalar(
            "SELECT count(*) FROM config WHERE key GLOB 'library:collection:*'",
            [],
        )? >= 1024
    {
        return Err(Error::new(
            429,
            "library_limit",
            "资料库数量已达上限，请先清理旧资料库",
        ));
    }
    let mut f = json!({"id":id("vs"),"name":title,"created":t,"expires":t+DAY,"metadata":attributes(k,&d["metadata"],true)?,"files":[]});
    if !d["file_ids"].is_null() {
        let a = d["file_ids"]
            .as_array()
            .filter(|x| x.len() <= MEMBERS)
            .ok_or_else(|| Error::invalid("请指定不超过 12 个文档的 ID 数组"))?;
        let mut unique = HashSet::new();
        for fid in a {
            if !unique.insert(fid) {
                return Err(Error::invalid("请勿重复添加同一份文档"));
            }
            attach(db, k, &mut f, &json!({"file_id":fid}))?;
        }
    }
    save(db, k, &f, "create")?;
    describe(&f)
}
fn page(mut items: Vec<V>, q: &Query) -> Result<V> {
    let limit = q
        .get("limit")
        .map(|s| s.parse::<usize>().unwrap_or(0))
        .unwrap_or(20);
    if !(1..=100).contains(&limit)
        || q.keys()
            .any(|k| !matches!(k.as_str(), "after" | "before" | "order" | "limit"))
    {
        return Err(Error::invalid("请指定 1 至 100 的分页数量及有效的查询参数"));
    }
    match q.get("order").map(String::as_str).unwrap_or("desc") {
        "asc" => {}
        "desc" => items.reverse(),
        _ => return Err(Error::invalid("排序请使用 asc 或 desc")),
    }
    for field in ["after", "before"] {
        if let Some(id) = q.get(field) {
            let cursor = items
                .iter()
                .position(|r| r["id"] == *id)
                .ok_or_else(Error::missing)?;
            if field == "after" {
                items.drain(..=cursor);
            } else {
                items.truncate(cursor);
            }
        }
    }
    let more = items.len() > limit;
    items.truncate(limit);
    Ok(
        json!({"object":"list","first_id":items.first().map(|x|&x["id"]),"last_id":items.last().map(|x|&x["id"]),"data":items,"has_more":more}),
    )
}
fn list(db: &Store, k: &Access, q: &Query) -> Result<V> {
    let mut entries = vec![];
    for r in db.all(
        "SELECT key FROM config WHERE key GLOB ? AND value->>'expires'>? ORDER BY rowid",
        params![key(k, "*"), now()],
    )? {
        let vs = string(&r, "key")?
            .rsplit(':')
            .next()
            .ok_or_else(Error::internal)?;
        let f = load(db, k, vs)?;
        entries.push((n(&f, "created"), vs.to_owned(), describe(&f)?))
    }
    entries.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    page(entries.into_iter().map(|x| x.2).collect(), q)
}
enum Work {
    Reply(V),
    Rank(search::Job),
}
fn route(db: &Store, k: &Access, method: Method, parts: &[&str], q: &Query, d: V) -> Result<Work> {
    if method != Method::DELETE {
        allow(k)?
    } else if k.grace.is_some() {
        return Err(Error::forbidden());
    }
    if parts.is_empty() {
        return Ok(Work::Reply(match method {
            Method::GET => list(db, k, q)?,
            Method::POST => create(db, k, &d)?,
            _ => return Err(Error::missing()),
        }));
    }
    let vs = parts[0];
    let mut f = load(db, k, vs)?;
    let v = match (method, &parts[1..]) {
        (Method::GET, []) => describe(&f)?,
        (Method::POST, []) => {
            exact(&d, &["name", "metadata"])?;
            if d.get("name").is_some() {
                f["name"] = json!(name(k, &d)?);
            }
            if d.get("metadata").is_some() {
                f["metadata"] = attributes(k, &d["metadata"], true)?;
            }
            save(db, k, &f, "update")?;
            describe(&f)?
        }
        (Method::DELETE, []) => {
            db.execute("DELETE FROM config WHERE key=?", [key(k, vs)])?;
            audit(db, k, vs, "delete")?;
            json!({"object":"vector_store.deleted","id":vs,"deleted":true})
        }
        (Method::GET, ["files"]) => page(links(&f)?.clone(), q)?,
        (Method::POST, ["files"]) => {
            let link = attach(db, k, &mut f, &d)?;
            save(db, k, &f, "attach")?;
            link
        }
        (Method::GET, ["files", fid]) => links(&f)?
            .iter()
            .find(|r| r["id"] == *fid)
            .cloned()
            .ok_or_else(Error::missing)?,
        (Method::DELETE, ["files", fid]) => {
            let rows = f["files"].as_array_mut().ok_or_else(Error::internal)?;
            let pos = rows
                .iter()
                .position(|r| r["id"] == *fid)
                .ok_or_else(Error::missing)?;
            rows.remove(pos);
            save(db, k, &f, "detach")?;
            json!({"id":fid,"object":"vector_store.file.deleted","deleted":true})
        }
        (Method::POST, ["search"]) => return Ok(Work::Rank(search::prepare(db, k, &f, &d)?)),
        _ => return Err(Error::missing()),
    };
    Ok(Work::Reply(v))
}
pub async fn handle(
    app: &App,
    peer: IpAddr,
    h: &HeaderMap,
    path: &str,
    q: Query,
    body: Bytes,
    method: Method,
) -> Result<Response> {
    let who = admission::identity(h, path, &body)?;
    let Identity::Key(_) = who else {
        return Err(Error::forbidden());
    };
    let path = path.to_owned();
    let d = if method == Method::POST {
        json_body(&body)?
    } else {
        V::Null
    };
    let is_search = path.ends_with("/search") && method == Method::POST;
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _slot = if is_search {
        Some(SLOTS.try_acquire().map_err(|_| Error::busy())?)
    } else {
        None
    };
    let work = app
        .db
        .write(move |db| {
            let k = access::authorize(db, &who, peer)?;
            let parts: Vec<_> = path.split('/').skip(3).collect();
            route(db, &k, method, &parts, &q, d)
        })
        .await?;
    let result = match work {
        Work::Reply(v) => v,
        Work::Rank(j) => tokio::task::spawn_blocking(move || {
            let _permit = _slot;
            j.execute()
        })
        .await
        .map_err(|_| Error::internal())?,
    };
    Ok(Json(result).into_response())
}
