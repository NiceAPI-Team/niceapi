//! OpenAI Realtime over WebSocket. A connection buys at most one bounded
//! session. Preflight is read-only; only a successfully upgraded socket can
//! reserve funds. Never replay audio, prompts or a started session on failover.
use crate::{
    access::{Access, Identity},
    admission::{self, Admission, Headers, Plan, Prepared},
    catalog,
    db::now,
    error::{Error, Result},
    ledger::{self, Outcome},
    network::header,
    request::Input,
    routing::{Lease, Sample},
    server::App,
};
use axum::{
    extract::{
        FromRequestParts, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::request::Parts,
    response::Response,
};
use serde_json::json;
use std::{collections::HashSet, net::IpAddr, sync::Arc, time::Duration};
use tokio::time::{Instant, sleep_until, timeout};

#[path = "realtime_events.rs"]
mod events;
#[path = "realtime_io.rs"]
mod io;
use events::Session;
use io::Remote;

const MAX_FRAME: usize = 512 * 1024;
const LIFETIME: Duration = Duration::from_secs(120);
const IDLE: Duration = Duration::from_secs(30);
const VERIFY: Duration = Duration::from_secs(4);
const SEND: Duration = Duration::from_secs(4);

pub fn allow(k: &Access) -> Result<()> {
    if [&k.rules, &k.record]
        .into_iter()
        .any(|v| v["capacity"]["tpm"].as_i64().is_some_and(|n| n > 0))
    {
        return Err(Error::new(
            403,
            "realtime_tpm",
            "实时会话没有固定的每轮 Token 上限，不能用于受 TPM 限制的项目或密钥",
        ));
    }
    Ok(())
}
fn only_model(q: Option<&str>) -> Result<String> {
    let mut params = url::form_urlencoded::parse(q.unwrap_or("").as_bytes());
    if let Some((name, value)) = params.next()
        && name == "model"
        && params.next().is_none()
    {
        return Ok(catalog::model_name(&value)?.to_owned());
    }
    Err(Error::invalid("实时连接只接受一个 model 查询参数"))
}
struct Request {
    digest: String,
    remote: IpAddr,
    headers: Headers,
    alias: String,
    max: usize,
}
impl Request {
    fn admission(&self, estimate: bool) -> Admission {
        Admission {
            who: Identity::Key(self.digest.clone()),
            remote: self.remote,
            headers: self.headers.clone(),
            estimate,
            request: Input {
                alias: self.alias.clone(),
                endpoint: "realtime".into(),
                body: json!({}),
                files: vec![],
                stream: true,
                counting: false,
                input: 0,
                output: 0,
                chain: Default::default(),
                vector: 0,
            },
        }
    }
    async fn check(&mut self, app: &App) -> Result<()> {
        let req = self.admission(true);
        let routes = app.routes.clone();
        let Prepared::Quote(q) = app.db.call(move |db| req.prepare(db, &routes)).await? else {
            return Err(Error::internal());
        };
        if q["price_ok"] != true {
            return Err(Error::new(409, "price_changed", "价格已更新，请重新确认"));
        }
        if q["limit_ok"] != true {
            return Err(Error::new(
                402,
                "request_limit_exceeded",
                "本次会话超过单次上限",
            ));
        }
        if q["budget_ok"] != true {
            return Err(Error::new(
                402,
                "insufficient_quota",
                "项目或密钥可用预算不足",
            ));
        }
        if q["capacity_ok"] != true {
            return Err(Error::new(429, "capacity", "请求频率或次数已达到上限"));
        }
        if q["route_available"] != true {
            return Err(Error::new(503, "no_route", "没有可用的实时线路"));
        }
        self.headers.version = q["price_version"].as_i64();
        self.headers.agreement = q["agreement_version"].as_i64();
        self.headers.window = q["price_window"].as_str().map(str::to_owned);
        Ok(())
    }
    async fn run(self, app: &App, socket: &mut WebSocket) -> Result<()> {
        let routes = app.routes.clone();
        let req = self.admission(false);
        let Prepared::Forward(plan) = app.db.write(move |db| req.prepare(db, &routes)).await?
        else {
            return Err(Error::internal());
        };
        let mut out = Outcome::failed(500, "realtime_failed");
        let result = relay(app, &plan, socket, self.max, &mut out).await;
        match &result {
            Err(e) => {
                out.status = if out.delivered { "partial" } else { "failed" };
                out.error = Some(e.code);
                out.code = e.status.as_u16();
            }
            Ok(()) => {
                out.status = "ok";
                out.code = 101;
                out.error = None;
            }
        }
        let ticket = plan.ticket.clone();
        if let Err(e) = app
            .db
            .write(move |db| ledger::complete(db, &ticket, &out))
            .await
        {
            eprintln!(
                "Realtime session {} needs settlement review: {}",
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
            return Err(Error::internal());
        }
        result
    }
}

pub async fn upgrade(app: App, remote: IpAddr, mut parts: Parts) -> Result<Response> {
    let alias = only_model(parts.uri.query())?;
    let h = &parts.headers;
    if ["sec-websocket-protocol", "x-api-key", "x-goog-api-key"]
        .iter()
        .any(|name| h.contains_key(*name))
        || h.get_all("authorization").iter().count() > 1
        || h.contains_key("transfer-encoding")
        || header(h, "content-length").is_some_and(|n| n != "0")
    {
        return Err(Error::invalid(
            "仅接受 Authorization Bearer 访问密钥和标准 WebSocket 握手",
        ));
    }
    let Identity::Key(digest) = admission::identity(h, "/v1/realtime", &[])? else {
        return Err(Error::forbidden());
    };
    let headers = Headers::read(h)?;
    let max = app.cfg.limit.min(MAX_FRAME);
    let ws = WebSocketUpgrade::from_request_parts(&mut parts, &())
        .await
        .map_err(|_| Error::invalid("请使用 WebSocket 连接实时接口"))?;
    let permit = app
        .sockets
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::busy())?;
    let memory = app
        .memory
        .clone()
        .try_acquire_many_owned(8192)
        .map_err(|_| Error::busy())?;
    let mut request = Request {
        digest,
        remote,
        headers,
        alias,
        max,
    };
    request.check(&app).await?;
    Ok(ws.max_frame_size(max).max_message_size(max).read_buffer_size(16*1024).write_buffer_size(0)
        .on_upgrade(move|mut socket| async move{
            let _limits=(permit,memory);
            if let Err(e)=request.run(&app,&mut socket).await && e.code!="cancelled" {
                let _=emit(&mut socket,json!({"type":"error","error":{"type":e.code,"code":e.code,"message":e.message}}).to_string()).await;
            }
            let _=timeout(Duration::from_secs(1),socket.send(Message::Close(None))).await;
        }))
}

fn timed_out() -> Error {
    Error::new(504, "timeout", "等待实时线路超时")
}
fn cancelled() -> Error {
    Error::new(499, "cancelled", "客户端已断开")
}
async fn emit(socket: &mut WebSocket, value: String) -> Result<()> {
    timeout(SEND, socket.send(Message::Text(value.into())))
        .await
        .map_err(|_| cancelled())?
        .map_err(|_| cancelled())
}
async fn verify(app: &App, plan: &Arc<Plan>, index: usize) -> Result<()> {
    let p = plan.clone();
    app.db.call(move |db| p.recheck(db, index)).await
}

// Only the opening handshake may be retried. A lease is kept until the entire
// conversation closes so channel and project concurrency limits agree.
async fn connect(
    app: &App,
    p: &Arc<Plan>,
    max: usize,
    out: &mut Outcome,
    session: &mut Session,
) -> Result<(Lease, Remote, String)> {
    let mut tried = HashSet::new();
    let attempts = p.model["attempts"].as_u64().unwrap_or(1).clamp(1, 8);
    let mut previous = None;
    for _ in 0..attempts {
        let lease = match app.routes.acquire(&p.query(&tried)) {
            Ok(lease) => lease,
            Err(e) => return Err(previous.unwrap_or(e)),
        };
        let lane = &p.lanes[lease.index];
        verify(app, p, lease.index).await?;
        let start = Instant::now();
        let result = timeout(Duration::from_secs(lane.timeout.clamp(2, 15)), async {
            let mut peer = Remote::connect(app, lane, max).await?;
            let message = peer.read().await?.ok_or_else(crate::adapter::invalid)?;
            let first = session
                .server(&message, &p.request.alias, true)?
                .ok_or_else(crate::adapter::invalid)?;
            Ok::<_, Error>((peer, first))
        })
        .await
        .unwrap_or_else(|_| Err(timed_out()));
        let elapsed = start.elapsed().as_millis() as i64;
        let ready = result.is_ok();
        let sample = Sample {
            at: now(),
            success: ready,
            latency: elapsed,
            first: ready.then_some(elapsed),
            ..Default::default()
        };
        lease.report(sample);
        out.trail.push(json!({"channel":lane.id,"provider":lane.provider,"upstream":lane.remote,"version":lane.version,
          "reason":lease.reason,"policy":p.policy,"sent":true,"status":if ready {"ok"}else{"failed"},
          "elapsed":elapsed,"ttft":ready.then_some(elapsed),"error":result.as_ref().err().map(|e|e.code),
          "code":result.as_ref().err().map_or(101,|e|e.status.as_u16())}));
        out.channel = Some(lane.id.clone());
        out.upstream = Some(lane.remote.clone());
        out.provider = Some(lane.provider.clone());
        match result {
            Ok((peer, first)) => {
                out.wholesale = lane.cost.clone();
                return Ok((lease, peer, first));
            }
            Err(e) if e.status.is_server_error() || e.status.as_u16() == 429 => {
                tried.insert(lane.id.clone());
                previous = Some(e);
            }
            Err(e) => return Err(e),
        }
    }
    Err(previous.unwrap_or_else(Error::internal))
}

async fn relay(
    app: &App,
    p: &Arc<Plan>,
    socket: &mut WebSocket,
    max: usize,
    out: &mut Outcome,
) -> Result<()> {
    let mut events = Session::default();
    let (lease, mut peer, first) = timeout(IDLE, connect(app, p, max, out, &mut events))
        .await
        .map_err(|_| timed_out())??;
    verify(app, p, lease.index).await?;
    emit(socket, first).await?;
    // The sale unit is one session. Once it is usable, closing the socket
    // (including an abrupt close) must not turn the purchase into a refund.
    out.delivered = true;
    let result = timeout(
        LIFETIME,
        pump(app, p, lease.index, socket, &mut peer, &mut events),
    )
    .await
    .unwrap_or_else(|_| Err(events::limit()));
    let _ = timeout(Duration::from_secs(1), peer.close()).await;
    out.usage = events.totals();
    if let Some(last) = out.trail.last_mut() {
        last["responses"] = json!(events.replies);
        last["missingUsage"] = json!(events.missing);
    }
    result
}

async fn pump(
    app: &App,
    p: &Arc<Plan>,
    index: usize,
    socket: &mut WebSocket,
    peer: &mut Remote,
    events: &mut Session,
) -> Result<()> {
    let alias = &p.request.alias;
    let mut next = Instant::now() + VERIFY;
    let mut idle = Instant::now() + IDLE;
    loop {
        tokio::select! {
            _=sleep_until(next)=>{
                verify(app,p,index).await?;
                next=Instant::now()+VERIFY;
            }
            _=sleep_until(idle)=>return Err(Error::new(408,"idle_timeout","实时连接空闲已达 30 秒")),
            packet=socket.recv()=>match packet{
                Some(Ok(Message::Text(data)))=>{
                    let text=events.client(data.as_str(),alias)?;
                    timeout(SEND,peer.send(text)).await.map_err(|_|timed_out())??;
                    idle=Instant::now()+IDLE;
                }
                Some(Ok(Message::Ping(_)|Message::Pong(_)))=>{},
                Some(Ok(Message::Close(_)))|None=>return Ok(()),
                Some(Ok(Message::Binary(_)))=>return Err(Error::invalid("请使用 JSON 文本帧和 Base64 音频")),
                Some(Err(_))=>return Err(cancelled()),
            },
            packet=peer.read()=>{
                let Some(data)=packet? else {return Ok(());};
                if let Some(text)=events.server(&data,alias,false)?{
                    emit(socket,text).await?;
                    idle=Instant::now()+IDLE;
                    if events.replies>=events::REPLIES{return Ok(());}
                }
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_url_credentials_or_duplicate_parameters() {
        for arg in [
            "",
            "model=m&model=n",
            "model=m&api_key=key",
            "voice=x",
            "model=../x",
        ] {
            assert!(only_model(Some(arg)).is_err());
        }
        assert_eq!(
            only_model(Some("model=vendor%2Fvoice")).unwrap(),
            "vendor/voice"
        );
    }
}
