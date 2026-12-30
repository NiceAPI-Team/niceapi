//! The worker owns the reservation even if the downstream socket closes.
//! A failed attempt can change lanes only before the client sees an event.
use crate::{
    access, adapter,
    admission::{self, Admission, Headers, Plan, Prepared},
    crypto::sha,
    db::now,
    error::{Error, Result},
    ledger::{self, Outcome},
    money::usd,
    request::Input,
    routing::{Lane, Sample},
    server::{App, Query, json_body},
    stream::{self, Decoder},
};
use axum::{
    Json,
    body::Body,
    http::{HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
};
use bytes::{Bytes, BytesMut};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{collections::HashSet, net::IpAddr, sync::Arc, time::Duration};
use tokio::{
    sync::{mpsc, oneshot},
    time::{self, Instant},
};
use tokio_stream::wrappers::ReceiverStream;
type Reply = oneshot::Sender<Result<Response>>;
type Pipe = mpsc::Sender<std::io::Result<Bytes>>;
struct Output {
    reply: Option<Reply>,
    tx: Option<Pipe>,
}
enum Success {
    Single(Response),
    Stream(Bytes),
}
fn cancelled() -> Error {
    Error::new(499, "cancelled", "客户端已断开")
}
fn slow() -> Error {
    Error::new(504, "first_content_timeout", "首字等待超过上限")
}
fn tagged(mut response: Response, plan: &Plan, bill: Option<&V>) -> Response {
    let h = response.headers_mut();
    let mut put = |key: &'static str, value: &str| {
        if let Ok(v) = HeaderValue::from_str(value) {
            h.insert(key, v);
        }
    };
    put("x-request-id", &plan.ticket.id);
    put("x-niceapi-request-id", &plan.ticket.id);
    put(
        "x-niceapi-agreement-version",
        &plan.ticket.rate["agreement"]["version"]
            .as_i64()
            .unwrap_or_default()
            .to_string(),
    );
    put(
        "x-niceapi-price-version",
        &plan.model["priceId"].to_string(),
    );
    put("x-niceapi-reserve-usd", &usd(plan.ticket.reserved));
    if let Some(ts) = plan.key.grace
        && let Some(t) = chrono::DateTime::from_timestamp_millis(ts)
    {
        put("x-niceapi-key-retire-at", &t.to_rfc3339())
    }
    if let Some(b) = bill {
        let charged = b["charged"].as_i64().unwrap_or_default();
        put("x-niceapi-charge-nano-usd", &charged.to_string());
        put("x-niceapi-cost-usd", &usd(charged));
        put("x-niceapi-status", b["status"].as_str().unwrap_or_default());
    }
    response
}
impl Output {
    async fn closed(&mut self) {
        if let Some(tx) = self.tx.as_mut() {
            tx.closed().await
        } else if let Some(sender) = self.reply.as_mut() {
            sender.closed().await
        }
    }
    fn open(&mut self, p: &Plan) -> Result<()> {
        if self.tx.is_some() {
            return Ok(());
        }
        let (tx, rx) = mpsc::channel::<std::io::Result<Bytes>>(8);
        let response = Response::builder()
            .header("content-type", "text/event-stream; charset=utf-8")
            .header("x-accel-buffering", "no")
            .header("cache-control", "no-store, no-transform")
            .body(Body::from_stream(ReceiverStream::new(rx)))
            .map_err(|_| Error::internal())?;
        self.reply
            .take()
            .ok_or_else(cancelled)?
            .send(Ok(tagged(response, p, None)))
            .map_err(|_| cancelled())?;
        self.tx = Some(tx);
        Ok(())
    }
    async fn emit(&self, data: Bytes) -> Result<()> {
        if data.is_empty() {
            return Ok(());
        }
        let tx = self.tx.as_ref().ok_or_else(cancelled)?;
        time::timeout(Duration::from_secs(30), tx.send(Ok(data)))
            .await
            .map_err(|_| cancelled())?
            .map_err(|_| cancelled())
    }
    async fn finish(mut self, result: Result<Success>, plan: &Plan, bill: Option<&V>) {
        if let Some(sender) = self.reply.take() {
            let response = match result {
                Ok(Success::Single(v)) => v,
                Err(e) => e.into_response(),
                Ok(Success::Stream(data)) => Response::builder()
                    .header("content-type", "text/event-stream; charset=utf-8")
                    .body(Body::from(data))
                    .unwrap_or_default(),
            };
            let _ = sender.send(Ok(tagged(response, plan, bill)));
        } else {
            let tail = match result {
                Ok(Success::Stream(tail)) => tail,
                Err(e) => stream::error_frame(&plan.request.endpoint, &e),
                _ => return,
            };
            let _ = self.emit(tail).await;
        }
    }
}
#[derive(Default)]
struct Attempt {
    first: Option<i64>,
    retry_ms: i64,
    code: Option<u16>,
    remote: Option<String>,
    trace: Option<String>,
    model: Option<String>,
    usage: Option<crate::money::Usage>,
    sent: bool,
    application: bool,
}
fn ms(t: Instant) -> i64 {
    t.elapsed().as_millis() as i64
}
struct Deadline(Option<Instant>);
impl Deadline {
    async fn wait(&self) {
        if let Some(at) = self.0 {
            time::sleep_until(at).await
        } else {
            std::future::pending::<()>().await
        }
    }
}
async fn attempt(
    app: &App,
    plan: &Plan,
    l: &Lane,
    output: &mut Output,
    info: &mut Attempt,
    start: Instant,
    first: u64,
) -> Result<Success> {
    info.application = adapter::endpoint::app(&l.profile);
    let req = tokio::select! {
        biased;
        _ = output.closed() => return Err(cancelled()),
        r = adapter::outbound(&app.net, &plan.request, l) => r?,
    };
    if crate::search_tools::model(&plan.request.endpoint).is_some() {
        crate::search_tools::preflight(&plan.request).await?
    }
    let mut deadline = Deadline((first > 0).then(|| start + Duration::from_millis(first)));
    info.sent = true;
    let mut resp = tokio::select! {
        biased;
        _=output.closed()=>return Err(cancelled()),
        _=deadline.wait()=>return Err(slow()),
        response=req.send()=>response.map_err(adapter::transport)?,
    };
    let code = resp.status().as_u16();
    info.code = Some(code);
    info.trace = crate::quality::trace(resp.headers(), &l.key);
    if !resp.status().is_success() {
        if code == 401 {
            adapter::endpoint::vertex::expire(l);
        }
        if code == 404 && plan.request.endpoint == "toolsFetch" {
            return Err(Error::new(
                404,
                "page_unavailable",
                "网页无可提取的公开内容",
            ));
        }
        if code == 429 || code == 503 {
            info.retry_ms = resp
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0)
                .clamp(0, 600)
                * 1000
        }
        return Err(adapter::status(code));
    }
    if matches!(plan.request.endpoint.as_str(), "video" | "mj") {
        let b: V = serde_json::from_slice(&adapter::limited(resp, 256 * 1024).await?)
            .map_err(|_| adapter::invalid())?;
        info.remote = Some(crate::jobs::vendors::remote(&l.profile, &b)?);
        return Ok(Success::Single(Response::new(Body::empty())));
    }
    if !plan.request.stream {
        let result = tokio::select! {
            _=output.closed()=>return Err(cancelled()),
            r=adapter::decode(resp,l,&plan.request,&plan.ticket.id)=>r?,
        };
        info.remote = result.remote;
        info.model = result.model;
        info.usage = result.usage;
        if let Some(e) = result.issue {
            return Err(e);
        }
        return Ok(Success::Single(result.response));
    }
    let mut decoder = Decoder::new(&plan.request, l, &plan.ticket.id);
    let mut frames = adapter::external::Wire::new(&resp, l, &plan.ticket.id)?;
    let mut pending = BytesMut::new();
    loop {
        let chunk = tokio::select! {
            biased;
            _=output.closed()=>return Err(cancelled()),
            _=deadline.wait()=>return Err(slow()),
            r=resp.chunk()=>r.map_err(adapter::transport)?,
        };
        let eof = chunk.is_none();
        if let Some(data) = chunk {
            frames.append(&data)?
        }
        while let Some(frame) = frames.next(eof)? {
            let data = decoder.decode(frame)?;
            info.usage = decoder.usage;
            if decoder.visible && info.first.is_none() {
                info.first = Some(ms(start));
                deadline.0 = None
            }
            if decoder.done {
                if !decoder.visible {
                    return Err(crate::quality::empty(decoder.blocked));
                }
                info.remote = decoder.remote;
                info.model = decoder.model;
                if pending.is_empty() {
                    return Ok(Success::Stream(data));
                }
                pending.extend_from_slice(&data);
                return Ok(Success::Stream(pending.freeze()));
            }
            if !decoder.visible {
                if pending.len() + data.len() > 64 * 1024 {
                    return Err(adapter::invalid());
                }
                pending.extend_from_slice(&data);
                continue;
            }
            output.open(plan)?;
            if !pending.is_empty() {
                output.emit(pending.split().freeze()).await?
            }
            output.emit(data).await?;
        }
        if eof {
            return Err(adapter::invalid());
        }
    }
}
fn can_switch(p: &Plan, e: &Error, info: &Attempt) -> bool {
    if e.code == "page_unavailable" {
        return false;
    }
    if !info.sent {
        return e.code == "unsupported_conversion" || e.code == "unsafe_url";
    }
    // An app can already have started a workflow once the request is sent.
    if info.application && !matches!(info.code, Some(401 | 403 | 429)) && e.code != "connect" {
        return false;
    }
    if p.request.chain.remote.is_some() || p.request.chain.handle.is_some() {
        return false;
    }
    if matches!(info.code, Some(401 | 403 | 404 | 429)) || e.code == "connect" {
        return true;
    }
    let safe = matches!(
        p.request.endpoint.as_str(),
        "chat"
            | "completion"
            | "messages"
            | "generate"
            | "embedding"
            | "embedContent"
            | "batchEmbedContents"
            | "countGenerate"
            | "countMessages"
            | "countResponses"
            | "responses"
            | "rerank"
            | "moderation"
    );
    if !safe
        || p.request.body["tools"].as_array().is_some_and(|a| {
            a.iter()
                .any(|t| !matches!(t["type"].as_str(), None | Some("function")))
        })
    {
        return false;
    }
    if e.code == "empty_response" {
        return p.model["tuning"]["emptyReply"] == "retry"
            && p.request.body["tools"].is_null()
            && p.request.body["functions"].is_null();
    }
    matches!(
        e.code,
        "first_content_timeout" | "bad_upstream" | "upstream_unavailable"
    ) || matches!(info.code, Some(408 | 504))
}
async fn forward(
    app: &App,
    p: &Arc<Plan>,
    output: &mut Output,
    out: &mut Outcome,
) -> (Result<Success>, Option<(usize, String)>) {
    let mut tried = HashSet::new();
    let mut last = None;
    let max = p.model["attempts"].as_u64().unwrap_or(1).clamp(1, 8) as usize;
    let mut sent = 0;
    while sent < max && tried.len() < p.lanes.len() {
        let lease = match app.routes.acquire(&p.query(&tried)) {
            Ok(l) => l,
            Err(e) => {
                if last.is_none() {
                    last = Some(e)
                }
                break;
            }
        };
        let idx = lease.index;
        let lane = &p.lanes[idx];
        if !tried.is_empty() {
            let a = p.clone();
            if let Err(e) = app.db.call(move |db| a.recheck(db, idx)).await {
                last = Some(e);
                break;
            }
        }
        tried.insert(lane.id.clone());
        let start = Instant::now();
        let first = if sent == 0
            && max > 1
            && p.first_wait > 0
            && app
                .routes
                .preview(&p.query(&tried))
                .is_ok_and(|v| !v["selected"].is_null())
        {
            p.first_wait
        } else {
            0
        };
        let mut info = Attempt::default();
        let result = attempt(app, p, lane, output, &mut info, start, first).await;
        let elapsed = ms(start);
        let tps = info
            .usage
            .and_then(|u| crate::quality::speed(info.first, u.output, elapsed));
        let err = result.as_ref().err();
        let success = result.is_ok();
        if info.sent {
            sent += 1;
            if err.is_none_or(|e| {
                !matches!(
                    e.code,
                    "cancelled" | "upstream_rejected" | "content_filtered" | "page_unavailable"
                )
            }) {
                lease.report(Sample {
                    active: false,
                    at: now(),
                    latency: elapsed,
                    first: info.first,
                    output: info.usage.filter(|_| p.request.stream).map(|u| u.output),
                    tps,
                    success,
                    retry_ms: info.retry_ms,
                })
            }
        }
        let visible = output.tx.is_some();
        let retry = !visible && err.is_some_and(|e| can_switch(p, e, &info));
        let error = err.map(|e| e.code);
        let trail = json!({"requestRules":p.extension_trace,"upstreamRequestId":info.trace,"channel":lane.id,"upstream":lane.remote,"provider":lane.provider,"reason":lease.reason,"policy":p.policy,"status":if success{"ok"}else{"failed"},"code":info.code,"elapsed":elapsed,"ttft":info.first,"tps":tps,"error":error,"redactions":p.redactions,"version":lane.version,"sent":info.sent,"firstLimit":first,"bridge":crate::bridge::mode(&p.request,lane).converted()});
        out.trail.push(trail);
        out.channel = Some(lane.id.clone());
        out.provider = Some(lane.provider.clone());
        out.upstream = Some(lane.remote.clone());
        out.wholesale = lane.cost.clone();
        out.usage = info.usage;
        out.empty_tool = success
            && crate::search_tools::model(&p.request.endpoint).is_some()
            && info
                .usage
                .is_some_and(|u| u.detail.web_search == 0 && u.detail.web_fetch == 0);
        out.returned = info.model;
        out.delivered = visible || success;
        out.ttft = info
            .first
            .map(|f| (now() - p.ticket.ts - elapsed).max(0) + f);
        if matches!(p.request.endpoint.as_str(), "video" | "mj")
            && info.sent
            && !success
            && info.code.is_some_and(|c| c < 300)
        {
            out.force_review = true
        }
        out.uncertain = info.sent
            && !(crate::search_tools::model(&p.request.endpoint).is_some()
                && error == Some("timeout"))
            && !success
            && info.usage.is_none()
            && matches!(
                error,
                Some("cancelled" | "timeout" | "transport" | "response_too_large")
            )
            && info.code.is_none_or(|n| n < 300);
        match result {
            Ok(result) => {
                out.status = "ok";
                out.code = 200;
                out.error = None;
                return (Ok(result), info.remote.map(|s| (idx, s)));
            }
            Err(e) => {
                last = Some(e);
                if !retry {
                    break;
                }
            }
        }
    }
    let e = last.unwrap_or_else(|| Error::new(503, "no_route", "没有可用线路"));
    out.status = if e.code == "cancelled" {
        "cancelled"
    } else if out.delivered {
        "partial"
    } else {
        "failed"
    };
    out.error = Some(e.code);
    out.code = e.status.as_u16();
    (Err(e), None)
}
pub async fn execute(app: App, admission: Admission, reply: Reply) {
    let routes = app.routes.clone();
    let prepared = app.db.write(move |db| admission.prepare(db, &routes)).await;
    let plan = match prepared {
        Ok(Prepared::Forward(p)) => p,
        Ok(Prepared::Quote(v)) => {
            let _ = reply.send(Ok(Json(v).into_response()));
            return;
        }
        Err(e) => {
            let _ = reply.send(Err(e));
            return;
        }
    };
    let mut output = Output {
        reply: Some(reply),
        tx: None,
    };
    let mut out = Outcome::failed(500, "internal");
    let (result, link) = forward(&app, &plan, &mut output, &mut out).await;
    let p = plan.clone();
    let settled = app
        .db
        .write(move |db| {
            if matches!(p.request.endpoint.as_str(), "video" | "mj")
                && let Some((idx, ref task)) = link
            {
                return crate::video::accept(db, &p, idx, task, &out);
            }
            let bill = ledger::complete(db, &p.ticket, &out)?;
            if let Some((idx, id)) = link {
                p.request.remember(db, &p.key, &p.lanes[idx], &id, &out)?
            }
            Ok(bill)
        })
        .await;
    match settled {
        Ok(bill) => {
            let result = if bill["status"] == "pending" {
                app.jobs.notify_one();
                Ok(Success::Single(
                    Json(if plan.request.endpoint=="mj"{json!({"code":1,"description":"任务已提交","result":bill["id"],"request_id":plan.ticket.id})}else{json!({"id":bill["id"],"status":"queued","request_id":plan.ticket.id})})
                        .into_response(),
                ))
            } else {
                result
            };
            output.finish(result, &plan, Some(&bill)).await
        }
        Err(e) => {
            eprintln!(
                "Request {} needs settlement review: {}",
                plan.ticket.id, e.code
            );
            let ticket = plan.ticket.clone();
            let _ = app
                .db
                .write(move |db| {
                    ledger::complete(
                        db,
                        &ticket,
                        &Outcome {
                            force_review: true,
                            ..Outcome::failed(500, "settlement_error")
                        },
                    )
                })
                .await;
            output.finish(Err(Error::internal()), &plan, None).await
        }
    }
}
pub async fn handle(
    app: &App,
    remote: IpAddr,
    h: &HeaderMap,
    path: &str,
    q: Query,
    bytes: Bytes,
    read: bool,
) -> Result<Response> {
    let who = admission::identity(h, path, &bytes)?;
    let headers = Headers::read(h)?;
    if read {
        let path = path.to_owned();
        return app
            .db
            .call(move |db| {
                let k = access::authorize(db, &who, remote)?;
                Ok(Json(admission::lookup(
                    db,
                    &k,
                    &path,
                    &q,
                    headers.idem.as_deref(),
                )?)
                .into_response())
            })
            .await;
    }
    if path == "/v1/responses/forget" {
        let v = json_body(&bytes)?;
        let handle = v["id"]
            .as_str()
            .or_else(|| v["response_id"].as_str())
            .filter(|s| s.starts_with("resp_nice_") && s.len() <= 110)
            .ok_or_else(|| Error::invalid("需要有效的会话标识"))?;
        let digest = sha(handle);
        return app
            .db
            .write(move |db| {
                let k = access::authorize(db, &who, remote)?;
                let n = db.execute(
                    "DELETE FROM response_links WHERE digest=? AND key=? AND project=?",
                    params![digest, k.id, k.project],
                )?;
                Ok(Json(json!({"deleted":n>0})).into_response())
            })
            .await;
    }
    let path = if path == "/api/play/estimate" {
        "/v1/estimate"
    } else {
        path
    };
    let request = Input::parse(path, h, bytes).await?;
    let admission = Admission {
        who,
        remote,
        headers,
        request,
        estimate: path == "/v1/estimate",
    };
    let (tx, rx) = oneshot::channel();
    tokio::spawn(execute(app.clone(), admission, tx));
    rx.await.map_err(|_| Error::internal())?
}

/// Return one buffered JSON result. The caller commits payment and persisted
/// output together. Keep the receiver alive so the worker can observe cancellation.
pub async fn collect(app: &App, p: &Arc<Plan>) -> (Outcome, Result<V>) {
    let (tx, _receiver) = oneshot::channel();
    let mut output = Output {
        reply: Some(tx),
        tx: None,
    };
    let mut out = Outcome::failed(500, "internal");
    let (result, _) = forward(app, p, &mut output, &mut out).await;
    let body = match result {
        Ok(Success::Single(resp)) => match axum::body::to_bytes(resp.into_body(), 32 << 20).await {
            Ok(bytes) => serde_json::from_slice::<V>(&bytes).map_err(|_| adapter::invalid()),
            Err(_) => Err(adapter::invalid()),
        },
        Ok(Success::Stream(_)) => Err(adapter::invalid()),
        Err(e) => Err(e),
    };
    if body.is_err() && out.status == "ok" {
        out.force_review = true;
    }
    (out, body)
}
