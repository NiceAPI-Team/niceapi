use crate::{
    auth::{self, Auth},
    config::Config,
    crypto::same,
    db::{Db, Store},
    error::{Error, Result},
    network::{Network, header, remote},
    routing::Routes,
};
use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{ConnectInfo, State},
    http::{HeaderMap, HeaderValue, Method, Request},
    response::{IntoResponse, Response},
};
use serde_json::{Value as V, json};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, sync::Semaphore};
pub type App = Arc<Server>;
pub type Query = HashMap<String, String>;
pub struct Server {
    pub epay: Option<crate::finance::epay::Payment>,
    pub relay_only: bool,
    #[cfg(feature = "sql-store")]
    shared: bool,
    pub destination: Option<crate::notify::Destination>,
    pub delivery: tokio::sync::Notify,
    pub alerts: crate::alerts::Scan,
    pub checkout: Option<crate::checkout::Payment>,
    pub creem: Option<crate::finance::creem::Payment>,
    pub batches: tokio::sync::Notify,
    pub jobs: tokio::sync::Notify,
    pub status: crate::status::Cache,
    pub quotes: crate::quotes::Cache,
    pub key_usage: crate::key_usage::Limiter,
    pub db: Db,
    pub auth: Auth,
    pub cfg: Config,
    pub routes: Arc<Routes>,
    pub net: Network,
    pub memory: Arc<Semaphore>,
    pub sockets: Arc<Semaphore>,
}
impl Server {
    pub fn create(cfg: Config, store: Store) -> anyhow::Result<App> {
        let checkout = crate::checkout::Payment::configure(&cfg)?;
        let creem = crate::finance::creem::Payment::configure(&cfg)?;
        let destination = crate::notify::Destination::configure(&cfg)?;
        #[cfg(feature = "sql-store")]
        let (shared, relay_only) = (
            store.cluster.is_some(),
            store.cluster.as_ref().is_some_and(|v| v.relay),
        );
        #[cfg(not(feature = "sql-store"))]
        let relay_only = false;
        let routes = Arc::new(Routes::restore(&store)?);
        let net = Network::new(&cfg.allow, cfg.demo)?;
        let epay = crate::finance::epay::Payment::configure(&cfg, &net)?;
        let db = Db::start(store)?;
        Ok(Arc::new(Self {
            alerts: Default::default(),
            delivery: Default::default(),
            destination,
            checkout,
            epay,
            relay_only,
            #[cfg(feature = "sql-store")]
            shared,
            creem,
            batches: Default::default(),
            jobs: Default::default(),
            status: Default::default(),
            quotes: Default::default(),
            key_usage: Default::default(),
            db,
            cfg,
            auth: Auth::new(),
            routes,
            net,
            memory: Arc::new(Semaphore::new(128 * 1024)),
            sockets: Arc::new(Semaphore::new(32)),
        }))
    }
}
pub async fn listen(listener: TcpListener, app: App) -> anyhow::Result<()> {
    let router = Router::new().fallback(dispatch).with_state(app.clone());
    #[cfg(feature = "sql-store")]
    let heartbeat = app.shared.then(|| {
        let worker = app.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                if worker.db.call(|_| Ok(())).await.is_err() {
                    eprintln!("数据库租约续期失败，暂停未确认的写入");
                }
            }
        })
    });
    let background = if !app.relay_only {
        let init = app.clone();
        app.db
            .write(move |db| crate::notify::reset(db, init.destination.as_ref()))
            .await?;
        let worker = app.clone();
        let service = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(20)).await;
                if let Err(e) = crate::inventory::due(&worker).await {
                    eprintln!("catalog refresh: {}", e.code)
                }
                if let Err(e) = crate::status::external::due(&worker).await {
                    eprintln!("external status: {}", e.code)
                }
            }
        });
        let worker = app.clone();
        let monitor = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(10)).await;
                if let Err(e) = crate::monitor::due(&worker).await {
                    eprintln!("probe: {}", e.code)
                }
                if let Err(e) = crate::extensions::balances::due(&worker).await {
                    eprintln!("balance: {}", e.code)
                }
            }
        });
        let alerts = tokio::spawn(crate::alerts::run(app.clone()));
        let delivery = tokio::spawn(crate::notify::run(app.clone()));
        let batches = tokio::spawn(crate::batch_worker::run(app.clone()));
        let jobs = tokio::spawn(crate::jobs::run(app.clone()));
        Some((service, monitor, jobs, batches, alerts, delivery))
    } else {
        None
    };
    let shutdown = async {
        #[cfg(unix)]
        {
            if let Ok(mut terminate) =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            {
                tokio::select! {_=terminate.recv()=>{},_=tokio::signal::ctrl_c()=>{}}
                return;
            }
        }
        let _ = tokio::signal::ctrl_c().await;
    };
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown)
    .await?;
    #[cfg(feature = "sql-store")]
    if let Some(h) = heartbeat {
        h.abort();
    }
    if let Some((service, monitor, jobs, batches, alerts, delivery)) = background {
        service.abort();
        monitor.abort();
        jobs.abort();
        batches.abort();
        alerts.abort();
        delivery.abort();
    }
    app.db.close().await?;
    Ok(())
}
fn check_site(app: &App, headers: &HeaderMap, navigation: bool) -> Result<()> {
    let host = header(headers, "host").unwrap_or("").to_ascii_lowercase();
    let expected = if let Some(origin) = &app.cfg.origin {
        if origin.split_once("://").map(|(_, v)| v) != Some(host.as_str()) {
            return Err(Error::new(421, "bad_host", "请使用配置的站点地址"));
        }
        origin.clone()
    } else {
        let a = host
            .parse::<axum::http::uri::Authority>()
            .map_err(|_| Error::new(421, "bad_host", "无效的主机名"))?;
        if host.contains('@') || !matches!(a.host(), "localhost" | "127.0.0.1" | "[::1]") {
            return Err(Error::new(421, "bad_host", "外部访问需要设置站点地址"));
        }
        format!("http://{host}")
    };
    if navigation && header(headers, "sec-fetch-mode") == Some("navigate") {
        return Ok(());
    }
    if header(headers, "origin").is_some_and(|x| x != expected)
        || header(headers, "sec-fetch-site") == Some("cross-site")
    {
        return Err(Error::new(403, "bad_origin", "不接受跨站访问"));
    }
    Ok(())
}
async fn dispatch(
    State(app): State<App>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request<Body>,
) -> Response {
    let mut result = match handle(app, peer.ip(), req).await {
        Ok(v) => v,
        Err(e) => e.into_response(),
    };
    let h = result.headers_mut();
    if !h.contains_key("x-request-id")
        && let Ok(trace) = HeaderValue::from_str(&crate::crypto::id("trace"))
    {
        h.insert("x-request-id", trace);
    }
    for (k, v) in [
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("x-frame-options", "DENY"),
        ("cross-origin-resource-policy", "same-origin"),
        (
            "permissions-policy",
            "camera=(), microphone=(), geolocation=()",
        ),
        (
            "content-security-policy",
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
        ),
    ] {
        h.insert(k, HeaderValue::from_static(v));
    }
    if !h.contains_key("cache-control") {
        h.insert("cache-control", HeaderValue::from_static("no-store"));
    }
    result
}
pub fn json_body(body: &[u8]) -> Result<V> {
    let value: V = serde_json::from_slice(body)
        .map_err(|_| Error::new(400, "invalid_json", "请求需要有效的 JSON 对象"))?;
    if !value.is_object() {
        return Err(Error::invalid("请求顶层需要 JSON 对象"));
    }
    Ok(value)
}
async fn handle(app: App, peer: IpAddr, req: Request<Body>) -> Result<Response> {
    let (parts, body) = req.into_parts();
    let h = &parts.headers;
    let path = parts.uri.path();
    let read = matches!(parts.method, Method::GET | Method::HEAD);
    let batch = crate::batches::matches(path);
    let library = path == "/v1/vector_stores" || path.starts_with("/v1/vector_stores/");
    let deleting = parts.method == Method::DELETE && (path.starts_with("/v1/files/") || library);
    if !read && !deleting && parts.method != Method::POST {
        return Err(Error::new(
            405,
            "method_not_allowed",
            "此处仅支持 GET 和 POST",
        ));
    }
    if h.len() > 80 {
        return Err(Error::new(431, "too_many_headers", "请求头过多"));
    }
    if path == "/healthz" && read {
        app.db.call(|db| db.scalar("SELECT 1", [])).await?;
        return Ok(
            Json(json!({"ok":true,"engine":"rust","version":env!("CARGO_PKG_VERSION")}))
                .into_response(),
        );
    }
    if path == "/metrics" && read {
        let key = app.cfg.metrics.as_deref().ok_or_else(Error::missing)?;
        if !same(
            header(h, "authorization").unwrap_or(""),
            &format!("Bearer {key}"),
        ) {
            return Err(Error::new(401, "invalid_api_key", "指标访问令牌无效"));
        }
        let a = app.clone();
        return app
            .db
            .call(move |db| crate::operations::metrics(db, &a))
            .await;
    }
    if app.relay_only
        && !path.starts_with("/v1/")
        && !path.starts_with("/v1beta/")
        && !path.starts_with("/mj/")
        && path != "/openapi.json"
    {
        return Err(Error::missing());
    }
    if path == "/webhooks/epay" {
        if parts.method != Method::GET || app.epay.is_none() {
            return Err(Error::missing());
        }
        return crate::finance::epay::notify(&app, parts.uri.query().unwrap_or("")).await;
    }
    check_site(
        &app,
        h,
        read && !path.starts_with("/api/") && !path.starts_with("/v1"),
    )?;
    if read && let Some(tail) = path.strip_prefix("/payments/epay/") {
        return crate::finance::epay::back(tail);
    }
    if read && path == "/openapi.json" {
        return Ok((
            [("content-type", "application/json; charset=utf-8")],
            include_str!("openapi.json"),
        )
            .into_response());
    }
    if read && matches!(path, "/status" | "/status.json" | "/status.atom") {
        let origin = app
            .cfg
            .origin
            .clone()
            .unwrap_or_else(|| format!("http://{}", header(h, "host").unwrap_or("localhost")));
        return crate::status::serve(&app, path, &origin).await;
    }
    let remote = remote(peer, h, &app.cfg.trusted)?;
    if parts.uri.to_string().len() > 8192 {
        return Err(Error::invalid("路径过长"));
    }
    if crate::key_usage::matches(path) {
        return crate::key_usage::handle(&app, remote, &parts).await;
    }
    let q: Query = url::form_urlencoded::parse(parts.uri.query().unwrap_or("").as_bytes())
        .into_owned()
        .collect();
    if parts.method == Method::GET && path == "/auth/github/callback" {
        return crate::auth::github_callback(&app, remote, h, q).await;
    }
    if parts.method == Method::GET
        && let Some(provider) = path
            .strip_prefix("/auth/oauth/")
            .and_then(|p| p.strip_suffix("/callback"))
        && !provider.contains('/')
        && !provider.is_empty()
    {
        return crate::auth::oauth_callback(&app, remote, h, provider, q).await;
    }
    if parts.method == Method::GET && path == "/v1/realtime" {
        return crate::realtime::upgrade(app, remote, parts).await;
    }
    if parts.method == Method::GET && path == "/v1/responses" && h.contains_key("upgrade") {
        return crate::socket::upgrade(app, remote, parts).await;
    }
    let video = crate::video::suffix(path).is_some();
    let webhook = matches!(path, "/webhooks/stripe" | "/webhooks/creem");
    if webhook
        && (parts.method != Method::POST
            || if path == "/webhooks/creem" {
                app.creem.is_none()
            } else {
                app.checkout.is_none()
            })
    {
        return Err(Error::missing());
    }
    let max = if library {
        32 * 1024
    } else if webhook {
        512 * 1024
    } else if batch {
        app.cfg
            .limit
            .min(crate::batch_store::FILE_LIMIT + 16 * 1024)
    } else if path.starts_with("/api/") && !video && path != "/api/play" {
        app.cfg.limit.min(2 * 1024 * 1024)
    } else {
        app.cfg.limit
    };
    let size = header(h, "content-length")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(max);
    if size > max {
        return Err(Error::new(413, "body_too_large", "请求体超过上限"));
    }
    if header(h, "content-encoding").is_some_and(|x| x != "identity") {
        return Err(Error::new(415, "invalid_encoding", "请勿压缩请求体"));
    }
    if path.starts_with("/api/") && !video && !read && header(h, "x-niceapi") != Some("1") {
        return Err(Error::new(403, "bad_origin", "缺少 X-NiceAPI 请求头"));
    }
    let _memory = app
        .memory
        .clone()
        .try_acquire_many_owned(if read {
            1
        } else {
            size.div_ceil(1024).max(1) as u32
        })
        .map_err(|_| Error::busy())?;
    let bytes = if read {
        bytes::Bytes::new()
    } else {
        tokio::time::timeout(Duration::from_secs(40), to_bytes(body, max))
            .await
            .map_err(|_| Error::new(408, "read_timeout", "请求读取超时"))?
            .map_err(|_| Error::new(413, "body_too_large", "请求体过大或中断"))?
    };
    if path == "/webhooks/creem" {
        return crate::finance::creem::notify(
            &app,
            header(h, "creem-signature").unwrap_or(""),
            bytes,
        )
        .await;
    }
    if webhook {
        return crate::checkout::notify(&app, header(h, "stripe-signature").unwrap_or(""), bytes)
            .await;
    }
    if library {
        return crate::library::handle(&app, remote, h, path, q, bytes, parts.method).await;
    }
    if batch {
        return crate::batches::handle(&app, remote, h, path, q, bytes, parts.method).await;
    }
    if video
        || path.starts_with("/mj/")
        || path.starts_with("/v1/")
        || path.starts_with("/v1beta/")
        || path.starts_with("/v1beta1/")
        || matches!(path, "/api/play" | "/api/play/estimate")
    {
        return crate::relay::handle(&app, remote, h, path, q, bytes, read).await;
    }
    if let Some(p) = path.strip_prefix("/api/") {
        if let Some(action) = p.strip_prefix("management/v1/") {
            return crate::auth::automation_read(&app, h, action, q, read).await;
        }
        if read && p == "session" {
            let hash = auth::cookie(h);
            let demo = app.cfg.demo;
            return Ok(Json(
                app.db
                    .call(move |db| auth::who(db, auth::session(db, &hash)?.as_ref(), demo))
                    .await?,
            )
            .into_response());
        }
        let d = if read { V::Null } else { json_body(&bytes)? };
        if p.starts_with("identity/") {
            return crate::auth::identity(&app, remote, h, p, d, read).await;
        }
        if !read {
            if matches!(p, "login" | "setup" | "demo" | "join" | "enroll") {
                return auth::signin(&app, remote, h, p, d).await;
            }
            if matches!(p, "logout" | "password" | "users")
                || p.starts_with("users/")
                || p.starts_with("security/")
            {
                return auth::account(&app, h, p, d, remote).await;
            }
        }
        return crate::api::handle(&app, h, p, q, d, read).await;
    }
    if read {
        return crate::web::render(path, h);
    }
    Err(Error::missing())
}
