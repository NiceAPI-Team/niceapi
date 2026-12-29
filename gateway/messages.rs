//! Opt-in translation from the Messages API to an OpenAI Chat Completions lane.
//! Build a fresh document. A request that needs native semantics can still
//! select another lane, but must not silently drop options on this one.
use crate::{
    adapter::invalid,
    error::{Error, Result},
    money::Usage,
    request::Input,
};
use serde_json::{Value as V, json};
use std::collections::{BTreeMap, HashSet};

fn unsupported() -> Error {
    Error::new(
        400,
        "unsupported_conversion",
        "此 Messages 请求需要原生线路。转换仅支持文本、用户图片和通用函数工具，不能省略缓存、思考或服务端工具设置。",
    )
}
fn fields(v: &V, names: &[&str]) -> Result<()> {
    let obj = v.as_object().ok_or_else(unsupported)?;
    if obj
        .iter()
        .any(|(k, x)| !x.is_null() && !names.contains(&k.as_str()))
    {
        return Err(unsupported());
    }
    Ok(())
}
fn label(v: &V) -> Result<&str> {
    v.as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256 && s.bytes().all(|c| c.is_ascii_graphic()))
        .ok_or_else(unsupported)
}
fn text_block(v: &V) -> Result<&str> {
    fields(v, &["type", "text"])?;
    if v["type"] != "text" {
        return Err(unsupported());
    }
    v["text"].as_str().ok_or_else(unsupported)
}
fn text(v: &V) -> Result<String> {
    if let Some(t) = v.as_str() {
        return Ok(t.to_owned());
    }
    let blocks = v.as_array().ok_or_else(unsupported)?;
    Ok(blocks
        .iter()
        .map(text_block)
        .collect::<Result<Vec<_>>>()?
        .join("\n"))
}
fn image(block: &V) -> Result<V> {
    fields(block, &["type", "source"])?;
    let src = &block["source"];
    let url = match src["type"].as_str() {
        Some("base64") => {
            fields(src, &["type", "data", "media_type"])?;
            let mime = src["media_type"]
                .as_str()
                .filter(|m| matches!(*m, "image/png" | "image/webp" | "image/jpeg" | "image/gif"))
                .ok_or_else(unsupported)?;
            let data = src["data"]
                .as_str()
                .filter(|s| {
                    !s.is_empty()
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
                })
                .ok_or_else(unsupported)?;
            format!("data:{mime};base64,{data}")
        }
        Some("url") => {
            fields(src, &["type", "url"])?;
            let raw = src["url"].as_str().ok_or_else(unsupported)?;
            let parsed = url::Url::parse(raw).map_err(|_| unsupported())?;
            if parsed.scheme() != "https"
                || parsed.host_str().is_none()
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err(unsupported());
            }
            raw.to_owned()
        }
        _ => return Err(unsupported()),
    };
    Ok(json!({"type":"image_url","image_url":{"url":url}}))
}
fn tools(body: &V, out: &mut V) -> Result<()> {
    let mut names = HashSet::new();
    if !body["tools"].is_null() {
        let mut tools = Vec::new();
        for t in body["tools"].as_array().ok_or_else(unsupported)? {
            fields(
                t,
                &["name", "description", "input_schema", "strict", "type"],
            )?;
            let name = label(&t["name"])?;
            if (!t["type"].is_null() && t["type"] != "custom")
                || !t["input_schema"].is_object()
                || !names.insert(name)
            {
                return Err(unsupported());
            }
            let mut f = json!({"name":name,"parameters":t["input_schema"]});
            if !t["description"].is_null() {
                f["description"] = json!(t["description"].as_str().ok_or_else(unsupported)?)
            }
            if !t["strict"].is_null() {
                f["strict"] = json!(t["strict"].as_bool().ok_or_else(unsupported)?)
            }
            tools.push(json!({"type":"function","function":f}))
        }
        if !tools.is_empty() {
            out["tools"] = V::Array(tools)
        }
    }
    let choice = &body["tool_choice"];
    if !choice.is_null() {
        fields(choice, &["type", "name", "disable_parallel_tool_use"])?;
        if choice["type"] != "tool" && !choice["name"].is_null() {
            return Err(unsupported());
        }
        out["tool_choice"] = match choice["type"].as_str() {
            Some("tool") if choice["name"].as_str().is_some_and(|n| names.contains(n)) => {
                json!({"type":"function","function":{"name":choice["name"]}})
            }
            Some("any") if !names.is_empty() => json!("required"),
            Some("auto") => json!("auto"),
            Some("none") => json!("none"),
            _ => return Err(unsupported()),
        };
        if !choice["disable_parallel_tool_use"].is_null() {
            out["parallel_tool_calls"] = json!(
                !choice["disable_parallel_tool_use"]
                    .as_bool()
                    .ok_or_else(unsupported)?
            )
        }
    }
    Ok(())
}
fn history(body: &V) -> Result<Vec<V>> {
    let mut messages = Vec::new();
    if !body["system"].is_null() {
        messages.push(json!({"role":"system","content":text(&body["system"])?}))
    }
    let mut pending = HashSet::new();
    for msg in body["messages"].as_array().ok_or_else(unsupported)? {
        fields(msg, &["role", "content"])?;
        let role = msg["role"]
            .as_str()
            .filter(|s| matches!(*s, "assistant" | "user"))
            .ok_or_else(unsupported)?;
        let content = &msg["content"];
        if content.is_string() {
            if !pending.is_empty() {
                return Err(unsupported());
            }
            messages.push(msg.clone());
            continue;
        }
        let parts = content
            .as_array()
            .filter(|items| !items.is_empty())
            .ok_or_else(unsupported)?;
        let mut calls = Vec::new();
        let mut blocks = Vec::new();
        if role == "assistant" && !pending.is_empty() {
            return Err(unsupported());
        }
        for part in parts {
            match part["type"].as_str() {
                Some("tool_result") if role == "user" && blocks.is_empty() => {
                    fields(part, &["type", "tool_use_id", "content", "is_error"])?;
                    let id = label(&part["tool_use_id"])?;
                    if !pending.remove(id) {
                        return Err(unsupported());
                    }
                    let mut result = if part["content"].is_null() {
                        String::new()
                    } else {
                        text(&part["content"])?
                    };
                    if !part["is_error"].is_null()
                        && part["is_error"].as_bool().ok_or_else(unsupported)?
                    {
                        result = json!({"is_error":true,"content":result}).to_string()
                    }
                    messages.push(json!({"role":"tool","tool_call_id":id,"content":result}))
                }
                Some("tool_use") if role == "assistant" => {
                    fields(part, &["type", "id", "name", "input"])?;
                    let id = label(&part["id"])?;
                    let name = label(&part["name"])?;
                    if !part["input"].is_object() || !pending.insert(id) || calls.len() >= 256 {
                        return Err(unsupported());
                    }
                    calls.push(json!({"type":"function","id":id,"function":{"name":name,"arguments":part["input"].to_string()}}))
                }
                Some("text") if pending.is_empty() => {
                    blocks.push(json!({"type":"text","text":text_block(part)?}))
                }
                Some("image") if role == "user" && pending.is_empty() => blocks.push(image(part)?),
                _ => return Err(unsupported()),
            }
        }
        if role == "user" && !pending.is_empty() {
            return Err(unsupported());
        }
        if blocks.is_empty() && calls.is_empty() {
            continue;
        }
        let content = if blocks.is_empty() {
            V::Null
        } else if blocks.len() == 1 && blocks[0]["type"] == "text" {
            blocks[0]["text"].take()
        } else {
            V::Array(blocks)
        };
        let mut message = json!({"role":role,"content":content});
        if !calls.is_empty() {
            message["tool_calls"] = V::Array(calls)
        }
        messages.push(message)
    }
    if !pending.is_empty() || messages.last().is_none_or(|m| m["role"] == "assistant") {
        return Err(unsupported());
    }
    Ok(messages)
}
pub fn from_messages(r: &Input) -> Result<V> {
    let b = &r.body;
    fields(
        b,
        &[
            "model",
            "messages",
            "system",
            "max_tokens",
            "stop_sequences",
            "stream",
            "temperature",
            "top_p",
            "tool_choice",
            "tools",
        ],
    )?;
    let mut out = json!({"messages":history(b)?,"stream":r.stream,"max_tokens":r.output});
    for key in ["temperature", "top_p"] {
        if !b[key].is_null() {
            out[key] = json!(
                b[key]
                    .as_f64()
                    .filter(|n| (0.0..=1.0).contains(n))
                    .ok_or_else(unsupported)?
            )
        }
    }
    if !b["stop_sequences"].is_null() {
        let stops = b["stop_sequences"]
            .as_array()
            .filter(|a| a.len() <= 4 && a.iter().all(V::is_string))
            .ok_or_else(unsupported)?;
        if !stops.is_empty() {
            out["stop"] = json!(stops)
        }
    }
    tools(b, &mut out)?;
    Ok(out)
}

