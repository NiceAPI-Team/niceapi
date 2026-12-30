//! Native Bedrock Runtime Converse and ConverseStream. No arbitrary model
//! paths, additional request fields, resource ARNs or media fetches.
use super::{Error, Output, Result, Usage, V, accept, completed, invalid, json, unsupported};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::BytesMut;
use std::collections::HashMap;

fn id<'a>(obj: &'a V, key: &str) -> Result<&'a str> {
    obj[key]
        .as_str()
        .filter(|v| {
            !v.is_empty()
                && v.len() <= 64
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
        .ok_or_else(unsupported)
}
fn image(input: &V) -> Result<V> {
    accept(input, &["url", "detail"])?;
    if !input["detail"].is_null() && input["detail"] != "auto" {
        return Err(unsupported());
    }
    let (format, raw) = input["url"]
        .as_str()
        .and_then(|s| s.strip_prefix("data:image/"))
        .and_then(|s| s.split_once(";base64,"))
        .ok_or_else(unsupported)?;
    if !matches!(format, "png" | "jpeg" | "webp" | "gif") || raw.len() > 5_000_000 {
        return Err(unsupported());
    }
    let data = STANDARD.decode(raw).map_err(|_| unsupported())?;
    let valid = match format {
        "png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpeg" => data.starts_with(b"\xff\xd8\xff"),
        "gif" => data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
        "webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP".as_slice()),
        _ => false,
    };
    if !valid || data.len() < 12 || data.len() > 3_750_000 {
        return Err(unsupported());
    }
    Ok(json!({"image":{"format":format,"source":{"bytes":raw}}}))
}

fn content(value: &V, user: bool, pictures: &mut usize) -> Result<Vec<V>> {
    if let Some(s) = value.as_str() {
        return Ok(vec![json!({"text":s})]);
    }
    if value.is_null() {
        return Ok(vec![]);
    }
    let mut parts = Vec::new();
    for p in value.as_array().ok_or_else(unsupported)? {
        match p["type"].as_str() {
            Some("text") => {
                accept(p, &["type", "text"])?;
                parts.push(json!({"text":p["text"].as_str().ok_or_else(unsupported)?}))
            }
            Some("image_url") if user => {
                accept(p, &["type", "image_url"])?;
                *pictures += 1;
                if *pictures > 20 {
                    return Err(unsupported());
                }
                parts.push(image(&p["image_url"])?)
            }
            _ => return Err(unsupported()),
        }
    }
    Ok(parts)
}
pub(super) fn converse(b: &V, max: i64) -> Result<V> {
    accept(
        b,
        &[
            "model",
            "messages",
            "stream",
            "stream_options",
            "max_completion_tokens",
            "max_tokens",
            "temperature",
            "top_p",
            "stop",
            "n",
            "tools",
            "tool_choice",
            "response_format",
            "user",
            "store",
        ],
    )?;
    if !b["response_format"].is_null() && b["response_format"]["type"] != "text"
        || b["store"] == true
    {
        return Err(unsupported());
    }
    let mut config = json!({"maxTokens":max});
    for (k, v) in [("temperature", "temperature"), ("top_p", "topP")] {
        if !b[k].is_null() {
            let num = b[k]
                .as_f64()
                .filter(|f| (0.0..=1.0).contains(f))
                .ok_or_else(unsupported)?;
            config[v] = json!(num)
        }
    }
    if !b["stop"].is_null() {
        let stop = if b["stop"].is_string() {
            json!([b["stop"]])
        } else {
            b["stop"].clone()
        };
        if stop.as_array().is_none_or(|a| {
            a.len() > 16
                || a.iter()
                    .any(|t| t.as_str().is_none_or(|s| s.is_empty() || s.len() > 1024))
        }) {
            return Err(unsupported());
        }
        config["stopSequences"] = stop
    }
    let mut messages: Vec<V> = vec![];
    let mut system = vec![];
    let mut pictures = 0;
    for m in b["messages"].as_array().ok_or_else(unsupported)? {
        let role = m["role"].as_str().ok_or_else(unsupported)?;
        let mut parts = content(&m["content"], role == "user", &mut pictures)?;
        let role = match role {
            "system" | "developer" if messages.is_empty() => {
                accept(m, &["role", "content"])?;
                system.extend(parts);
                continue;
            }
            "tool" => {
                accept(m, &["role", "content", "tool_call_id"])?;
                if parts.is_empty() {
                    return Err(unsupported());
                }
                parts =
                    vec![json!({"toolResult":{"toolUseId":id(m,"tool_call_id")?,"content":parts}})];
                "user"
            }
            "assistant" => {
                accept(m, &["role", "content", "tool_calls"])?;
                if !m["tool_calls"].is_null() {
                    for call in m["tool_calls"].as_array().ok_or_else(unsupported)? {
                        if call["type"] != "function" {
                            return Err(unsupported());
                        }
                        let f = &call["function"];
                        let input: V =
                            serde_json::from_str(f["arguments"].as_str().ok_or_else(unsupported)?)
                                .map_err(|_| unsupported())?;
                        if !input.is_object() {
                            return Err(unsupported());
                        }
                        parts.push(json!({"toolUse":{"toolUseId":id(call,"id")?,"name":id(f,"name")?,"input":input}}))
                    }
                }
                "assistant"
            }
            "user" => {
                accept(m, &["role", "content"])?;
                "user"
            }
            _ => return Err(unsupported()),
        };
        if parts.is_empty() {
            return Err(unsupported());
        }
        if let Some(last) = messages.last_mut()
            && last["role"] == role
        {
            last["content"]
                .as_array_mut()
                .ok_or_else(unsupported)?
                .extend(parts)
        } else {
            messages.push(json!({"role":role,"content":parts}))
        }
    }
    if messages.first().is_none_or(|m| m["role"] != "user") {
        return Err(unsupported());
    }
    let mut out = json!({"inferenceConfig":config});
    out["messages"] = V::Array(messages);
    if !system.is_empty() {
        out["system"] = V::Array(system)
    }
    let choice = &b["tool_choice"];
    if !b["tools"].is_null() && choice != "none" {
        let mut tools = vec![];
        for tool in b["tools"].as_array().ok_or_else(unsupported)? {
            let f = &tool["function"];
            if tool["type"] != "function" || f["strict"] == true {
                return Err(unsupported());
            }
            accept(f, &["name", "parameters", "description", "strict"])?;
            let schema = if f["parameters"].is_null() {
                json!({"type":"object","properties":{}})
            } else {
                f["parameters"].clone()
            };
            if !schema.is_object() {
                return Err(unsupported());
            }
            let mut def = json!({"name":id(f,"name")?,"inputSchema":{"json":schema}});
            if let Some(description) = f["description"].as_str().filter(|s| !s.is_empty()) {
                def["description"] = json!(description)
            }
            tools.push(json!({"toolSpec":def}));
        }
        if !tools.is_empty() {
            let mut cfg = json!({"tools":tools});
            if !choice.is_null() {
                cfg["toolChoice"] = match choice.as_str() {
                    Some("auto") => json!({"auto":{}}),
                    Some("required") => json!({"any":{}}),
                    _ if choice["type"] == "function" => {
                        json!({"tool":{"name":id(&choice["function"],"name")?}})
                    }
                    _ => return Err(unsupported()),
                }
            }
            out["toolConfig"] = cfg
        }
    } else if !choice.is_null() && choice != "none" && choice != "auto" {
        return Err(unsupported());
    }
    Ok(out)
}

