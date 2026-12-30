//! OpenAI-compatible files and batch creation. Input is validated and
//! redacted before storage. Preview and submission use the relay estimator.
use crate::{
    access::{self, Access, Identity},
    admission::{self, Admission, Headers, Prepared},
    batch_store::{self as store, DAY, FILE_LIMIT, n, string},
    catalog,
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result, number, text},
    money::{amount, usd},
    network::header,
    protect,
    request::{self, Input},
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
const ENDPOINTS: [&str; 7] = [
    "/v1/chat/completions",
    "/v1/embeddings",
    "/v1/moderations",
    "/v1/responses",
    "/v1/completions",
    "/v1/messages",
    "/v1/rerank",
];
pub fn matches(path: &str) -> bool {
    ["/v1/files", "/v1/batches"]
        .into_iter()
        .any(|p| path == p || path.strip_prefix(p).is_some_and(|v| v.starts_with('/')))
}
fn expires(v: &V) -> Result<i64> {
    if v.is_null() {
        return Ok(DAY);
    }
    if v["anchor"] != "created_at" || !v["seconds"].is_i64() {
        return Err(Error::invalid("请以 created_at 为基准指定文件保留秒数"));
    }
    Ok(number(v, "seconds", 86400, 3600, 86400)? * 1000)
}
struct Upload {
    purpose: String,
    name: String,
    source: String,
    ttl: i64,
}
fn invalid() -> Error {
    Error::invalid("请上传 batch 用途的 JSONL 或 user_data、assistants 用途的 UTF-8 文本")
}
async fn unpack(bytes: Bytes, mime: &str) -> Result<Upload> {
    let boundary = multer::parse_boundary(mime).map_err(|_| invalid())?;
    let mut form = multer::Multipart::new(
        futures_util::stream::once(async { Ok::<Bytes, std::io::Error>(bytes) }),
        boundary,
    );
    let mut seen = HashSet::new();
    let mut name = String::new();
    let mut purpose = String::new();
    let mut source = String::new();
    let mut ttl = V::Null;
    while let Some(field) = form.next_field().await.map_err(|_| invalid())? {
        let k = field.name().ok_or_else(invalid)?.to_owned();
        if !seen.insert(k.clone()) {
            return Err(invalid());
        }
        if k == "file" {
            name = field
                .file_name()
                .and_then(|v| v.rsplit(['\\', '/']).next())
                .filter(|v| {
                    !v.is_empty() && v.chars().count() <= 180 && !v.chars().any(char::is_control)
                })
                .ok_or_else(invalid)?
                .to_owned();
            let data = field.bytes().await.map_err(|_| invalid())?;
            if data.is_empty() || data.len() > FILE_LIMIT {
                return Err(Error::new(400, "file_size", "文件须非空且不超过 2 MiB"));
            }
            source = std::str::from_utf8(&data)
                .map_err(|_| invalid())?
                .trim_start_matches('\u{feff}')
                .to_owned();
        } else {
            let v = field.text().await.map_err(|_| invalid())?;
            match k.as_str() {
                "purpose" if v == "batch" || crate::library::document(&v) => purpose = v,
                "expires_after[anchor]" => ttl["anchor"] = json!(v),
                "expires_after[seconds]" => {
                    ttl["seconds"] = json!(v.parse::<i64>().map_err(|_| invalid())?)
                }
                _ => return Err(invalid()),
            }
        }
    }
    if purpose == "batch" {
        source.truncate(source.trim_end().len())
    }
    if purpose.is_empty()
        || source.trim().is_empty()
        || (purpose == "batch"
            && (!name.to_ascii_lowercase().ends_with(".jsonl") || source.lines().count() > 100))
    {
        return Err(Error::invalid(
            "需要明确文件用途和内容，批处理仅接受 1 至 100 条 JSONL 记录",
        ));
    }
    Ok(Upload {
        purpose,
        name,
        source,
        ttl: expires(&ttl)?,
    })
}
fn indexed(index: usize, e: Error) -> Error {
    Error::new(
        e.status.as_u16(),
        e.code,
        format!("第 {} 行 · {}", index + 1, e.message),
    )
}
fn validate(row: &mut V, policy: &V, seen: &mut HashSet<String>) -> Result<i64> {
    if !row.as_object().is_some_and(|o| {
        o.keys()
            .all(|k| matches!(k.as_str(), "method" | "url" | "custom_id" | "body"))
    }) {
        return Err(Error::invalid("每行只支持 custom_id、method、url 与 body"));
    }
    let custom = text(row, "custom_id", 128)?;
    if custom != row["custom_id"] || !seen.insert(custom.to_owned()) {
        return Err(Error::invalid("custom_id 不能重复或包含首尾空白"));
    }
    if row["method"] != "POST" || !ENDPOINTS.contains(&row["url"].as_str().unwrap_or("")) {
        return Err(Error::invalid("批次仅支持已开放的 POST 推理接口"));
    }
    protect::apply(policy, "batch", &mut json!({"custom_id":custom}))?;
    let body = &mut row["body"];
    let name = catalog::model_name(text(body, "model", 160)?)?;
    if body["model"] != name || !body["stream"].is_null() && body["stream"] != false {
        return Err(Error::invalid("模型名含有首尾空白，或请求使用了流式输出"));
    }
    if ["store", "background"]
        .iter()
        .any(|k| !body[*k].is_null() && body[*k] != false)
        || !body["previous_response_id"].is_null()
        || !body["conversation"].is_null()
    {
        return Err(Error::invalid("批处理需要独立输入，不支持保存或续接"));
    }
    let changes = protect::apply(policy, "batch", body)?;
    Ok(changes
        .as_object()
        .into_iter()
        .flat_map(|m| m.values())
        .filter_map(V::as_i64)
        .sum())
}
fn upload(db: &Store, k: &Access, u: Upload) -> Result<V> {
    store::storage(db, k)?;
    let p = &k.rules["protection"];
    protect::apply(p, "batch", &mut json!({"filename":u.name}))?;
    let fid = store::new_file(db, k, "input", &u.name, u.ttl)?;
    let mut seen = HashSet::new();
    let mut endpoint = V::Null;
    let mut model = V::Null;
    let mut redactions = 0;
    for (i, value) in u.source.lines().enumerate() {
        if value.len() > 256 * 1024 {
            return Err(indexed(i, Error::invalid("单行不得超过 256 KiB")));
        }
        let mut row = json_body(value.as_bytes()).map_err(|_| {
            indexed(
                i,
                Error::new(400, "invalid_jsonl", "JSON 格式错误或层级过深"),
            )
        })?;
        redactions += validate(&mut row, p, &mut seen).map_err(|e| indexed(i, e))?;
        if i > 0 && (model != row["body"]["model"] || endpoint != row["url"]) {
            return Err(indexed(
                i,
                Error::invalid("每个文件仅支持一个模型与一个接口"),
            ));
        }
        model = row["body"]["model"].clone();
        endpoint = row["url"].clone();
        store::append(db, &fid, i as i64, &row)?;
    }
    let f = store::file(db, k, &fid)?;
    if n(&f, "bytes") > FILE_LIMIT as i64 {
        return Err(Error::invalid("规范化后的文件超过 2 MiB"));
    }
    db.audit(
        &format!("key:{}", k.id),
        "batch.file",
        &fid,
        json!({"count":seen.len(),"redactions":redactions,"bytes":f["bytes"]}),
    )?;
    let mut info = store::file_info(db, &f)?;
    info["niceapi"] =
        json!({"count":seen.len(),"model":model,"endpoint":endpoint,"redactions":redactions});
    Ok(info)
}
pub fn admission(
    row: &V,
    who: Identity,
    remote: IpAddr,
    version: Option<i64>,
) -> Result<Admission> {
    let path = string(row, "url")?;
    if !ENDPOINTS.contains(&path) {
        return Err(invalid());
    }
    let endpoint = request::route(path).ok_or_else(invalid)?.0.to_owned();
    let body = row["body"].clone();
    let alias = text(&body, "model", 160)?.to_owned();
    let request = Input {
        endpoint,
        alias,
        body,
        files: vec![],
        stream: false,
        counting: false,
        input: 0,
        output: 0,
        chain: Default::default(),
        vector: 0,
    };
    let headers = Headers {
        agreement: None,
        frozen_agreement: None,
        version,
        window: None,
        idem: None,
        max: None,
        preference: None,
        seed: None,
    };
    Ok(Admission {
        who,
        remote,
        headers,
        request,
        estimate: version.is_none(),
    })
}
struct Submission {
    digest: String,
    peer: IpAddr,
    data: V,
    idem: Option<String>,
    preview: bool,
}
fn quote(app: &App, db: &Store, s: &Submission, file: &V, endpoint: &str, t: i64) -> Result<V> {
    let fid = string(file, "id")?;
    let total = db.scalar("SELECT count(*) FROM batch_chunks WHERE file=?", [fid])?;
    if !(1..=100).contains(&total) {
        return Err(invalid());
    }
    let (mut reserve, mut ready, mut ok) = (0_i64, 0, true);
    let mut item = V::Null;
    for i in 0..total {
        let row = store::line(db, fid, i)?;
        if row["url"] != endpoint {
            return Err(Error::invalid("endpoint 与文件内容不符"));
        }
        let req = admission(&row, Identity::Key(s.digest.clone()), s.peer, None)?;
        let Prepared::Quote(v) = req
            .prepare_at(db, &app.routes, t, true)
            .map_err(|e| indexed(i as usize, e))?
        else {
            return Err(Error::internal());
        };
        item = v;
        reserve = reserve
            .checked_add(amount(&item["reserve"])?)
            .filter(|n| *n <= 1_000_000_000_000_000)
            .ok_or_else(|| Error::invalid("整批预留超过 100 万美元"))?;
        if item["route_available"] == true {
            ready += 1
        }
        ok &= item["budget_ok"] == true;
    }
    let available = &item["available"];
    let within = available.is_null() || reserve <= amount(available)?;
    Ok(
        json!({"object":"batch.preview","input_file_id":fid,"endpoint":endpoint,"model":item["model"],"price_version":item["price_version"],"agreement":item["agreement"],"agreement_version":item["agreement_version"],"price_window":item["price_window"],"batch_bps":item["batch_bps"],"total":total,"route_ready":ready,"reserve_usd":usd(reserve),"available_usd":available,"constraint":item["constraint"],"budget_ok":ok&&within,"expires_at":n(file,"expires")/1000}),
    )
}
fn submit(db: &Store, app: &App, k: &Access, s: Submission) -> Result<V> {
    let d = &s.data;
    if !d.as_object().is_some_and(|o| {
        o.keys().all(|k| {
            matches!(
                k.as_str(),
                "input_file_id"
                    | "endpoint"
                    | "completion_window"
                    | "metadata"
                    | "output_expires_after"
                    | "price_version"
                    | "agreement_version"
                    | "price_window"
                    | "max_total_usd"
            )
        })
    }) {
        return Err(Error::invalid("批次包含不支持的字段"));
    }
    let endpoint = text(d, "endpoint", 120)?;
    if !ENDPOINTS.contains(&endpoint) {
        return Err(Error::invalid("批处理不支持该接口"));
    }
    if d["completion_window"] != "24h" && !(s.preview && d["completion_window"].is_null()) {
        return Err(Error::invalid("completion_window 应为 24h"));
    }
    let ttl = expires(&d["output_expires_after"])?;
    let meta = &d["metadata"];
    if !meta.is_null() {
        if !meta.as_object().is_some_and(|m| {
            m.len() <= 16
                && m.iter().all(|(k, v)| {
                    !k.is_empty()
                        && k.chars().count() <= 64
                        && v.as_str().is_some_and(|t| t.chars().count() <= 512)
                })
        }) {
            return Err(Error::invalid(
                "metadata 最多 16 项，键 64 字符，值 512 字符",
            ));
        }
        protect::apply(
            &k.rules["protection"],
            "batch",
            &mut json!({"metadata":meta}),
        )?;
    }
    let fid = text(d, "input_file_id", 128)?;
    let mut fields = json!([
        fid,
        endpoint,
        ttl,
        meta,
        d["price_version"],
        d["max_total_usd"]
    ]);
    if !d["price_window"].is_null() {
        fields
            .as_array_mut()
            .ok_or_else(Error::internal)?
            .push(d["price_window"].clone())
    }
    if !d["agreement_version"].is_null() {
        fields
            .as_array_mut()
            .ok_or_else(Error::internal)?
            .push(json!({"agreement_version":d["agreement_version"]}));
    }
    let fingerprint = sha(&fields.to_string());
    if let Some(digest) = &s.idem
        && !s.preview
        && let Some(old) = db.find(
            "SELECT * FROM batches WHERE owner=? AND idem=?",
            params![k.id, digest],
        )?
    {
        if old["fingerprint"] != fingerprint
            || old["project"] != k.project
            || old["purge"].as_i64().is_some_and(|v| v <= now())
        {
            return Err(Error::new(
                409,
                "duplicate_request",
                "此幂等标识已用于其他提交或已过期",
            ));
        }
        return store::info(db, &old);
    }
    let file = store::file(db, k, fid)?;
    if file["role"] != "input" {
        return Err(Error::invalid("请使用输入文件创建批次"));
    }
    if db.exists("SELECT 1 FROM batches WHERE source=?", [fid])? {
        return Err(Error::new(409, "file_consumed", "该文件已经创建过批次"));
    }
    let t = now();
    let q = quote(app, db, &s, &file, endpoint, t)?;
    if s.preview {
        return Ok(q);
    }
    if (!d["price_version"].is_null() && d["price_version"] != q["price_version"])
        || (!d["agreement_version"].is_null() && d["agreement_version"] != q["agreement_version"])
        || (!d["price_window"].is_null() && d["price_window"] != q["price_window"])
    {
        return Err(Error::new(409, "price_changed", "价格已变更，请重新预览"));
    }
    let reserve = amount(&q["reserve_usd"])?;
    if !d["max_total_usd"].is_null() && reserve > amount(&d["max_total_usd"])? {
        return Err(Error::new(
            402,
            "batch_limit_exceeded",
            "整批预留超过提交上限",
        ));
    }
    store::storage(db, k)?;
    if db.scalar("SELECT count(*) FROM batches WHERE ended IS NULL", [])? >= 32
        || db.scalar(
            "SELECT count(*) FROM batches WHERE owner=? AND ended IS NULL",
            [&k.id],
        )? >= 4
        || db.scalar("SELECT count(*) FROM batches WHERE owner=?", [&k.id])? >= 120
    {
        return Err(Error::new(
            429,
            "batch_queue_full",
            "批次队列已满，请稍后再试",
        ));
    }
    let bid = id("batch");
    let output = store::new_file(db, k, "output", &format!("results-{bid}.jsonl"), DAY + ttl)?;
    let errors = store::new_file(db, k, "error", &format!("errors-{bid}.jsonl"), DAY + ttl)?;
    let grant = db.vault.seal(
        &json!({"digest":s.digest,"peer":s.peer,"agreement":q["agreement"]}).to_string(),
        &format!("grant:{bid}"),
    )?;
    let sealed = if meta.is_null() {
        None
    } else {
        Some(db.vault.seal(&meta.to_string(), &format!("meta:{bid}"))?)
    };
    let m = catalog::get(db, string(&q, "model")?)?;
    db.execute("INSERT INTO batches(id,owner,project,created,expires,status,due,source,endpoint,model,price,version,total,reserve,metadata,ttl,grant,output,errors,idem,fingerprint) VALUES(?,?,?,?,?,'in_progress',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",params![bid,k.id,k.project,t,(t+DAY).min(n(&file,"expires")),t,fid,endpoint,m["name"].as_str(),m["priceId"].as_i64(),m["version"].as_i64(),n(&q,"total"),reserve,sealed,ttl,grant,output,errors,s.idem,fingerprint])?;
    db.audit(
        &format!("key:{}", k.id),
        "batch.created",
        &bid,
        json!({"total":q["total"],"price":q["price_version"],"reserve":reserve}),
    )?;
    store::info(db, &store::batch(db, k, &bid)?)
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
    let Identity::Key(digest) = who else {
        return Err(Error::forbidden());
    };
    let parts = path.trim_start_matches('/').split('/').collect::<Vec<_>>();
    if parts.len() > 4 || parts.contains(&"") {
        return Err(Error::missing());
    }
    let files = parts[1] == "files";
    let entry = parts.get(2).map(|v| v.to_string());
    let action = parts.get(3).copied().unwrap_or_default().to_owned();
    let data = if files && method == Method::POST && entry.is_none() {
        Some(unpack(body.clone(), header(h, "content-type").unwrap_or("")).await?)
    } else {
        None
    };
    let headers = Headers::read(h)?;
    let idem = headers
        .idem
        .map(|s| {
            if s.trim().is_empty() || s.len() > 160 {
                Err(Error::invalid("无效幂等标识"))
            } else {
                Ok(sha(s.trim()))
            }
        })
        .transpose()?;
    let a = app.clone();
    let notify = method == Method::POST;
    let response = app
        .db
        .write(move |db| {
            let k = access::authorize(db, &Identity::Key(digest.clone()), peer)?;
            let key = entry.as_deref().unwrap_or_default();
            if method == Method::DELETE && files && !key.is_empty() && action.is_empty() {
                return Ok(Json(store::delete(db, &k, key)?).into_response());
            }
            if files
                && let Some(upload) = data.as_ref()
                && crate::library::document(&upload.purpose)
            {
                crate::library::allow(&k)?;
                return Ok(Json(crate::library::upload(
                    db,
                    &k,
                    &upload.purpose,
                    &upload.name,
                    &upload.source,
                    upload.ttl,
                )?)
                .into_response());
            }
            if files && method == Method::GET && !key.is_empty() {
                let f = store::file(db, &k, key)?;
                if crate::library::document(string(&f, "role")?) {
                    crate::library::allow(&k)?;
                    return crate::library::get_file(db, &k, &f, &action);
                }
            }
            if files
                && method == Method::GET
                && key.is_empty()
                && k.rules["protection"]["documents"] == true
            {
                crate::library::allow(&k)?;
            } else {
                store::allow(&k)?;
            }
            let v = match (method, files, key, action.as_str()) {
                (Method::GET, _, "", "") => store::list(db, &k, &q, files)?,
                (Method::GET, true, fid, "") => store::file_info(db, &store::file(db, &k, fid)?)?,
                (Method::GET, true, fid, "content") => {
                    return store::download(db, a, &store::file(db, &k, fid)?, None);
                }
                (Method::GET, false, bid, "") => store::info(db, &store::batch(db, &k, bid)?)?,
                (Method::GET, false, bid, "remaining") => {
                    let b = store::batch(db, &k, bid)?;
                    if b["ended"].is_null() || b["restored"] == 1 {
                        return Err(Error::new(
                            409,
                            "batch_running",
                            "请先等待批次结束，旧备份不提供未发送列表",
                        ));
                    }
                    let file = store::file(db, &k, string(&b, "source")?)?;
                    return store::download(db, a, &file, Some(store::sent(&b)?));
                }
                (Method::POST, true, "", "") => upload(db, &k, data.ok_or_else(invalid)?)?,
                (Method::POST, false, "" | "preview", "") => {
                    if body.len() > 65536 {
                        return Err(invalid());
                    }
                    submit(
                        db,
                        &a,
                        &k,
                        Submission {
                            digest,
                            peer,
                            data: json_body(&body)?,
                            idem,
                            preview: key == "preview",
                        },
                    )?
                }
                (Method::POST, false, bid, "cancel") => store::cancel(db, &k, bid)?,
                _ => return Err(Error::missing()),
            };
            Ok(Json(v).into_response())
        })
        .await?;
    if notify {
        app.batches.notify_one()
    }
    Ok(response)
}