fn reason(stop: &V, tools: bool) -> &'static str {
    match stop.as_str() {
        Some("length") => "max_tokens",
        Some("content_filter") => "refusal",
        _ if tools => "tool_use",
        _ => "end_turn",
    }
}
fn usage(v: Option<Usage>) -> V {
    let Some(u) = v else { return V::Null };
    json!({"input_tokens":u.input,"cache_read_input_tokens":u.read,"cache_creation_input_tokens":u.write+u.write1h,"output_tokens":u.output})
}
fn message(alias: &str, uid: &str, used: Option<Usage>) -> V {
    json!({"id":format!("msg_{uid}"),"type":"message","role":"assistant","model":alias,"content":[],"stop_reason":null,"stop_sequence":null,"usage":usage(used)})
}
fn returned_label(v: &V) -> Result<&str> {
    label(v).map_err(|_| invalid())
}
fn arguments(raw: &str) -> Result<V> {
    if raw.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str::<V>(raw)
        .ok()
        .filter(V::is_object)
        .ok_or_else(invalid)
}
fn reply_text(value: &V) -> Result<Option<&str>> {
    if !value["content"].is_null() && !value["content"].is_string() {
        return Err(invalid());
    }
    if !value["function_call"].is_null() || !value["audio"].is_null() {
        return Err(invalid());
    }
    Ok(value["content"]
        .as_str()
        .filter(|s| !s.is_empty())
        .or_else(|| value["refusal"].as_str().filter(|s| !s.is_empty())))
}
pub fn as_message(body: &V, alias: &str, uid: &str, used: Option<Usage>) -> Result<V> {
    let choices = body["choices"]
        .as_array()
        .filter(|list| list.len() == 1)
        .ok_or_else(invalid)?;
    let choice = &choices[0];
    let value = &choice["message"];
    let mut output = message(alias, uid, used);
    let mut content = Vec::new();
    if let Some(t) = reply_text(value)? {
        content.push(json!({"type":"text","text":t}))
    }
    let mut seen = HashSet::new();
    if !value["tool_calls"].is_null() {
        for call in value["tool_calls"]
            .as_array()
            .filter(|list| list.len() <= 256)
            .ok_or_else(invalid)?
        {
            let id = returned_label(&call["id"])?;
            if !seen.insert(id) || call["type"] != "function" {
                return Err(invalid());
            }
            let f = &call["function"];
            let input = arguments(f["arguments"].as_str().ok_or_else(invalid)?)?;
            content.push(
                json!({"type":"tool_use","id":id,"name":returned_label(&f["name"])?,"input":input}),
            );
        }
    }
    output["content"] = V::Array(content);
    output["stop_reason"] = json!(reason(&choice["finish_reason"], !seen.is_empty()));
    Ok(output)
}

