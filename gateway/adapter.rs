use crate::{
    bridge::{self, Mode},
    error::{Error, Result},
    money::Usage,
    network::Network,
    request::Input,
    routing::Lane,
};
use axum::{
    Json,
    body::Body,
    response::{IntoResponse, Response},
};
use bytes::{Bytes, BytesMut};
use reqwest::{RequestBuilder, multipart};
use serde_json::{Value as V, json};
use std::time::Duration;

#[path = "extensions_provider.rs"]
pub mod endpoint;

#[path = "extensions_external.rs"]
pub mod external;

pub fn invalid() -> Error {
    Error::new(502, "bad_upstream", "上游响应不完整或格式不符")
}
pub fn transport(e: reqwest::Error) -> Error {
    if e.is_timeout() {
        Error::new(504, "timeout", "上游响应超时")
    } else if e.is_connect() {
        Error::new(502, "connect", "无法连接上游")
    } else {
        Error::new(502, "transport", "上游连接中断")
    }
}
pub fn status(code: u16) -> Error {
    match code {
        400 | 413 | 422 => Error::new(
            code,
            "upstream_rejected",
            "上游未接受此请求，请检查输入和参数",
        ),
        429 => Error::new(429, "upstream_limited", "上游请求过多，请稍后重试"),
        408 | 504 => Error::new(504, "timeout", "上游响应超时"),
        401 | 403 => Error::new(502, "upstream_auth", "上游认证失败，请联系管理员"),
        404 => Error::new(502, "upstream_model", "上游模型或接口不可用"),
        _ => Error::new(502, "upstream_unavailable", "上游暂时不可用"),
    }
}
pub fn authorized(client: RequestBuilder, provider: &str, key: &str) -> RequestBuilder {
    let client = if provider == "anthropic" {
        client.header("anthropic-version", "2023-06-01")
    } else {
        client
    };
    if key.is_empty() {
        return client;
    }
    match provider {
        "anthropic" => client.header("x-api-key", key),
        "gemini" => client.header("x-goog-api-key", key),
        _ => client.bearer_auth(key),
    }
}
fn vector_source(r: &Input, l: &Lane) -> Result<(String, V)> {
    let remote = &l.remote;
    let batch = r.endpoint == "batchEmbedContents"
        || r.endpoint == "embedding" && r.body["input"].is_array();
    let mut body = if r.endpoint == "embedding" {
        let val = &r.body["input"];
        let dim = r.body["dimensions"].as_i64().unwrap_or(r.vector);
        let convert = |value: &V| -> Result<V> {
            let text = value.as_str().ok_or_else(|| {
                Error::new(400, "unsupported_conversion", "Gemini 向量接口需要文本输入")
            })?;
            let mut entry =
                json!({"model":format!("models/{remote}"),"content":{"parts":[{"text":text}]}});
            if dim > 0 {
                entry["outputDimensionality"] = json!(dim)
            }
            Ok(entry)
        };
        if let Some(values) = val.as_array() {
            json!({"requests":values.iter().map(convert).collect::<Result<Vec<_>>>()?})
        } else {
            convert(val)?
        }
    } else {
        r.body.clone()
    };
    let set = |v: &mut V| -> Result<()> {
        if !v.is_object() || v["content"]["parts"].as_array().is_none_or(Vec::is_empty) {
            return Err(Error::invalid("需要向量输入内容"));
        }
        v["model"] = json!(format!("models/{remote}"));
        if r.vector > 0 {
            v["outputDimensionality"] = json!(r.vector)
        }
        Ok(())
    };
    if batch {
        let rows = body["requests"]
            .as_array_mut()
            .filter(|v| (1..=2048).contains(&v.len()))
            .ok_or_else(|| Error::invalid("请提供有效的向量列表"))?;
        for entry in rows {
            set(entry)?
        }
        if let Some(o) = body.as_object_mut() {
            o.remove("model");
        }
    } else {
        set(&mut body)?
    }
    Ok((
        if batch {
            "batchEmbedContents"
        } else {
            "embedContent"
        }
        .to_owned(),
        body,
    ))
}
/// Obtain a short-lived Google access token only for an authorized,
/// outbound call. Dry-run builders never exchange service account credentials.
pub async fn outbound(net: &Network, r: &Input, l: &Lane) -> Result<RequestBuilder> {
    if l.profile == "vertex-sa" {
        let token = endpoint::vertex::token(net, l).await?;
        return build_with(net, r, l, Some(&token));
    }
    build(net, r, l)
}

