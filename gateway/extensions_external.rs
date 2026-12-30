//! Translate only a bounded, explicit Chat Completions subset. Production
//! requests, dry runs, application probes and stream handling share this code.
use crate::{
    adapter::{endpoint, invalid, transport},
    bridge::{self, Mode},
    crypto::id,
    db::now,
    error::{Error, Result},
    money::Usage,
    network::Network,
    request::Input,
    routing::Lane,
    stream::{Frame, Frames},
};
use reqwest::{RequestBuilder, Response};
use serde_json::{Value as V, json};
use std::{borrow::Cow, collections::VecDeque, time::Duration};

#[path = "extensions_app_api.rs"]
mod apps;
#[path = "extensions_bedrock.rs"]
mod bedrock;

fn unsupported() -> Error {
    Error::new(
        400,
        "unsupported_conversion",
        "此渠道无法完整转换请求。请检查消息角色、附件、工具和采样参数，或换用原生模型。",
    )
}
fn accept(b: &V, allowed: &[&str]) -> Result<()> {
    if b.as_object().is_none_or(|o| {
        o.iter()
            .any(|(k, v)| !v.is_null() && !allowed.contains(&k.as_str()))
    }) {
        return Err(unsupported());
    }
    Ok(())
}
fn payload(l: &Lane, r: &Input, send: bool) -> Result<V> {
    if !r.files.is_empty()
        || r.counting
        || l.provider != "openai"
        || l.dialect != "chat"
        || r.chain.remote.is_some()
        || r.chain.handle.is_some()
    {
        return Err(unsupported());
    }
    endpoint::validate_lane(&l.profile, "chat", &l.remote)?;
    let chat = match (r.endpoint.as_str(), bridge::mode(r, l)) {
        ("chat", Mode::Native) => Cow::Borrowed(&r.body),
        ("responses", Mode::ToChat) => Cow::Owned(bridge::from_responses(r)?),
        ("messages", Mode::MessagesViaChat) => Cow::Owned(crate::messages::from_messages(r)?),
        _ => return Err(unsupported()),
    };
    if !chat["stream_options"].is_null() {
        accept(&chat["stream_options"], &["include_usage"])?
    }
    if l.profile == "bedrock" {
        bedrock::converse(&chat, r.output)
    } else {
        let user = if send {
            id("niceapi")
        } else {
            "niceapi_preview".into()
        };
        apps::chat(&chat, &l.profile, &l.remote, &user)
    }
}
pub(crate) fn check(l: &Lane, r: &Input) -> Result<()> {
    if endpoint::via_chat(&l.profile) {
        payload(l, r, false).map(drop)
    } else if endpoint::vertex(&l.profile) {
        endpoint::vertex::check(r)
    } else {
        Ok(())
    }
}
pub(super) fn build(net: &Network, l: &Lane, r: &Input) -> Result<RequestBuilder> {
    let ep = endpoint::Endpoint::bind(net, &l.provider, &l.base, &l.profile, &l.quota_project)?;
    let b = payload(l, r, true)?;
    let path = match l.profile.as_str() {
        "dify" => "/chat-messages".into(),
        "coze" => "/chat".into(),
        "bedrock" => format!(
            "/model/{}/{}",
            l.remote.replace(':', "%3A"),
            if r.stream {
                "converse-stream"
            } else {
                "converse"
            }
        ),
        _ => return Err(unsupported()),
    };
    let client = net.client(&l.base)?;
    // A trusted-origin override only applies to a self-hosted Dify instance.
    let client = if l.profile == "dify" {
        client
    } else {
        net.public_client()
    };
    let req = client
        .post(format!("{}{path}", l.base))
        .timeout(Duration::from_secs(l.timeout))
        .json(&b);
    ep.authorize(req, &l.key)
}
fn completed(uid: &str, message: V, stop: &str, usage: Option<Usage>) -> V {
    json!({"id":format!("chatcmpl-{uid}"),"created":now()/1000,"object":"chat.completion","model":"niceapi",
        "choices":[{"index":0,"message":message,"finish_reason":stop}],"usage":usage.map(bridge::chat_usage)})
}
pub(super) async fn read(mut response: Response, l: &Lane, uid: &str) -> Result<V> {
    if l.profile == "bedrock" {
        let data = crate::adapter::limited(response, 12 << 20).await?;
        let b: V = serde_json::from_slice(&data).map_err(|_| invalid())?;
        return bedrock::completion(&b, uid);
    }
    // A non-stream Coze chat otherwise needs server-side history, polling
    // and extra credential-bearing queries. Drain the same isolated SSE
    // conversation and expose one final Chat message for blocking clients.
    let mut frames = Wire::new(&response, l, uid)?;
    let mut text = String::new();
    let mut usage = None;
    loop {
        let chunk = response.chunk().await.map_err(transport)?;
        let eof = chunk.is_none();
        if let Some(data) = chunk {
            frames.append(&data)?
        }
        while let Some(frame) = frames.next(eof)? {
            if frame.data == "[DONE]" {
                return Ok(completed(
                    uid,
                    json!({"role":"assistant","content":text}),
                    "stop",
                    usage,
                ));
            }
            let data: V = serde_json::from_str(&frame.data).map_err(|_| invalid())?;
            if let Some(part) = data["choices"][0]["delta"]["content"].as_str() {
                if text.len() + part.len() > 8 << 20 {
                    return Err(invalid());
                }
                text.push_str(part)
            }
            if data["usage"].is_object() {
                usage = Usage::read_from("openai", &data["usage"])
            }
        }
        if eof {
            return Err(invalid());
        }
    }
}