fn usage(u: &V) -> Option<Usage> {
    let extra = |k: &str| {
        if u[k].is_null() {
            Some(0)
        } else {
            u[k].as_i64()
        }
    };
    let used = Usage {
        input: u["inputTokens"].as_i64()?,
        output: u["outputTokens"].as_i64()?,
        read: extra("cacheReadInputTokens")?,
        write: extra("cacheWriteInputTokens")?,
        ..Default::default()
    };
    used.valid().then_some(used)
}
fn reason(v: &V) -> Result<&'static str> {
    match v.as_str() {
        Some("max_tokens" | "model_context_window_exceeded") => Ok("length"),
        Some("tool_use") => Ok("tool_calls"),
        Some("content_filtered" | "guardrail_intervened") => Ok("content_filter"),
        Some("end_turn" | "stop_sequence") => Ok("stop"),
        _ => Err(invalid()),
    }
}
fn call(tool: &V) -> Result<V> {
    let id = tool["toolUseId"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .ok_or_else(invalid)?;
    let name = tool["name"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .ok_or_else(invalid)?;
    Ok(json!({"id":id,"type":"function","function":{"name":name,"arguments":""}}))
}
pub(super) fn completion(b: &V, uid: &str) -> Result<V> {
    if !b["error"].is_null() || b["output"]["message"]["role"] != "assistant" {
        return Err(invalid());
    }
    let mut text = String::new();
    let mut calls = vec![];
    for part in b["output"]["message"]["content"]
        .as_array()
        .ok_or_else(invalid)?
    {
        if let Some(t) = part["text"].as_str() {
            text.push_str(t)
        } else if let Some(tool) = part.get("toolUse") {
            if !tool["input"].is_object() || calls.len() >= 256 {
                return Err(invalid());
            }
            let mut c = call(tool)?;
            c["function"]["arguments"] = V::String(tool["input"].to_string());
            calls.push(c)
        }
    }
    let mut msg = json!({"role":"assistant","content":text});
    if !calls.is_empty() {
        msg["tool_calls"] = V::Array(calls)
    }
    Ok(completed(
        uid,
        msg,
        reason(&b["stopReason"])?,
        usage(&b["usage"]),
    ))
}

const MAX_BLOCK: usize = 2 << 20;
const MAX_TOTAL: usize = 64 << 20;
#[derive(Default)]
pub(super) struct Events {
    buf: BytesMut,
    total: usize,
    started: bool,
    finish: Option<&'static str>,
    tools: HashMap<u64, usize>,
}
fn word(b: &[u8]) -> Result<usize> {
    Ok(u32::from_be_bytes(
        b.get(..4)
            .ok_or_else(invalid)?
            .try_into()
            .map_err(|_| invalid())?,
    ) as usize)
}
fn take<'a>(b: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (head, tail) = b.split_at_checked(n).ok_or_else(invalid)?;
    *b = tail;
    Ok(head)
}
// Amazon EventStream header type 7 is a UTF-8 string. ConverseStream uses
// string pseudo-headers; refuse unknown binary framing rather than guess.
fn headers(mut h: &[u8]) -> Result<&str> {
    let mut event = None;
    let mut kind = None;
    while !h.is_empty() {
        let n = take(&mut h, 1)?[0] as usize;
        let k = take(&mut h, n)?;
        if take(&mut h, 1)?[0] != 7 {
            return Err(invalid());
        }
        let size = u16::from_be_bytes(take(&mut h, 2)?.try_into().map_err(|_| invalid())?) as usize;
        let val = std::str::from_utf8(take(&mut h, size)?).map_err(|_| invalid())?;
        match k {
            b":message-type" if kind.replace(val).is_some() => return Err(invalid()),
            b":event-type" if event.replace(val).is_some() => return Err(invalid()),
            b":content-type" if val != "application/json" => return Err(invalid()),
            b":exception-type" | b":error-code" => {
                return Err(Error::new(
                    502,
                    "bedrock_event",
                    "Bedrock 返回流式错误，请检查可用区域、模型权限与配额",
                ));
            }
            _ => {}
        }
    }
    if kind != Some("event") {
        return Err(invalid());
    }
    event.ok_or_else(invalid)
}
impl Events {
    pub(super) fn append(&mut self, bytes: &[u8]) -> Result<()> {
        self.total += bytes.len();
        if self.total > MAX_TOTAL {
            return Err(invalid());
        }
        self.buf.extend_from_slice(bytes);
        Ok(())
    }
    pub(super) fn next(&mut self, eof: bool, out: &mut Output) -> Result<bool> {
        if self.buf.len() < 12 {
            if eof {
                if !self.buf.is_empty() {
                    return Err(invalid());
                }
                out.finish(self.finish.ok_or_else(invalid)?, None);
                return Ok(true);
            }
            return Ok(false);
        }
        let size = word(&self.buf)?;
        let len = word(&self.buf[4..])?;
        if !(16..=MAX_BLOCK).contains(&size)
            || len > size - 16
            || len > 64 * 1024
            || crc32fast::hash(&self.buf[..8]) as usize != word(&self.buf[8..])?
        {
            return Err(invalid());
        }
        if self.buf.len() < size {
            return if eof { Err(invalid()) } else { Ok(false) };
        }
        let frame = self.buf.split_to(size);
        let end = size - 4;
        if crc32fast::hash(&frame[..end]) as usize != word(&frame[end..])? {
            return Err(invalid());
        }
        let event = headers(&frame[12..12 + len])?;
        let data: V = serde_json::from_slice(&frame[12 + len..end]).map_err(|_| invalid())?;
        if !data.is_object()
            || !self.started && event != "messageStart"
            || self.finish.is_some() && event != "metadata"
        {
            return Err(invalid());
        }
        let index = || {
            data["contentBlockIndex"]
                .as_u64()
                .filter(|v| *v < 4096)
                .ok_or_else(invalid)
        };
        match event {
            "messageStart" if !self.started && data["role"] == "assistant" => self.started = true,
            "contentBlockStart" => {
                if let Some(tool) = data["start"].get("toolUse") {
                    let mut c = call(tool)?;
                    let i = self.tools.len();
                    if i >= 256 || self.tools.insert(index()?, i).is_some() {
                        return Err(invalid());
                    }
                    c["index"] = json!(i);
                    out.delta(json!({"tool_calls":[c]}))
                }
            }
            "contentBlockDelta" => {
                let delta = &data["delta"];
                if let Some(text) = delta["text"].as_str() {
                    if !text.is_empty() {
                        out.delta(json!({"content":text}))
                    }
                } else if let Some(args) = delta["toolUse"]["input"].as_str() {
                    let idx = self.tools.get(&index()?).ok_or_else(invalid)?;
                    out.delta(json!({"tool_calls":[{"index":idx,"function":{"arguments":args}}]}))
                } else if !delta["reasoningContent"].is_object() {
                    return Err(invalid());
                }
            }
            "contentBlockStop" => {}
            "messageStop" => self.finish = Some(reason(&data["stopReason"])?),
            "metadata" => out.finish(self.finish.ok_or_else(invalid)?, usage(&data["usage"])),
            _ => return Err(invalid()),
        }
        Ok(true)
    }
}
