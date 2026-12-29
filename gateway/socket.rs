//! Responses over an authenticated WebSocket. A socket multiplexes independent
//! HTTP-equivalent turns, never an unmetered upstream session. The normal relay
//! still owns every reservation, including after cancellation or disconnect.
use crate::{
    access::{self, Identity},
    admission::{self, Admission, Headers},
    crypto::id,
    error::{Error, Result, flag},
    relay,
    request::Input,
    server::{App, json_body},
    stream::Frames,
};
use axum::{
    body::to_bytes,
    extract::{
        FromRequestParts, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, request::Parts},
    response::Response,
};
use futures_util::StreamExt;
use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::IpAddr,
    time::Duration,
};
use tokio::{
    sync::{OwnedSemaphorePermit, mpsc, oneshot},
    task::JoinHandle,
    time::{Instant, timeout},
};

const PATH: &str = "/v1/responses";
const MAX_EVENT: usize = 512 * 1024;
const IN_FLIGHT: usize = 4;
const QUEUE: usize = 16;
const HISTORY_BYTES: usize = 512 * 1024;
const PER_LANE: usize = 128 * 1024;

pub async fn upgrade(app: App, remote: IpAddr, mut parts: Parts) -> Result<Response> {
    let h = &parts.headers;
    if parts.uri.query().is_some()
        || h.contains_key("sec-websocket-protocol")
        || ["authorization", "x-api-key", "x-goog-api-key"]
            .into_iter()
            .map(|name| h.get_all(name).iter().count())
            .sum::<usize>()
            > 1
    {
        return Err(Error::invalid(
            "请只在 Authorization 请求头提供访问密钥，不接受查询参数或子协议",
        ));
    }
    let Identity::Key(digest) = admission::identity(h, PATH, &[])? else {
        return Err(Error::forbidden());
    };
    let headers = Headers::read(h)?;
    if headers.idem.is_some() {
        return Err(Error::invalid(
            "请为每一轮单独指定 idempotency_key，不要使用连接级幂等键",
        ));
    }
    let guard = app
        .sockets
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::busy())?;
    let token = digest.clone();
    app.db
        .call(move |db| access::authorize(db, &Identity::Key(token), remote).map(|_| ()))
        .await?;
    let max = app.cfg.limit.min(MAX_EVENT);
    let ws = WebSocketUpgrade::from_request_parts(&mut parts, &())
        .await
        .map_err(|_| Error::invalid("请使用 WebSocket 握手"))?;
    let conn = Connection {
        app,
        remote,
        digest,
        headers,
        max,
    };
    Ok(ws
        .max_frame_size(max)
        .max_message_size(max)
        .read_buffer_size(16 * 1024)
        .write_buffer_size(0)
        .on_upgrade(move |socket| async move {
            let _guard = guard;
            let _ = conn.run(socket).await;
        }))
}
#[derive(Clone)]
struct Connection {
    app: App,
    remote: IpAddr,
    digest: String,
    headers: Headers,
    max: usize,
}
struct Pending {
    lane: String,
    body: V,
    _permit: OwnedSemaphorePermit,
}
struct Worker {
    turn: u64,
    task: JoinHandle<()>,
    response_id: Option<String>,
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.task.abort()
    }
}
struct Event {
    lane: String,
    turn: u64,
    data: V,
    done: bool,
    remember: Option<History>,
}
struct History {
    lane: String,
    alias: String,
    id: String,
    input: Vec<u8>,
}
fn previous_missing() -> Error {
    Error::new(
        400,
        "previous_response_not_found",
        "续接已过期或包含无法重放的内容，请重新发送完整上下文",
    )
}
fn stream_id(v: &V) -> Result<String> {
    let Some(id) = v.get("stream_id") else {
        return Ok(String::new());
    };
    id.as_str()
        .filter(|x| {
            !x.is_empty()
                && x.len() <= 256
                && x.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
        })
        .map(str::to_owned)
        .ok_or_else(|| {
            Error::new(
                400,
                "invalid_stream_id",
                "stream_id 需要 1 至 256 位英文字母、数字、下划线、连字符或点",
            )
        })
}
fn error(e: Error) -> V {
    let code = if e.code == "response_not_found" {
        "previous_response_not_found"
    } else {
        e.code
    };
    let kind = match e.status.as_u16() {
        401 => "authentication_error",
        403 => "permission_error",
        429 => "rate_limit_error",
        500.. => "server_error",
        _ => "invalid_request_error",
    };
    let mut value = json!({"type":"error","status":e.status.as_u16(),"error":{"type":kind,"code":code,"message":e.message}});
    if matches!(code, "invalid_stream_id" | "websocket_stream_limit_reached") {
        value["error"]["param"] = json!("stream_id")
    }
    value
}
async fn emit(socket: &mut WebSocket, lane: &str, mut value: V) -> Result<()> {
    if let Some(obj) = value.as_object_mut() {
        obj.remove("stream_id");
        if !lane.is_empty() {
            obj.insert("stream_id".into(), json!(lane));
        }
    }
    timeout(
        Duration::from_secs(15),
        socket.send(Message::Text(value.to_string().into())),
    )
    .await
    .map_err(|_| Error::busy())?
    .map_err(|_| Error::internal())
}
fn list(v: V) -> Result<Vec<V>> {
    match v {
        V::String(t) => Ok(vec![json!({"role":"user","content":t})]),
        V::Array(items) => Ok(items),
        V::Null => Ok(vec![]),
        _ => Err(Error::invalid("input 需要字符串或消息列表")),
    }
}
impl History {
    // Only plain, portable transcript items may be reused. Tool IDs that
    // refer to hosted objects, hidden reasoning and media never enter cache.
    fn capture(lane: &str, alias: &str, id: &str, input: V, output: &V) -> Option<Self> {
        let mut items = list(input).ok()?;
        for item in &items {
            match item["type"].as_str().unwrap_or("message") {
                "message"
                    if matches!(
                        item["role"].as_str(),
                        Some("user" | "system" | "developer" | "assistant")
                    ) && (item["content"].is_string()
                        || item["content"].as_array().is_some_and(|a| {
                            a.iter().all(|x| {
                                matches!(
                                    x["type"].as_str(),
                                    Some("input_text" | "text" | "output_text")
                                )
                            })
                        })) => {}
                "function_call" | "function_call_output" if item["call_id"].is_string() => {}
                _ => return None,
            }
        }
        for item in output.as_array()? {
            match item["type"].as_str()? {
                "message" if item["role"]=="assistant"=>{
                    let mut text=String::new();
                    for p in item["content"].as_array()?{
                        if p["type"]!="output_text"{return None}
                        text.push_str(p["text"].as_str()?);
                    }
                    items.push(json!({"role":"assistant","content":text}));
                }
                "function_call"=>items.push(json!({"type":"function_call","call_id":item["call_id"].as_str()?,"name":item["name"].as_str()?,"arguments":item["arguments"].as_str()?})),
                _=>return None,
            }
        }
        let input = serde_json::to_vec(&items).ok()?;
        (input.len() <= PER_LANE).then(|| Self {
            lane: lane.into(),
            alias: alias.into(),
            id: id.into(),
            input,
        })
    }
    fn resume(&self, body: &mut V) -> Result<()> {
        let mut input: Vec<V> =
            serde_json::from_slice(&self.input).map_err(|_| previous_missing())?;
        input.extend(list(body["input"].take())?);
        body["input"] = V::Array(input);
        body.as_object_mut()
            .ok_or_else(Error::internal)?
            .remove("previous_response_id");
        Ok(())
    }
}
struct Reply {
    payload: V,
    memory: Option<History>,
}
#[derive(Default)]
struct Lanes {
    names: HashSet<String>,
    pending: VecDeque<Pending>,
    active: HashMap<String, Worker>,
    cache: VecDeque<History>,
    sequence: u64,
}
impl Lanes {
    fn enqueue(&mut self, c: &Connection, lane: &str, mut body: V, size: usize) -> Result<()> {
        if body["type"] != "response.create" {
            return Err(Error::new(
                400,
                "unsupported_event",
                "请发送 response.create 或 response.cancel",
            ));
        }
        if !lane.is_empty() && !self.names.contains(lane) && self.names.len() >= 32 {
            return Err(Error::new(
                400,
                "websocket_stream_limit_reached",
                "每个连接最多使用 32 个具名流，请复用已有名称",
            ));
        }
        if self.pending.len() >= QUEUE {
            return Err(Error::new(
                429,
                "websocket_queue_full",
                "待处理的响应过多，请等待完成后重试",
            ));
        }
        let permit = c
            .app
            .memory
            .clone()
            .try_acquire_many_owned((size.div_ceil(1024) * 8).max(16) as u32)
            .map_err(|_| Error::busy())?;
        if !lane.is_empty() {
            self.names.insert(lane.into());
        }
        if let Some(obj) = body.as_object_mut() {
            obj.remove("type");
            obj.remove("stream_id");
        }
        self.pending.push_back(Pending {
            lane: lane.into(),
            body,
            _permit: permit,
        });
        Ok(())
    }
    fn cancel(&mut self, lane: &str, body: &V) -> Result<V> {
        let worker = self.active.get(lane).ok_or_else(Error::missing)?;
        if let Some(id) = body.get("response_id")
            && (!id.is_string() || id.as_str() != worker.response_id.as_deref())
        {
            return Err(Error::missing());
        }
        let reply = json!({"type":"response.cancelled","response":{"id":worker.response_id,"status":"cancelled","object":"response"}});
        self.active.remove(lane);
        Ok(reply)
    }
    fn remember(&mut self, history: History) {
        self.cache.retain(|x| x.lane != history.lane);
        self.cache.push_back(history);
        while self.cache.iter().map(|x| x.input.len()).sum::<usize>() > HISTORY_BYTES {
            self.cache.pop_front();
        }
    }
    fn start(&mut self, c: &Connection, output: &mpsc::Sender<Event>) {
        while self.active.len() < IN_FLIGHT {
            let Some(idx) = self
                .pending
                .iter()
                .position(|p| !self.active.contains_key(&p.lane))
            else {
                break;
            };
            let Some(mut item) = self.pending.remove(idx) else {
                break;
            };
            self.sequence += 1;
            let turn = self.sequence;
            let lane = item.lane.clone();
            let resume = match item.body["previous_response_id"].as_str() {
                Some(prev) if !prev.starts_with("resp_nice_") => self
                    .cache
                    .iter()
                    .find(|h| h.id == prev && item.body["model"] == h.alias)
                    .ok_or_else(previous_missing)
                    .and_then(|h| h.resume(&mut item.body)),
                _ => Ok(()),
            };
            let send = output.clone();
            let client = c.clone();
            let task = tokio::spawn(async move {
                let Pending {
                    lane,
                    body,
                    _permit,
                } = item;
                let result = match resume {
                    Err(e) => Err(e),
                    Ok(()) => client.process(body, &lane, turn, &send).await,
                };
                let Reply { payload, memory } = result.unwrap_or_else(|e| Reply {
                    payload: error(e),
                    memory: None,
                });
                let _ = send
                    .send(Event {
                        lane,
                        turn,
                        data: payload,
                        done: true,
                        remember: memory,
                    })
                    .await;
            });
            self.active.insert(
                lane,
                Worker {
                    turn,
                    task,
                    response_id: None,
                },
            );
        }
    }
}
impl Connection {
    async fn run(&self, mut socket: WebSocket) -> Result<()> {
        let (tx, mut rx) = mpsc::channel::<Event>(4);
        let end = Instant::now() + Duration::from_secs(3600);
        let mut lanes = Lanes::default();
        loop {
            lanes.start(self, &tx);
            tokio::select! {
                _=tokio::time::sleep_until(end)=>{
                    emit(&mut socket,"",error(Error::new(400,"websocket_connection_limit_reached","连接已达一小时，请重新连接"))).await?;
                    break;
                }
                _=tokio::time::sleep(Duration::from_secs(120)),if lanes.active.is_empty()=>break,
                Some(msg)=rx.recv()=>{
                    let Some(worker)=lanes.active.get_mut(&msg.lane) else{continue};
                    if worker.turn!=msg.turn{continue}
                    if let Some(id)=msg.data["response"]["id"].as_str(){worker.response_id=Some(id.to_owned());}
                    if msg.done{
                        lanes.active.remove(&msg.lane);
                        if let Some(history)=msg.remember{lanes.remember(history)}
                    }
                    emit(&mut socket,&msg.lane,msg.data).await?
                }
                incoming=socket.recv()=>{
                    let Some(Ok(msg))=incoming else{break};
                    let raw=match msg {
                        Message::Text(text)=>text,
                        Message::Ping(_)|Message::Pong(_)=>continue,
                        Message::Close(_)=>break,
                        Message::Binary(_)=>{
                            emit(&mut socket,"",error(Error::invalid("请发送 JSON 文本帧"))).await?;
                            continue
                        }
                    };
                    match json_body(raw.as_bytes()).and_then(|v|Ok((stream_id(&v)?,v))) {
                        Ok((lane,v)) if v["type"]=="response.cancel"=>emit(&mut socket,&lane,lanes.cancel(&lane,&v).unwrap_or_else(error)).await?,
                        Ok((lane,v))=>if let Err(e)=lanes.enqueue(self,&lane,v,raw.len()){emit(&mut socket,&lane,error(e)).await?},
                        Err(e)=>emit(&mut socket,"",error(e)).await?,
                    }
                }
            }
        }
        drop(lanes);
        let _ = timeout(Duration::from_secs(1), socket.send(Message::Close(None))).await;
        Ok(())
    }

