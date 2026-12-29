//! Realtime uses the same outbound address policy as inference, with an
//! HTTP/1.1-only TLS client. Never forward the downstream request or headers.
use crate::{
    adapter,
    error::{Error, Result},
    network::Network,
    routing::Lane,
    server::App,
};
use axum::http::{HeaderMap, StatusCode, Version};
use futures_util::{SinkExt, StreamExt};
use reqwest::{RequestBuilder, Upgraded};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{
        Error as WsError, Message,
        handshake::{client::generate_key, derive_accept_key},
        protocol::{Role, WebSocketConfig},
    },
};

pub(super) struct Remote {
    stream: WebSocketStream<Upgraded>,
    max: usize,
    ended: bool,
}

fn bad_upgrade() -> Error {
    Error::new(502, "realtime_handshake", "上游未完成实时连接握手")
}

fn bad_frame() -> Error {
    Error::new(502, "realtime_frame", "上游实时消息格式或大小不符")
}

fn stream_error(error: WsError) -> Error {
    match error {
        WsError::Io(_) | WsError::ConnectionClosed | WsError::AlreadyClosed => {
            Error::new(502, "realtime_transport", "上游实时连接中断")
        }
        _ => bad_frame(),
    }
}

fn request(net: &Network, lane: &Lane) -> Result<(RequestBuilder, String)> {
    // A missing dialect is the historical spelling of "native".
    if lane.provider != "openai"
        || !lane.profile.is_empty()
        || !lane.quota_project.is_empty()
        || !matches!(lane.dialect.as_str(), "" | "native")
        || lane.remote.is_empty()
        || lane.remote.chars().any(char::is_control)
        || lane.key.is_empty()
        || !lane.key.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(Error::new(
            400,
            "realtime_unsupported",
            "实时连接需要带密钥的原生 OpenAI 线路",
        ));
    }
    let client = net.upgrade_client(&lane.base)?;
    let nonce = generate_key();
    let expected = derive_accept_key(nonce.as_bytes());
    let req = client
        .get(format!("{}/realtime", lane.base.trim_end_matches('/')))
        .query(&[("model", lane.remote.as_str())])
        .version(Version::HTTP_11)
        .bearer_auth(lane.key.as_str())
        .header("connection", "Upgrade")
        .header("upgrade", "websocket")
        .header("sec-websocket-key", nonce)
        .header("sec-websocket-version", "13");
    Ok((req, expected))
}

fn valid(headers: &HeaderMap, expected: &str) -> bool {
    // Never silently choose one of several Accept or protocol fields.
    let one = |name: &'static str| {
        let value = headers.get(name)?.to_str().ok()?;
        (headers.get_all(name).iter().count() == 1).then_some(value)
    };
    !headers.contains_key("sec-websocket-extensions")
        && !headers.contains_key("sec-websocket-protocol")
        && !headers.contains_key("transfer-encoding")
        && (!headers.contains_key("content-length") || one("content-length") == Some("0"))
        && one("upgrade").is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
        && one("sec-websocket-accept") == Some(expected)
        && one("connection").is_some_and(|v| {
            let mut found = false;
            for token in v.split(',').map(str::trim) {
                if token.eq_ignore_ascii_case("upgrade") && !found {
                    found = true;
                } else if !token.eq_ignore_ascii_case("keep-alive") {
                    return false;
                }
            }
            found
        })
}

impl Remote {
    pub(super) async fn connect(app: &App, lane: &Lane, max: usize) -> Result<Self> {
        Self::open(&app.net, lane, max).await
    }