pub fn preview(net: &Network, r: &Input, l: &Lane) -> Result<RequestBuilder> {
    if l.profile == "vertex-sa" {
        endpoint::validate_key(&l.profile, &l.key)?;
        return build_with(net, r, l, Some("preview-only"));
    }
    build(net, r, l)
}

pub fn build(net: &Network, r: &Input, l: &Lane) -> Result<RequestBuilder> {
    build_with(net, r, l, None)
}

fn build_with(net: &Network, r: &Input, l: &Lane, oauth: Option<&str>) -> Result<RequestBuilder> {
    if matches!(l.profile.as_str(), "mj" | "fal-kling") {
        return crate::jobs::vendors::build(net, r, l);
    }
    if endpoint::via_chat(&l.profile) {
        return external::build(net, l, r);
    }
    if endpoint::vertex(&l.profile) {
        endpoint::vertex::check(r)?;
        endpoint::validate_lane(&l.profile, "chat", &l.remote)?;
    }
    if crate::search_tools::model(&r.endpoint).is_some() {
        return crate::search_tools::build(net, r, l);
    }
    let mode = bridge::mode(r, l);
    let client = net.client(&l.base)?;
    let endpoint =
        endpoint::Endpoint::bind(net, &l.provider, &l.base, &l.profile, &l.quota_project)?;
    endpoint.check_request(&r.body)?;
    let mut b = match mode {
        Mode::Native => r.body.clone(),
        Mode::Vector => V::Null,
        Mode::ToChat => bridge::from_responses(r)?,
        Mode::MessagesViaChat => crate::messages::from_messages(r)?,
        _ => bridge::from_chat(r, mode)?,
    };
    let ep = match mode {
        Mode::Claude => "messages",
        Mode::Google => "generate",
        Mode::ToResponses => "responses",
        Mode::ToChat | Mode::MessagesViaChat => "chat",
        _ => r.endpoint.as_str(),
    };
    let path = if l.provider == "gemini" {
        let op = match ep {
            "embedding" | "embedContent" | "batchEmbedContents" => {
                let (method, d) = vector_source(r, l)?;
                b = d;
                method
            }
            "generate" => {
                if let Some(obj) = b.as_object_mut() {
                    obj.remove("model");
                    obj.remove("stream");
                }
                b["generationConfig"]["maxOutputTokens"] = json!(r.output);
                (if r.stream {
                    "streamGenerateContent?alt=sse"
                } else {
                    "generateContent"
                })
                .into()
            }
            "countGenerate" => {
                if let Some(obj) = b.as_object_mut() {
                    obj.remove("model");
                }
                if b["generateContentRequest"].is_object() {
                    b["generateContentRequest"]["model"] = json!(format!("models/{}", l.remote))
                }
                "countTokens".into()
            }
            _ => return Err(Error::missing()),
        };
        let name: String = url::form_urlencoded::byte_serialize(l.remote.as_bytes()).collect();
        format!("/models/{name}:{op}")
    } else {
        b["model"] = json!(l.remote);
        if r.stream && matches!(ep, "chat" | "completion") {
            if !b["stream_options"].is_null() && !b["stream_options"].is_object() {
                return Err(Error::invalid("stream_options 格式有误"));
            }
            b["stream_options"]["include_usage"] = json!(true)
        }
        match ep {
            "chat" => {
                if b["max_completion_tokens"].is_null() {
                    b["max_tokens"] = json!(r.output)
                }
                "/chat/completions"
            }
            "completion" => {
                b["max_tokens"] = json!(r.output);
                "/completions"
            }
            "messages" => {
                b["max_tokens"] = json!(r.output);
                "/messages"
            }
            "responses" => {
                b["max_output_tokens"] = json!(r.output);
                if let Some(prev) = &r.chain.remote {
                    b["previous_response_id"] = json!(prev)
                }
                "/responses"
            }
            "embedding" => {
                if r.vector > 0 {
                    b["dimensions"] = json!(r.vector)
                }
                "/embeddings"
            }
            "image" => "/images/generations",
            "imageEdit" => "/images/edits",
            "speech" => "/audio/speech",
            "translation" => "/audio/translations",
            "transcription" => "/audio/transcriptions",
            "moderation" => "/moderations",
            "rerank" => "/rerank",
            "countMessages" => "/messages/count_tokens",
            "compactResponses" => {
                if let Some(prev) = &r.chain.remote {
                    b["previous_response_id"] = json!(prev)
                }
                "/responses/compact"
            }
            "countResponses" => {
                if let Some(prev) = &r.chain.remote {
                    b["previous_response_id"] = json!(prev)
                }
                "/responses/input_tokens"
            }
            "video" => "/contents/generations/tasks",
            _ => return Err(Error::missing()),
        }
        .into()
    };
    let client = if endpoint::vertex(&l.profile) {
        net.public_client()
    } else {
        client
    };
    let req = client
        .post(format!("{}{path}", l.base))
        .timeout(Duration::from_secs(l.timeout));
    let req = if l.profile == "vertex-sa" {
        req.bearer_auth(oauth.ok_or_else(Error::internal)?)
    } else {
        endpoint.authorize(req, &l.key)?
    };
    if r.files.is_empty() {
        return Ok(req.json(&b));
    }
    let mut form = multipart::Form::new();
    for (name, val) in b.as_object().ok_or_else(Error::internal)? {
        form = form.text(
            name.clone(),
            val.as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| val.to_string()),
        )
    }
    for f in &r.files {
        let part = multipart::Part::stream_with_length(f.content.clone(), f.content.len() as u64)
            .file_name(f.filename.clone())
            .mime_str(&f.mime)
            .map_err(|_| Error::invalid("无效的文件类型"))?;
        form = form.part(f.field.clone(), part)
    }
    Ok(req.multipart(form))
}
pub async fn limited(mut response: reqwest::Response, limit: usize) -> Result<Bytes> {
    let size = response.content_length().unwrap_or(0);
    let too_large = || Error::new(502, "response_too_large", "上游响应超过大小限制");
    if size > limit as u64 {
        return Err(too_large());
    }
    let mut buf = BytesMut::with_capacity((size as usize).min(64 * 1024));
    while let Some(chunk) = response.chunk().await.map_err(transport)? {
        if buf.len() + chunk.len() > limit {
            return Err(too_large());
        }
        buf.extend_from_slice(&chunk)
    }
    Ok(buf.freeze())
}
pub fn usage(l: &Lane, r: &Input, b: &V) -> Option<Usage> {
    if r.counting {
        return Some(Usage::default());
    }
    if l.provider == "gemini" {
        Usage::read_from("gemini", &b["usageMetadata"])
    } else {
        let mut usage = Usage::read_from(
            if r.endpoint == "embedding" {
                "embedding"
            } else {
                &l.provider
            },
            &b["usage"],
        )?;
        if l.provider == "openai" {
            let tier = crate::meter::Service::read(&b["service_tier"]);
            if !tier.missing() {
                usage.detail.service_tier = tier;
            }
            usage.detail.web_search = b["output"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|v| v["type"] == "web_search_call" && v["status"] == "completed")
                .count() as i64;
        }
        Some(usage)
    }
}
pub fn remote_id(v: &V) -> Option<String> {
    v.as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256 && s.bytes().all(|b| b.is_ascii_graphic()))
        .map(str::to_owned)
}
pub fn alias(v: &mut V, r: &Input, response: bool) {
    if !v.is_object() {
        return;
    }
    if !v["model"].is_null() {
        v["model"] = json!(r.alias)
    }
    if !v["modelVersion"].is_null() {
        v["modelVersion"] = json!(r.alias)
    }
    if response {
        if let Some(id) = &r.chain.handle {
            v["id"] = json!(id)
        }
        if !v["previous_response_id"].is_null() {
            v["previous_response_id"] = json!(r.chain.previous)
        }
    }
}
fn vector_reply(r: &Input, b: &V, used: Option<Usage>) -> Result<V> {
    let entries = b["embeddings"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(&b["embedding"]));
    let mut data = vec![];
    for (i, e) in entries.iter().enumerate() {
        let vector = e["values"]
            .as_array()
            .filter(|v| !v.is_empty() && v.iter().all(V::is_number))
            .ok_or_else(invalid)?;
        if r.vector > 0 && r.vector != vector.len() as i64 {
            return Err(invalid());
        }
        let value = if r.body["encoding_format"] == "base64" {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let raw: Vec<u8> = vector
                .iter()
                .flat_map(|v| (v.as_f64().unwrap_or_default() as f32).to_le_bytes())
                .collect();
            json!(STANDARD.encode(raw))
        } else {
            json!(vector)
        };
        data.push(json!({"index":i,"object":"embedding","embedding":value}))
    }
    if data.len() != r.body["input"].as_array().map_or(1, Vec::len) {
        return Err(invalid());
    }
    Ok(json!({"object":"list","model":r.alias,"data":data,"usage":used.map(bridge::chat_usage)}))
}
pub struct Reply {
    pub response: Response,
    pub issue: Option<Error>,
    pub usage: Option<Usage>,
    pub model: Option<String>,
    pub remote: Option<String>,
}
pub async fn decode(response: reqwest::Response, l: &Lane, r: &Input, uid: &str) -> Result<Reply> {
    if crate::search_tools::model(&r.endpoint).is_some() {
        return crate::search_tools::decode(response, r).await;
    }
    if endpoint::via_chat(&l.profile) {
        let body = external::read(response, l, uid).await?;
        return decode_json(l, r, uid, body);
    }
    let ep = r.endpoint.as_str();
    let audio = ep == "speech";
    let plain = matches!(ep, "transcription" | "translation")
        && matches!(
            r.body["response_format"].as_str(),
            Some("text" | "srt" | "vtt")
        );
    let mime = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let data = limited(
        response,
        if audio || matches!(ep, "image" | "imageEdit" | "embedding") {
            32 << 20
        } else {
            12 << 20
        },
    )
    .await?;
    if data.is_empty() {
        return Err(invalid());
    }
    if audio || plain {
        if mime.contains("json") || mime.contains("html") {
            return Err(invalid());
        }
        let mime = if !audio {
            "text/plain; charset=utf-8"
        } else if mime.starts_with("audio/") {
            &mime
        } else {
            "application/octet-stream"
        };
        return Ok(Reply {
            issue: None,
            response: Response::builder()
                .header("content-type", mime)
                .body(Body::from(data))
                .map_err(|_| invalid())?,
            usage: crate::media::measure(ep, &r.body, &V::Null, None),
            model: None,
            remote: None,
        });
    }
    decode_json(
        l,
        r,
        uid,
        serde_json::from_slice(&data).map_err(|_| invalid())?,
    )
}