// Chat can interleave multiple function argument streams. Messages clients
// consume one complete block at a time, so group by index and validate each
// object before emitting it. Never synthesize a second "{}" on completion.
#[derive(Default)]
struct Tool {
    id: String,
    name: String,
    raw: String,
}
#[derive(Default)]
pub struct MessagesStream {
    started: bool,
    text: bool,
    calls: BTreeMap<usize, Tool>,
    bytes: usize,
}
fn event(out: &mut String, body: V) {
    out.push_str("event: ");
    out.push_str(body["type"].as_str().unwrap_or_default());
    out.push_str("\ndata: ");
    out.push_str(&body.to_string());
    out.push_str("\n\n");
}
fn set_label(dest: &mut String, v: &V) -> Result<()> {
    if v.is_null() || v == "" {
        return Ok(());
    }
    let next = returned_label(v)?;
    if dest.is_empty() {
        dest.push_str(next)
    } else if dest != next {
        return Err(invalid());
    }
    Ok(())
}
impl MessagesStream {
    fn start(&mut self, out: &mut String, alias: &str, uid: &str) {
        if !self.started {
            self.started = true;
            event(
                out,
                json!({"type":"message_start","message":message(alias,uid,Some(Usage::default()))}),
            );
        }
    }
    pub fn delta(&mut self, v: &V, alias: &str, uid: &str) -> Result<(String, bool)> {
        let mut out = String::new();
        let Some(choices) = v["choices"].as_array() else {
            if v["usage"].is_object() {
                return Ok((out, false));
            }
            return Err(invalid());
        };
        if choices.len() > 1 {
            return Err(invalid());
        }
        let Some(choice) = choices.first() else {
            return Ok((out, false));
        };
        let delta = &choice["delta"];
        let mut visible = false;
        if let Some(t) = reply_text(delta)? {
            self.start(&mut out, alias, uid);
            if !self.text {
                self.text = true;
                event(
                    &mut out,
                    json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
                )
            }
            event(
                &mut out,
                json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":t}}),
            );
            visible = !t.trim().is_empty();
        }
        if !delta["tool_calls"].is_null() {
            for part in delta["tool_calls"].as_array().ok_or_else(invalid)? {
                let index = part["index"]
                    .as_u64()
                    .filter(|n| *n < 256)
                    .ok_or_else(invalid)? as usize;
                if !part["type"].is_null() && part["type"] != "function" {
                    return Err(invalid());
                }
                let call = self.calls.entry(index).or_default();
                set_label(&mut call.id, &part["id"])?;
                let function = &part["function"];
                set_label(&mut call.name, &function["name"])?;
                if !function["arguments"].is_null() {
                    let s = function["arguments"].as_str().ok_or_else(invalid)?;
                    self.bytes += s.len();
                    if self.bytes > 2 * 1024 * 1024 {
                        return Err(invalid());
                    }
                    call.raw.push_str(s)
                }
            }
        }
        Ok((out, visible))
    }
    pub fn finish(
        &mut self,
        stop: &V,
        alias: &str,
        uid: &str,
        used: Option<Usage>,
    ) -> Result<(String, bool)> {
        let mut out = String::new();
        self.start(&mut out, alias, uid);
        if self.text {
            event(&mut out, json!({"type":"content_block_stop","index":0}))
        }
        let mut ids = HashSet::new();
        for (i, (key, call)) in self.calls.iter().enumerate() {
            if *key != i || call.id.is_empty() || call.name.is_empty() || !ids.insert(&call.id) {
                return Err(invalid());
            }
            arguments(&call.raw)?;
            let index = i + usize::from(self.text);
            let data = if call.raw.trim().is_empty() {
                "{}"
            } else {
                &call.raw
            };
            event(
                &mut out,
                json!({"type":"content_block_start","index":index,"content_block":{"type":"tool_use","name":call.name,"id":call.id,"input":{}}}),
            );
            event(
                &mut out,
                json!({"type":"content_block_delta","index":index,"delta":{"type":"input_json_delta","partial_json":data}}),
            );
            event(&mut out, json!({"type":"content_block_stop","index":index}))
        }
        let tools = !ids.is_empty();
        event(
            &mut out,
            json!({"type":"message_delta","delta":{"stop_reason":reason(stop,tools),"stop_sequence":null},"usage":usage(used)}),
        );
        event(&mut out, json!({"type":"message_stop"}));
        Ok((out, tools))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parallel_blocks_have_matching_results() {
        let valid = json!({"system":[{"type":"text","text":"Answer"}],"messages":[{"role":"user","content":"sum"},{"role":"assistant","content":[{"type":"tool_use","id":"x","name":"number","input":{"a":42}},{"type":"tool_use","id":"y","name":"number","input":{}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"y","content":"2"},{"type":"tool_result","tool_use_id":"x","content":[{"type":"text","text":"42"}]},{"type":"text","text":"Check"}]}]});
        let list = history(&valid).unwrap();
        assert_eq!(list[3]["tool_call_id"], "y");
        assert_eq!(list[4]["content"], "42");
        assert_eq!(list[5]["role"], "user");
        let mut bad = valid;
        bad["messages"][2]["content"][0]["tool_use_id"] = json!("x");
        assert!(history(&bad).is_err());
        assert!(arguments("[]").is_err());
        assert!(arguments("{}{}").is_err());
    }
}