    async fn process(
        &self,
        mut body: V,
        lane: &str,
        turn: u64,
        send: &mpsc::Sender<Event>,
    ) -> Result<Reply> {
        let generate = flag(&body, "generate", true)?;
        let store = flag(&body, "store", false)?;
        if flag(&body, "background", false)? || !flag(&body, "stream", true)? {
            return Err(Error::invalid("WebSocket 仅支持前台流式响应"));
        }
        let previous = body["previous_response_id"].as_str().is_some();
        if !generate && (store || previous) {
            return Err(Error::invalid("本地预热仅支持不持久化的会话"));
        }
        let mut headers = self.headers.clone();
        if let Some(values) = body.as_object_mut() {
            values.remove("background");
            values.remove("generate");
            if let Some(key) = values.remove("idempotency_key") {
                headers.idem = Some(
                    key.as_str()
                        .filter(|v| v.len() <= 128)
                        .ok_or_else(|| Error::invalid("幂等键格式不正确"))?
                        .to_owned(),
                )
            }
            if values.get("previous_response_id").is_some_and(V::is_null) {
                values.remove("previous_response_id");
            }
        }
        body["stream"] = V::Bool(true);
        if !generate && body["input"].is_null() {
            body["input"] = json!([])
        }
        let encoded = serde_json::to_vec(&body).map_err(|_| Error::invalid("无效的请求"))?;
        if encoded.len() > self.max {
            return Err(Error::new(
                413,
                "body_too_large",
                "续接上下文过长，请缩短对话",
            ));
        }
        let request = Input::parse(PATH, &HeaderMap::new(), encoded.into()).await?;
        let alias = request.alias.clone();
        let local = !store && !previous;
        let id = id("resp_ws");
        let input = body["input"].take();
        let admission = Admission {
            who: Identity::Key(self.digest.clone()),
            headers,
            remote: self.remote,
            request,
            estimate: !generate,
        };
        let (tx, rx) = oneshot::channel();
        // Only this isolated settlement worker may outlive a turn. Dropping the
        // receiver or the HTTP body promptly signals cancellation to the worker.
        tokio::spawn(relay::execute(self.app.clone(), admission, tx));
        let response = rx.await.map_err(|_| Error::internal())??;
        let status = response.status();
        let rid = response
            .headers()
            .get("x-niceapi-request-id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        if !status.is_success() || !generate {
            let raw = to_bytes(response.into_body(), 128 * 1024)
                .await
                .map_err(|_| Error::internal())?;
            let result: V = serde_json::from_slice(&raw).map_err(|_| Error::internal())?;
            if !status.is_success() {
                return Ok(Reply {
                    payload: json!({"type":"error","status":status.as_u16(),"error":result["error"],"niceapi_request_id":rid}),
                    memory: None,
                });
            }
            if result["route_available"] != true {
                return Err(Error::new(
                    503,
                    "no_route",
                    result["route_reason"].as_str().unwrap_or("没有可用线路"),
                ));
            }
            let memory = History::capture(lane, &alias, &id, input, &json!([]))
                .ok_or_else(|| Error::invalid("预热只支持短文本和函数调用"))?;
            return Ok(Reply {
                payload: json!({"type":"response.completed","sequence_number":0,"response":{"id":id,"object":"response","created_at":crate::db::now()/1000,"model":alias,"output":[],"status":"completed","usage":null,"store":false}}),
                memory: Some(memory),
            });
        }
        let mut frames = Frames::default();
        let mut stream = response.into_body().into_data_stream();
        while let Some(chunk) = stream.next().await {
            frames.append(&chunk.map_err(|_| Error::internal())?)?;
            while let Some(frame) = frames.next(false)? {
                let mut v: V =
                    serde_json::from_str(&frame.data).map_err(|_| crate::adapter::invalid())?;
                let event = v["type"].as_str().unwrap_or(&frame.event).to_owned();
                if !v.is_object() || event.is_empty() {
                    return Err(crate::adapter::invalid());
                }
                v["type"] = json!(event);
                if event == "error" {
                    return Ok(Reply {
                        payload: json!({"type":"error","status":502,"error":{"code":v["code"],"type":"server_error","message":v["message"]},"niceapi_request_id":rid}),
                        memory: None,
                    });
                }
                if local {
                    if v["response"].is_object() {
                        v["response"]["id"] = json!(id)
                    }
                    if v["response_id"].is_string() {
                        v["response_id"] = json!(id)
                    }
                }
                if matches!(event.as_str(), "response.completed" | "response.incomplete") {
                    v["niceapi_request_id"] = json!(rid);
                    let memory = if local {
                        History::capture(lane, &alias, &id, input, &v["response"]["output"])
                    } else {
                        None
                    };
                    return Ok(Reply { payload: v, memory });
                }
                send.send(Event {
                    lane: lane.into(),
                    turn,
                    data: v,
                    done: false,
                    remember: None,
                })
                .await
                .map_err(|_| Error::internal())?;
            }
        }
        Err(crate::adapter::invalid())
    }
}