fn decode_json(l: &Lane, r: &Input, uid: &str, mut b: V) -> Result<Reply> {
    let ep = r.endpoint.as_str();
    if !b.is_object() || !b["error"].is_null() || b["status"] == "failed" {
        return Err(invalid());
    }
    let mode = bridge::mode(r, l);
    let used = crate::media::measure(ep, &r.body, &b, usage(l, r, &b));
    let model = remote_id(&b["model"]).or_else(|| remote_id(&b["modelVersion"]));
    let remote = remote_id(&b["id"]);
    if r.chain.handle.is_some() && remote.is_none() {
        return Err(invalid());
    }
    let valid = match mode {
        Mode::Claude => b["content"].is_array(),
        Mode::Google => b["candidates"].is_array() || b["promptFeedback"].is_object(),
        Mode::ToResponses => b["output"].is_array(),
        Mode::ToChat | Mode::MessagesViaChat => b["choices"][0]["message"].is_object(),
        Mode::Vector => true,
        Mode::Native => match ep {
            "chat" => b["choices"][0]["message"].is_object(),
            "completion" => b["choices"][0]["text"].is_string(),
            "responses" => b["output"].is_array(),
            "compactResponses" => crate::compaction::valid_reply(&b),
            "messages" => b["content"].is_array(),
            "generate" => b["candidates"].is_array() || b["promptFeedback"].is_object(),
            "embedding" => b["data"].as_array().is_some_and(|a| {
                !a.is_empty()
                    && a.iter().all(|e| {
                        e["embedding"].as_array().is_some_and(|v| {
                            !v.is_empty() && (r.vector == 0 || v.len() == r.vector as usize)
                        }) || e["embedding"].is_string() && r.body["encoding_format"] == "base64"
                    })
            }),
            "embedContent" => b["embedding"]["values"].is_array(),
            "batchEmbedContents" => b["embeddings"].is_array(),
            "image" | "imageEdit" => b["data"].is_array(),
            "transcription" | "translation" => b["text"].is_string() || b["segments"].is_array(),
            "moderation" | "rerank" => b["results"].is_array(),
            "countMessages" | "countResponses" => b["input_tokens"].is_u64(),
            "countGenerate" => b["totalTokens"].is_u64(),
            _ => false,
        },
    };
    if !valid {
        return Err(invalid());
    }
    let value = match mode {
        Mode::Native => {
            alias(&mut b, r, matches!(ep, "responses" | "compactResponses"));
            if ep == "compactResponses" {
                b["id"] = json!(format!("cmp_nice_{uid}"));
            }
            b
        }
        Mode::Vector => vector_reply(r, &b, used)?,
        Mode::MessagesViaChat => crate::messages::as_message(&b, &r.alias, uid, used)?,
        Mode::ToChat => bridge::as_response(
            &b["choices"][0]["message"],
            &b["choices"][0]["finish_reason"],
            &r.alias,
            uid,
            used,
        ),
        _ => bridge::as_chat(mode, &b, &r.alias, uid, used),
    };
    Ok(Reply {
        issue: crate::quality::inspect(ep, &value),
        response: Json(value).into_response(),
        usage: used,
        model,
        remote,
    })
}