    async fn open(net: &Network, lane: &Lane, max: usize) -> Result<Self> {
        if max == 0 {
            return Err(Error::internal());
        }
        let (req, expected) = request(net, lane)?;
        let reply = req.send().await.map_err(adapter::transport)?;
        if reply.status() != StatusCode::SWITCHING_PROTOCOLS {
            return Err(
                if reply.status().is_client_error() || reply.status().is_server_error() {
                    adapter::status(reply.status().as_u16())
                } else {
                    bad_upgrade()
                },
            );
        }
        if reply.version() != Version::HTTP_11 || !valid(reply.headers(), &expected) {
            return Err(bad_upgrade());
        }
        // reqwest's Upgraded preserves response bytes already read alongside
        // the 101. Tungstenite takes care of client masking and fragmentation.
        let upgraded = reply.upgrade().await.map_err(|_| bad_upgrade())?;
        let cfg = WebSocketConfig::default()
            .read_buffer_size(max.clamp(1024, 16384))
            .write_buffer_size(0)
            .max_write_buffer_size(max.saturating_add(512))
            .max_frame_size(Some(max))
            .max_message_size(Some(max));
        let stream = WebSocketStream::from_raw_socket(upgraded, Role::Client, Some(cfg)).await;
        Ok(Self {
            stream,
            max,
            ended: false,
        })
    }

    pub(super) async fn send(&mut self, json: String) -> Result<()> {
        if json.len() > self.max {
            return Err(Error::new(
                413,
                "realtime_event_too_large",
                "实时消息超过大小限制",
            ));
        }
        if self.ended {
            return Err(Error::new(502, "realtime_closed", "上游实时连接已关闭"));
        }
        self.stream
            .send(Message::Text(json.into()))
            .await
            .map_err(stream_error)
    }

    pub(super) async fn read(&mut self) -> Result<Option<String>> {
        // Only await next(). Partial frames and auto-pongs stay in the socket,
        // including when the caller drops this future in tokio::select!.
        while !self.ended {
            match self.stream.next().await.transpose().map_err(stream_error)? {
                Some(Message::Text(text)) => return Ok(Some(text.to_string())),
                Some(Message::Ping(_) | Message::Pong(_)) => continue,
                Some(Message::Close(_)) | None => self.ended = true,
                _ => return Err(bad_frame()),
            }
        }
        Ok(None)
    }

