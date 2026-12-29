//! Streaming decoder. Framing is byte-oriented so that a TCP split in a
//! multi-byte character or in CRLF cannot alter the message.
use crate::{
    adapter::{self, invalid},
    bridge::{self, Mode},
    error::{Error, Result},
    money::Usage,
    request::Input,
    routing::Lane,
};
use bytes::{Bytes, BytesMut};
use serde_json::{Value as V, json};

const MAX_EVENT: usize = 2 * 1024 * 1024;
const MAX_STREAM: usize = 64 * 1024 * 1024;
#[derive(Default)]
pub struct Frames {
    buffer: BytesMut,
    start: usize,
    offset: usize,
    total: usize,
}
pub struct Frame {
    pub(crate) event: String,
    pub(crate) data: String,
}
impl Frames {
    pub fn append(&mut self, chunk: &[u8]) -> Result<()> {
        self.total += chunk.len();
        if self.total > MAX_STREAM {
            return Err(invalid());
        }
        self.buffer.extend_from_slice(chunk);
        Ok(())
    }
    pub fn next(&mut self, eof: bool) -> Result<Option<Frame>> {
        loop {
            if self.offset > MAX_EVENT {
                return Err(invalid());
            }
            if self.offset == self.buffer.len() {
                if eof && !self.buffer.is_empty() {
                    self.buffer.extend_from_slice(b"\n\n")
                } else {
                    return Ok(None);
                }
            }
            let c = self.buffer[self.offset];
            if c != b'\r' && c != b'\n' {
                self.offset += 1;
                continue;
            }
            if c == b'\r' && self.offset + 1 == self.buffer.len() && !eof {
                return Ok(None);
            }
            let line_empty = self.offset == self.start;
            self.offset += if c == b'\r' && self.buffer.get(self.offset + 1) == Some(&b'\n') {
                2
            } else {
                1
            };
            self.start = self.offset;
            if !line_empty {
                continue;
            }
            let block = self.buffer.split_to(self.offset);
            self.start = 0;
            self.offset = 0;
            let text = std::str::from_utf8(&block)
                .map_err(|_| invalid())?
                .trim_start_matches('\u{feff}');
            let mut data = vec![];
            let mut event = "";
            for line in text.split(['\n', '\r']) {
                if let Some(s) = line.strip_prefix("data:") {
                    data.push(s.strip_prefix(' ').unwrap_or(s))
                }
                if let Some(s) = line.strip_prefix("event:") {
                    event = s.trim()
                }
            }
            if data.is_empty() {
                continue;
            }
            if event.len() > 128
                || !event
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
            {
                return Err(invalid());
            }
            return Ok(Some(Frame {
                event: event.into(),
                data: data.join("\n"),
            }));
        }
    }
}
fn sse(event: &str, data: &V) -> String {
    if event.is_empty() {
        format!("data: {data}\n\n")
    } else {
        format!("event: {event}\ndata: {data}\n\n")
    }
}
const DONE: &str = "data: [DONE]\n\n";
pub fn error_frame(endpoint: &str, e: &Error) -> Bytes {
    let payload = e.as_json();
    let raw = match endpoint {
        "messages" => sse(
            "error",
            &json!({"type":"error","error":{"type":"api_error","message":e.message}}),
        ),
        "responses" => sse(
            "error",
            &json!({"type":"error","code":e.code,"message":e.message}),
        ),
        "generate" => sse("", &payload),
        _ => sse("", &payload) + DONE,
    };
    Bytes::from(raw)
}
use crate::quality::part as content;
pub struct Decoder<'a> {
    r: &'a Input,
    lane: &'a Lane,
    mode: Mode,
    uid: &'a str,
    created: i64,
    pub usage: Option<Usage>,
    pub remote: Option<String>,
    pub model: Option<String>,
    pub visible: bool,
    pub blocked: bool,
    pub done: bool,
    started: bool,
    stopped: bool,
    reason: V,
    claude: V,
    service: crate::meter::Service,
    counter: i64,
    tool_index: i64,
    signature: std::collections::HashMap<i64, i64>,
    sequence: i64,
    acc: V,
    collected: usize,
    messages: crate::messages::MessagesStream,
}
impl<'a> Decoder<'a> {
    pub fn new(r: &'a Input, lane: &'a Lane, uid: &'a str) -> Self {
        Self {
            r,
            lane,
            uid,
            mode: bridge::mode(r, lane),
            created: crate::db::now() / 1000,
            usage: None,
            remote: None,
            model: None,
            visible: false,
            blocked: false,
            done: false,
            started: false,
            stopped: false,
            reason: V::Null,
            claude: V::Null,
            service: Default::default(),
            counter: 0,
            tool_index: 0,
            signature: Default::default(),
            sequence: 0,
            acc: json!({"content":null,"tool_calls":[]}),
            collected: 0,
            messages: Default::default(),
        }
    }
    fn chunk(&self, delta: V, stop: V) -> String {
        sse(
            "",
            &json!({"id":format!("chatcmpl-{}",self.uid),"model":self.r.alias,"object":"chat.completion.chunk","created":self.created,"choices":[{"index":0,"delta":delta,"finish_reason":stop}]}),
        )
    }
    fn include(&self) -> bool {
        self.r.body["stream_options"]["include_usage"] == true
    }
    fn event(&mut self, kind: &str, mut val: V) -> String {
        val["type"] = json!(kind);
        val["sequence_number"] = json!(self.sequence);
        self.sequence += 1;
        sse(kind, &val)
    }
    fn responses(&mut self, v: &V) -> Result<String> {
        let delta = &v["choices"][0]["delta"];
        let mut out = String::new();
        if !self.started {
            let mut obj = bridge::as_response(&json!({}), &V::Null, &self.r.alias, self.uid, None);
            obj["status"] = json!("in_progress");
            out += &self.event("response.created", json!({"response":obj}));
            self.started = true;
        }
        let uid = self.uid;
        let msg = format!("msg_{uid}");
        if let Some(text) = delta["content"].as_str().filter(|t| !t.is_empty()) {
            self.collected += text.len();
            if self.collected > MAX_EVENT {
                return Err(invalid());
            }
            if self.acc["content"].is_null() {
                out+=&self.event("response.output_item.added",json!({"output_index":0,"item":{"id":msg,"type":"message","role":"assistant","status":"in_progress","content":[]}}));
                out+=&self.event("response.content_part.added",json!({"output_index":0,"content_index":0,"item_id":msg,"part":{"type":"output_text","text":"","annotations":[]}}));
                self.acc["content"] = json!("")
            }
            if let V::String(s) = &mut self.acc["content"] {
                s.push_str(text)
            }
            out += &self.event(
                "response.output_text.delta",
                json!({"output_index":0,"content_index":0,"item_id":msg,"delta":text}),
            );
        }
        if let Some(calls) = delta["tool_calls"].as_array() {
            for c in calls {
                let idx = c["index"].as_u64().unwrap_or(0) as usize;
                let offset = idx + usize::from(!self.acc["content"].is_null());
                let calls = self.acc["tool_calls"].as_array_mut().ok_or_else(invalid)?;
                if idx > calls.len() || idx >= 256 {
                    return Err(invalid());
                }
                let id = format!("fc_{uid}_{idx}");
                if idx == calls.len() {
                    calls.push(json!({"id":c["id"],"function":{"name":c["function"]["name"],"arguments":""}}));
                    out+=&self.event("response.output_item.added",json!({"output_index":offset,"item":{"id":id,"type":"function_call","call_id":c["id"],"name":c["function"]["name"],"arguments":"","status":"in_progress"}}))
                }
                if let Some(args) = c["function"]["arguments"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                {
                    self.collected += args.len();
                    if self.collected > MAX_EVENT {
                        return Err(invalid());
                    }
                    if let V::String(s) = &mut self.acc["tool_calls"][idx]["function"]["arguments"]
                    {
                        s.push_str(args)
                    }
                    out += &self.event(
                        "response.function_call_arguments.delta",
                        json!({"output_index":offset,"item_id":id,"delta":args}),
                    )
                }
            }
        }
        if self.done {
            let obj = bridge::as_response(&self.acc, &self.reason, &self.r.alias, uid, self.usage);
            for (idx, item) in obj["output"]
                .as_array()
                .ok_or_else(invalid)?
                .iter()
                .enumerate()
            {
                if item["type"] == "message" {
                    out+=&self.event("response.output_text.done",json!({"item_id":msg,"output_index":idx,"content_index":0,"text":self.acc["content"]}));
                    out+=&self.event("response.content_part.done",json!({"item_id":msg,"output_index":idx,"content_index":0,"part":item["content"][0]}))
                } else {
                    out+=&self.event("response.function_call_arguments.done",json!({"item_id":item["id"],"output_index":idx,"arguments":item["arguments"]}))
                }
                out += &self.event(
                    "response.output_item.done",
                    json!({"output_index":idx,"item":item}),
                )
            }
            out += &self.event(
                if self.reason == "length" {
                    "response.incomplete"
                } else {
                    "response.completed"
                },
                json!({"response":obj}),
            )
        }
        Ok(out)
    }
    fn chat(&mut self, v: &V, kind: &str) -> Result<String> {
        let mut out = String::new();
        if !self.started {
            out += &self.chunk(json!({"role":"assistant","content":""}), V::Null);
            self.started = true
        }
        let mut parts = vec![];
        let mut function = |idx: i64, id: &V, name: &V, args: &str| -> V {
            let i = *self.signature.entry(idx).or_insert_with(|| {
                self.tool_index += 1;
                self.tool_index - 1
            });
            let mut t = json!({"index":i,"function":{"arguments":args}});
            if !name.is_null() {
                t["id"] = if id.is_null() {
                    json!(format!("call_{}_{}", self.uid, i))
                } else {
                    id.clone()
                };
                t["type"] = json!("function");
                t["function"]["name"] = name.clone();
            }
            json!({"tool_calls":[t]})
        };
        match self.mode {
            Mode::Claude => {
                let d = &v["delta"];
                let p = &v["content_block"];
                let i = v["index"].as_i64().unwrap_or(0);
                if p["type"] == "tool_use" {
                    parts.push(function(i, &p["id"], &p["name"], ""))
                }
                if let Some(s) = d["partial_json"].as_str() {
                    parts.push(function(i, &V::Null, &V::Null, s))
                }
                if let Some(s) = d["text"].as_str().or_else(|| p["text"].as_str()) {
                    parts.push(json!({"content":s}))
                }
                if let Some(s) = d["thinking"].as_str() {
                    parts.push(json!({"reasoning_content":s}))
                }
            }
            Mode::Google => {
                if let Some(ps) = v["candidates"][0]["content"]["parts"].as_array() {
                    for p in ps {
                        if let Some(s) = p["text"].as_str() {
                            parts.push(if p["thought"] == true {
                                json!({"reasoning_content":s})
                            } else {
                                json!({"content":s})
                            })
                        }
                        if let Some(f) = p.get("functionCall") {
                            self.counter += 1;
                            parts.push(function(
                                self.counter,
                                &f["id"],
                                &f["name"],
                                &f["args"].to_string(),
                            ))
                        }
                    }
                }
            }
            Mode::ToResponses => {
                let i = v["output_index"].as_i64().unwrap_or(0);
                match kind {
                    "response.output_text.delta" => parts.push(json!({"content":v["delta"]})),
                    "response.refusal.delta" => parts.push(json!({"refusal":v["delta"]})),
                    "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                        parts.push(json!({"reasoning_content":v["delta"]}))
                    }
                    "response.output_item.added" if v["item"]["type"] == "function_call" => {
                        parts.push(function(i, &v["item"]["call_id"], &v["item"]["name"], ""))
                    }
                    "response.function_call_arguments.delta" => parts.push(function(
                        i,
                        &V::Null,
                        &V::Null,
                        v["delta"].as_str().ok_or_else(invalid)?,
                    )),
                    _ => {}
                }
            }
            _ => return Err(invalid()),
        }
        for part in parts {
            out += &self.chunk(part, V::Null)
        }
        if self.done {
            out += &self.chunk(
                json!({}),
                json!(bridge::finish(&self.reason, self.tool_index > 0)),
            );
            if self.include()
                && let Some(u) = self.usage
            {
                out += &sse(
                    "",
                    &json!({"id":format!("chatcmpl-{}",self.uid),"model":self.r.alias,"object":"chat.completion.chunk","created":self.created,"choices":[],"usage":bridge::chat_usage(u)}),
                )
            }
            out += DONE
        }
        Ok(out)
    }
    pub fn decode(&mut self, frame: Frame) -> Result<Bytes> {
        if frame.data.trim() == "[DONE]" {
            if self.lane.provider != "openai"
                || self.mode == Mode::ToResponses
                || self.r.endpoint == "responses" && self.mode == Mode::Native
                || (!self.stopped && !self.visible && self.usage.is_none())
            {
                return Err(invalid());
            }
            self.done = true;
            if self.mode == Mode::MessagesViaChat {
                let (events, tools) =
                    self.messages
                        .finish(&self.reason, &self.r.alias, self.uid, self.usage)?;
                self.visible |= tools;
                return Ok(Bytes::from(events));
            }
            return Ok(if self.mode == Mode::ToChat {
                Bytes::from(self.responses(&V::Null)?)
            } else {
                Bytes::from_static(DONE.as_bytes())
            });
        }
        let mut v: V = serde_json::from_str(&frame.data).map_err(|_| invalid())?;
        let kind = v["type"].as_str().unwrap_or(&frame.event).to_owned();
        if !v.is_object()
            || !v["error"].is_null()
            || frame.event == "error"
            || matches!(
                kind.as_str(),
                "error" | "response.failed" | "response.cancelled"
            )
        {
            return Err(invalid());
        }
        let response = self.mode == Mode::ToResponses
            || self.r.endpoint == "responses" && self.mode == Mode::Native;
        let body = if response {
            &v["response"]
        } else if self.lane.provider == "anthropic" {
            &v["message"]
        } else {
            &v
        };
        if self.lane.provider == "openai" {
            let tier = crate::meter::Service::read(&body["service_tier"]);
            if !tier.missing() {
                self.service = tier;
            }
        }
        if self.model.is_none() {
            self.model = adapter::remote_id(&body["model"])
                .or_else(|| adapter::remote_id(&body["modelVersion"]))
        }
        if self.remote.is_none() {
            self.remote = adapter::remote_id(&body["id"])
        }
        if self.lane.provider == "anthropic" {
            if kind == "message_start" {
                self.claude = v["message"]["usage"].clone()
            }
            if kind == "message_delta" {
                self.reason = v["delta"]["stop_reason"].clone();
                if let (Some(usage), Some(current)) =
                    (v["usage"].as_object(), self.claude.as_object_mut())
                    && usage.contains_key("output_tokens")
                {
                    current.extend(usage.clone());
                    self.usage = Usage::read_from("anthropic", &self.claude)
                }
            }
            self.blocked |= crate::quality::filtered(&self.reason);
            self.visible |= content(&v["delta"]) || content(&v["content_block"]);
            self.done = kind == "message_stop";
        } else if self.lane.provider == "gemini" {
            let c = &v["candidates"][0];
            self.visible |= c["content"]["parts"]
                .as_array()
                .is_some_and(|ps| ps.iter().any(content));
            self.usage = adapter::usage(self.lane, self.r, &v).or(self.usage);
            self.done =
                !c["finishReason"].is_null() || !v["promptFeedback"]["blockReason"].is_null();
            if self.done {
                self.blocked |= crate::quality::filtered(&c["finishReason"])
                    || !v["promptFeedback"]["blockReason"].is_null();
                self.reason = c["finishReason"].clone()
            }
        } else if response {
            self.visible |= kind.ends_with(".delta") && crate::quality::text(&v["delta"])
                || kind == "response.output_item.added" && v["item"]["type"] == "function_call";
            self.done = matches!(kind.as_str(), "response.completed" | "response.incomplete");
            if self.done {
                if !body.is_object() || self.r.chain.handle.is_some() && self.remote.is_none() {
                    return Err(invalid());
                }
                self.blocked |= crate::quality::filtered(&body["incomplete_details"]["reason"]);
                if self.mode == Mode::Native && crate::quality::inspect("responses", body).is_none()
                {
                    self.visible = true;
                }
                self.usage = adapter::usage(self.lane, self.r, body);
                self.reason = body["status"].clone();
            }
        } else {
            let c = &v["choices"][0];
            if self.mode != Mode::MessagesViaChat {
                self.visible |= v["choices"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|c| content(&c["delta"]) || content(c)));
            }
            self.blocked |= crate::quality::filtered(&c["finish_reason"]);
            if !c["finish_reason"].is_null() {
                self.stopped = true;
                self.reason = c["finish_reason"].clone()
            }
            if v["usage"].is_object() {
                self.usage = adapter::usage(self.lane, self.r, &v)
            }
        }
        if let Some(ref mut u) = self.usage
            && u.detail.service_tier.missing()
            && !self.service.missing()
        {
            u.detail.service_tier = self.service;
        }
        let output = match self.mode {
            Mode::Native => {
                if self.lane.provider == "openai"
                    && !response
                    && !self.include()
                    && !v["usage"].is_null()
                {
                    if v["choices"].as_array().is_some_and(Vec::is_empty) {
                        return Ok(Bytes::new());
                    }
                    if let Some(o) = v.as_object_mut() {
                        o.remove("usage");
                    }
                }
                adapter::alias(&mut v, self.r, false);
                if v["message"].is_object() {
                    adapter::alias(&mut v["message"], self.r, false)
                }
                if v["response"].is_object() {
                    adapter::alias(&mut v["response"], self.r, true)
                }
                sse(&frame.event, &v)
            }
            Mode::ToChat => self.responses(&v)?,
            Mode::MessagesViaChat => {
                let (events, visible) = self.messages.delta(&v, &self.r.alias, self.uid)?;
                self.visible |= visible;
                events
            }
            _ => self.chat(&v, &kind)?,
        };
        Ok(Bytes::from(output))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn utf8_and_crlf_boundaries() {
        let raw = ": comment\r\n\r\nevent: delta\r\ndata: {\"text\":\r\ndata: \"你好\"}\r\n\r\ndata: [DONE]\n\n";
        for size in 1..=raw.len() {
            let mut parser = Frames::default();
            let mut items = vec![];
            for chunk in raw.as_bytes().chunks(size) {
                parser.append(chunk).unwrap();
                while let Some(f) = parser.next(false).unwrap() {
                    items.push(f)
                }
            }
            assert_eq!(items.len(), 2);
            assert_eq!(items[0].event, "delta");
            assert_eq!(
                serde_json::from_str::<V>(&items[0].data).unwrap()["text"],
                "你好"
            );
            assert_eq!(items[1].data, "[DONE]")
        }
    }
}