struct Output {
    uid: String,
    created: i64,
    started: bool,
    done: bool,
    pending: VecDeque<Frame>,
}
impl Output {
    fn push(&mut self, choices: V, usage: Option<Usage>) {
        let mut obj = json!({"id":self.uid,"object":"chat.completion.chunk","created":self.created,"model":"niceapi","choices":choices});
        if let Some(used) = usage {
            obj["usage"] = bridge::chat_usage(used)
        }
        self.pending.push_back(Frame {
            event: String::new(),
            data: obj.to_string(),
        })
    }
    fn delta(&mut self, mut content: V) {
        if !self.started {
            content["role"] = json!("assistant");
            self.started = true;
        }
        self.push(
            json!([{"index":0,"delta":content,"finish_reason":null}]),
            None,
        )
    }
    fn finish(&mut self, reason: &str, usage: Option<Usage>) {
        self.push(json!([{"index":0,"delta":{},"finish_reason":reason}]), None);
        if usage.is_some() {
            self.push(json!([]), usage)
        }
        self.pending.push_back(Frame {
            event: String::new(),
            data: "[DONE]".into(),
        });
        self.done = true;
    }
}
enum InputStream {
    Bedrock(bedrock::Events),
    App(apps::Events),
}
struct Translation {
    input: InputStream,
    output: Output,
}
pub(crate) struct Wire {
    sse: Frames,
    custom: Option<Box<Translation>>,
}
impl Wire {
    pub(crate) fn new(response: &Response, l: &Lane, uid: &str) -> Result<Self> {
        let mime = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .unwrap_or("")
            .trim();
        Self::start(mime, &l.profile, uid)
    }
    fn start(mime: &str, profile: &str, uid: &str) -> Result<Self> {
        let kind = if profile == "bedrock" {
            "application/vnd.amazon.eventstream"
        } else {
            "text/event-stream"
        };
        if !mime.eq_ignore_ascii_case(kind) {
            return Err(invalid());
        }
        let input = match profile {
            "bedrock" => Some(InputStream::Bedrock(Default::default())),
            "dify" | "coze" => Some(InputStream::App(apps::Events::new(profile))),
            _ => None,
        };
        Ok(Self {
            sse: Frames::default(),
            custom: input.map(|input| {
                Box::new(Translation {
                    input,
                    output: Output {
                        uid: format!("chatcmpl-{uid}"),
                        created: now() / 1000,
                        started: false,
                        done: false,
                        pending: Default::default(),
                    },
                })
            }),
        })
    }
    pub(crate) fn append(&mut self, bytes: &[u8]) -> Result<()> {
        if let Some(c) = self.custom.as_mut()
            && let InputStream::Bedrock(b) = &mut c.input
        {
            return b.append(bytes);
        }
        self.sse.append(bytes)
    }
    pub(crate) fn next(&mut self, eof: bool) -> Result<Option<Frame>> {
        let Some(d) = self.custom.as_mut() else {
            return self.sse.next(eof);
        };
        loop {
            if let Some(frame) = d.output.pending.pop_front() {
                return Ok(Some(frame));
            }
            if d.output.done {
                return Ok(None);
            }
            match &mut d.input {
                InputStream::Bedrock(b) => {
                    if !b.next(eof, &mut d.output)? {
                        return Ok(None);
                    }
                }
                InputStream::App(a) => {
                    let Some(frame) = self.sse.next(eof)? else {
                        return Ok(None);
                    };
                    a.process(frame, &mut d.output)?
                }
            }
        }
    }
}