    pub(super) async fn close(&mut self) {
        if self.ended {
            // A peer-initiated close already has a reply queued by tungstenite.
            let _ = self.stream.flush().await;
        } else {
            self.ended = true;
            let _ = self.stream.close(None).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::AsyncWriteExt,
        net::TcpListener,
        time::{Duration, timeout},
    };
    use tokio_tungstenite::{
        accept_hdr_async,
        tungstenite::handshake::server::{Request, Response},
    };
    use zeroize::Zeroizing;

    fn lane(base: String) -> Lane {
        Lane {
            id: "ch_fixture".into(),
            name: "Fixture".into(),
            provider: "openai".into(),
            profile: String::new(),
            quota_project: String::new(),
            base,
            key: Zeroizing::new("fixture-only".into()),
            remote: "audio".into(),
            dialect: String::new(),
            cost: None,
            timeout: 4,
            version: 1,
            parallel: 2,
            rpm: 0,
            tpm: 0,
            weight: 1,
            priority: 1,
            constraints: serde_json::Value::Null,
        }
    }

    #[test]
    fn handshake_requires_one_matching_challenge_and_no_extras() {
        let mut h = HeaderMap::new();
        h.insert("connection", "keep-alive, uPgrade".parse().unwrap());
        h.insert("upgrade", "WebSocket".parse().unwrap());
        h.insert("sec-websocket-accept", "challenge".parse().unwrap());
        assert!(valid(&h, "challenge"));
        assert!(!valid(&h, "wrong"));
        for name in ["upgrade", "connection", "sec-websocket-accept"] {
            let mut v = h.clone();
            v.append(name, h[name].clone());
            assert!(!valid(&v, "challenge"));
            v.remove(name);
            assert!(!valid(&v, "challenge"));
        }
        for (key, value) in [
            ("sec-websocket-protocol", "unnegotiated"),
            ("sec-websocket-extensions", "permessage-deflate"),
            ("connection", "not-an-upgrade"),
            ("connection", "close, Upgrade"),
            ("upgrade", "h2c"),
            ("transfer-encoding", "chunked"),
            ("content-length", "10"),
        ] {
            let mut v = h.clone();
            v.insert(key, value.parse().unwrap());
            assert!(!valid(&v, "challenge"));
        }
    }

    #[test]
    fn realtime_request_has_no_caller_headers_and_only_one_model() {
        let net = Network::new("", false).unwrap();
        let mut l = lane("https://api.example.org/v1".into());
        l.remote = "vendor/audio+v2&unexpected=1".into();
        let (first, expected) = request(&net, &l).unwrap();
        let (second, next) = request(&net, &l).unwrap();
        let req = first.build().unwrap();
        let h = req.headers();
        assert_eq!(req.method(), "GET");
        assert_eq!(req.version(), Version::HTTP_11);
        assert_eq!(req.url().path(), "/v1/realtime");
        assert_eq!(req.url().query_pairs().count(), 1);
        assert_eq!(req.url().query_pairs().next().unwrap().1, l.remote);
        assert_eq!(h["authorization"], "Bearer fixture-only");
        assert!(h["authorization"].is_sensitive());
        assert_eq!(
            derive_accept_key(h["sec-websocket-key"].as_bytes()),
            expected
        );
        assert_ne!(expected, next);
        assert_ne!(
            h["sec-websocket-key"],
            second.build().unwrap().headers()["sec-websocket-key"]
        );
        for name in [
            "sec-websocket-protocol",
            "sec-websocket-extensions",
            "origin",
            "cookie",
            "openai-beta",
            "x-api-key",
        ] {
            assert!(!h.contains_key(name));
        }
        l.profile = "azure".into();
        assert!(request(&net, &l).is_err());
        l.profile.clear();
        l.dialect = "chat".into();
        assert!(request(&net, &l).is_err());
        l.dialect = "native".into();
        l.base = "http://127.0.0.1:7/v1".into();
        assert!(request(&net, &l).is_err());
    }

    #[tokio::test]
    async fn local_handshake_ping_cancellation_and_text_only() {
        timeout(Duration::from_secs(5), async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let l = lane(format!("{origin}/v1"));
            let net = Network::new(&origin, false).unwrap();
            let (peer, client) = tokio::join!(
                async {
                    let (tcp, _) = listener.accept().await.unwrap();
                    accept_hdr_async(tcp, |r: &Request, reply: Response| {
                        assert_eq!(r.uri().path(), "/v1/realtime");
                        assert_eq!(r.uri().query(), Some("model=audio"));
                        assert_eq!(r.headers()["authorization"], "Bearer fixture-only");
                        Ok(reply)
                    })
                    .await
                    .unwrap()
                },
                Remote::open(&net, &l, 128)
            );
            let mut peer = peer;
            let mut client = client.unwrap();
            assert_eq!(
                client.send("x".repeat(129)).await.unwrap_err().code,
                "realtime_event_too_large"
            );
            client.send("{}".into()).await.unwrap();
            assert_eq!(
                peer.next().await.unwrap().unwrap(),
                Message::Text("{}".into())
            );
            peer.send(Message::Ping(vec![9].into())).await.unwrap();
            tokio::select! {
                event=client.read()=>panic!("unexpected event: {event:?}"),
                pong=peer.next()=>assert_eq!(pong.unwrap().unwrap(),Message::Pong(vec![9].into())),
            }
            // Pause mid-frame while the caller polls its downstream socket.
            peer.get_mut().write_all(b"\x81\x05he").await.unwrap();
            assert!(
                timeout(Duration::from_millis(25), client.read())
                    .await
                    .is_err()
            );
            peer.get_mut().write_all(b"llo").await.unwrap();
            assert_eq!(client.read().await.unwrap().as_deref(), Some("hello"));
            peer.send(Message::Binary(b"hidden".to_vec().into()))
                .await
                .unwrap();
            let err = client.read().await.unwrap_err();
            assert_eq!(err.code, "realtime_frame");
            assert!(!err.message.contains("hidden"));
            peer.close(None).await.unwrap();
            assert!(client.read().await.unwrap().is_none());
            client.close().await;
            assert!(matches!(peer.next().await, Some(Ok(Message::Close(_)))));
        })
        .await
        .unwrap();
    }
}
