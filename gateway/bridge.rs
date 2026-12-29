//! Loss-checked protocol conversion. Native requests keep provider-specific fields.
use crate::{
    error::{Error, Result},
    money::Usage,
    request::Input,
    routing::Lane,
};
use serde_json::{Value as V, json};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum Mode {
    Native,
    Claude,
    Google,
    ToResponses,
    ToChat,
    MessagesViaChat,
    Vector,
}
impl Mode {
    pub fn converted(self) -> Option<&'static str> {
        match self {
            Self::ToResponses => Some("responses"),
            Self::ToChat | Self::MessagesViaChat => Some("chat"),
            _ => None,
        }
    }
    pub fn validate(self, r: &Input) -> Result<()> {
        match self {
            Self::Native => Ok(()),
            Self::ToChat => from_responses(r).map(drop),
            Self::MessagesViaChat => crate::messages::from_messages(r).map(drop),
            Self::Vector => {
                let input = &r.body["input"];
                if input.is_string() || input.as_array().is_some_and(|a| a.iter().all(V::is_string))
                {
                    Ok(())
                } else {
                    Err(unsupported())
                }
            }
            other => from_chat(r, other).map(drop),
        }
    }
}
pub fn mode(r: &Input, l: &Lane) -> Mode {
    match (r.endpoint.as_str(), l.provider.as_str(), l.dialect.as_str()) {
        ("messages", "openai", dialect)
            if dialect != "responses" && l.constraints["messagesViaChat"] == true =>
        {
            Mode::MessagesViaChat
        }
        ("chat", "anthropic", _) => Mode::Claude,
        ("chat", "gemini", _) => Mode::Google,
        ("embedding", "gemini", _) => Mode::Vector,
        ("chat", _, "responses") => Mode::ToResponses,
        ("responses", _, "chat") => Mode::ToChat,
        _ => Mode::Native,
    }
}
fn unsupported() -> Error {
    Error::new(
        400,
        "unsupported_conversion",
        "此线路无法完整转换请求，请使用原生协议或其他线路",
    )
}
fn items(v: &V) -> &[V] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn accept(v: &V, keys: &[&str]) -> Result<()> {
    if !v.is_object()
        || v.as_object().is_some_and(|o| {
            o.iter()
                .any(|(k, v)| !v.is_null() && !keys.contains(&k.as_str()))
        })
    {
        return Err(unsupported());
    }
    Ok(())
}
fn copy(src: &V, dst: &mut V, keys: &[&str]) {
    for k in keys {
        if !src[k].is_null() {
            dst[k] = src[k].clone()
        }
    }
}
fn object(s: &V) -> Result<V> {
    serde_json::from_str::<V>(s.as_str().ok_or_else(unsupported)?)
        .ok()
        .filter(V::is_object)
        .ok_or_else(unsupported)
}
fn block(x: &V, mode: Mode, assistant: bool) -> Result<V> {
    if let Some(t) = x.as_str().or_else(|| {
        if x["type"] == "text" {
            x["text"].as_str()
        } else {
            None
        }
    }) {
        return Ok(match mode {
            Mode::Claude => json!({"type":"text","text":t}),
            Mode::Google => json!({"text":t}),
            _ => json!({"type":if assistant{"output_text"}else{"input_text"},"text":t}),
        });
    }
    if x["type"] == "image_url" && !assistant {
        let url = x["image_url"]["url"].as_str().ok_or_else(unsupported)?;
        if mode == Mode::ToResponses {
            return Ok(
                json!({"type":"input_image","image_url":url,"detail":x["image_url"]["detail"].as_str().unwrap_or("auto")}),
            );
        }
        if let Some((mime, data)) = url
            .strip_prefix("data:")
            .and_then(|s| s.split_once(";base64,"))
            && mime.starts_with("image/")
        {
            return Ok(if mode == Mode::Claude {
                json!({"type":"image","source":{"type":"base64","media_type":mime,"data":data}})
            } else {
                json!({"inlineData":{"mimeType":mime,"data":data}})
            });
        }
        if mode == Mode::Claude && url.starts_with("https://") {
            return Ok(json!({"type":"image","source":{"type":"url","url":url}}));
        }
    }
    Err(unsupported())
}
fn convert_messages(b: &V, mode: Mode) -> Result<(Vec<V>, Vec<V>)> {
    let mut messages = vec![];
    let mut system = vec![];
    let mut names = std::collections::HashMap::new();
    for msg in items(&b["messages"]) {
        accept(msg, &["role", "content", "tool_calls", "tool_call_id"])?;
        let role = msg["role"].as_str().ok_or_else(unsupported)?;
        let value = &msg["content"];
        if matches!(role, "system" | "developer") && mode != Mode::ToResponses {
            if !messages.is_empty() {
                return Err(unsupported());
            }
            if value.is_string() {
                system.push(block(value, mode, false)?)
            } else if value.is_array() {
                for part in items(value) {
                    if part["type"] != "text" {
                        return Err(unsupported());
                    }
                    system.push(block(part, mode, false)?)
                }
            } else {
                return Err(unsupported());
            }
            continue;
        }
        if role == "tool" {
            let id = msg["tool_call_id"].as_str().ok_or_else(unsupported)?;
            let result = value.as_str().ok_or_else(unsupported)?;
            messages.push(match mode{
                Mode::Claude=>json!({"role":"user","content":[{"type":"tool_result","tool_use_id":id,"content":result}]}),
                Mode::Google=>json!({"role":"user","parts":[{"functionResponse":{"id":id,"name":names.get(id).ok_or_else(unsupported)?,"response":{"output":result}}}]}),
                _=>json!({"type":"function_call_output","call_id":id,"output":result})
            });
            continue;
        }
        if role == "function" {
            return Err(unsupported());
        }
        let assistant = role == "assistant";
        let mut parts = vec![];
        if value.is_array() {
            for p in items(value) {
                parts.push(block(p, mode, assistant)?)
            }
        } else if !value.is_null() {
            parts.push(block(value, mode, assistant)?)
        }
        if mode == Mode::ToResponses && !parts.is_empty() {
            messages.push(json!({"role":role,"content":parts}))
        }
        for call in items(&msg["tool_calls"]) {
            let id = call["id"].as_str().ok_or_else(unsupported)?;
            let f = &call["function"];
            let name = f["name"].as_str().ok_or_else(unsupported)?;
            let args = &f["arguments"];
            names.insert(id, name);
            match mode {
                Mode::Claude => {
                    parts.push(json!({"type":"tool_use","id":id,"name":name,"input":object(args)?}))
                }
                Mode::Google => {
                    parts.push(json!({"functionCall":{"id":id,"name":name,"args":object(args)?}}))
                }
                _ => messages.push(
                    json!({"type":"function_call","call_id":id,"name":name,"arguments":args}),
                ),
            }
        }
        if mode == Mode::Claude {
            messages.push(json!({"role":role,"content":parts}))
        }
        if mode == Mode::Google {
            messages.push(json!({"role":if assistant{"model"}else{"user"},"parts":parts}))
        }
    }
    if messages.is_empty() {
        return Err(unsupported());
    }
    Ok((messages, system))
}
fn configure_tools(b: &V, mode: Mode, out: &mut V) -> Result<()> {
    let mut defs = vec![];
    if !b["tools"].is_null() && !b["tools"].is_array() {
        return Err(unsupported());
    }
    for tool in items(&b["tools"]) {
        if tool["type"] != "function" {
            return Err(unsupported());
        }
        let f = &tool["function"];
        if !f["name"].is_string() || mode != Mode::ToResponses && f["strict"] == true {
            return Err(unsupported());
        }
        let mut def = json!({"name":f["name"]});
        copy(f, &mut def, &["description"]);
        let schema = if f["parameters"].is_object() {
            f["parameters"].clone()
        } else {
            json!({"type":"object","properties":{}})
        };
        match mode {
            Mode::Claude => def["input_schema"] = schema,
            Mode::Google => def["parameters"] = schema,
            _ => {
                def["type"] = json!("function");
                def["parameters"] = schema;
                copy(f, &mut def, &["strict"])
            }
        }
        defs.push(def)
    }
    if !defs.is_empty() {
        out["tools"] = if mode == Mode::Google {
            json!([{"functionDeclarations":defs}])
        } else {
            json!(defs)
        }
    }
    let choice = &b["tool_choice"];
    if !choice.is_null() {
        let name = choice["function"]["name"].as_str();
        let key = match (choice.as_str(), name) {
            (Some("none"), _) => "none",
            (Some("auto"), _) => "auto",
            (Some("required"), _) | (_, Some(_)) => "any",
            _ => return Err(unsupported()),
        };
        match mode {
            Mode::Claude => {
                out["tool_choice"] = if let Some(name) = name {
                    json!({"type":"tool","name":name})
                } else {
                    json!({"type":key})
                }
            }
            Mode::Google => {
                let mut cfg = json!({"mode":key.to_ascii_uppercase()});
                if let Some(name) = name {
                    cfg["allowedFunctionNames"] = json!([name])
                }
                out["toolConfig"] = json!({"functionCallingConfig":cfg})
            }
            _ => {
                out["tool_choice"] = if let Some(name) = name {
                    json!({"type":"function","name":name})
                } else {
                    choice.clone()
                }
            }
        }
    }
    Ok(())
}
pub fn from_chat(r: &Input, mode: Mode) -> Result<V> {
    let b = &r.body;
    accept(
        b,
        &[
            "model",
            "messages",
            "stream",
            "stream_options",
            "max_tokens",
            "max_completion_tokens",
            "temperature",
            "top_p",
            "n",
            "tools",
            "tool_choice",
            "stop",
            "response_format",
            "seed",
            "user",
            "store",
        ],
    )?;
    let (messages, system) = convert_messages(b, mode)?;
    let mut out = json!({});
    let stop = if b["stop"].is_string() {
        json!([b["stop"]])
    } else {
        b["stop"].clone()
    };
    if !b["seed"].is_null() && mode != Mode::Google || !stop.is_null() && mode == Mode::ToResponses
    {
        return Err(unsupported());
    }
    let format = &b["response_format"];
    match mode {
        Mode::Claude => {
            out = json!({"messages":messages,"max_tokens":r.output,"stream":r.stream});
            if !system.is_empty() {
                out["system"] = json!(system)
            }
            if !stop.is_null() {
                out["stop_sequences"] = stop
            }
            if format["type"] == "json_schema" {
                out["output_config"] = json!({"format":{"type":"json_schema","schema":format["json_schema"]["schema"]}})
            } else if !format.is_null() && format["type"] != "text" {
                return Err(unsupported());
            }
            copy(b, &mut out, &["temperature", "top_p"]);
        }
        Mode::Google => {
            let mut cfg = json!({"maxOutputTokens":r.output});
            copy(b, &mut cfg, &["temperature", "seed"]);
            if !b["top_p"].is_null() {
                cfg["topP"] = b["top_p"].clone()
            }
            if !stop.is_null() {
                cfg["stopSequences"] = stop
            }
            if !format.is_null() && format["type"] != "text" {
                cfg["responseMimeType"] = json!("application/json");
                if format["type"] == "json_schema" {
                    cfg["responseJsonSchema"] = format["json_schema"]["schema"].clone()
                } else if format["type"] != "json_object" {
                    return Err(unsupported());
                }
            }
            out["contents"] = json!(messages);
            out["generationConfig"] = cfg;
            if !system.is_empty() {
                out["systemInstruction"] = json!({"parts":system})
            }
        }
        _ => {
            out = json!({"input":messages,"max_output_tokens":r.output,"stream":r.stream,"store":false});
            copy(b, &mut out, &["temperature", "top_p", "user"]);
            if !format.is_null() {
                let mut f = format.clone();
                if f["type"] == "json_schema" {
                    f = f["json_schema"].take();
                    if !f.is_object() {
                        return Err(unsupported());
                    }
                    f["type"] = json!("json_schema")
                }
                out["text"] = json!({"format":f});
            }
        }
    }
    configure_tools(b, mode, &mut out)?;
    Ok(out)
}
pub fn from_responses(r: &Input) -> Result<V> {
    let b = &r.body;
    accept(
        b,
        &[
            "model",
            "stream",
            "store",
            "input",
            "instructions",
            "max_output_tokens",
            "temperature",
            "top_p",
            "tools",
            "tool_choice",
            "parallel_tool_calls",
            "text",
            "user",
        ],
    )?;
    let mut messages = vec![];
    if let Some(t) = b["instructions"].as_str() {
        messages.push(json!({"role":"system","content":t}))
    }
    let source = &b["input"];
    if source.is_string() {
        messages.push(json!({"role":"user","content":source}))
    }
    for item in items(source) {
        match item["type"].as_str().unwrap_or("message"){
            "message"=>{
                let role=item["role"].as_str().ok_or_else(unsupported)?;
                let mut value=item["content"].clone();
                if let Some(parts)=value.as_array_mut(){
                    for p in parts{
                        *p=match p["type"].as_str(){
                            Some("input_text"|"output_text"|"text")=>json!({"type":"text","text":p["text"]}),
                            Some("input_image")=>json!({"type":"image_url","image_url":{"url":p["image_url"],"detail":p["detail"].as_str().unwrap_or("auto")}}),
                            _=>return Err(unsupported())
                        }
                    }
                }
                messages.push(json!({"role":role,"content":value}))
            },
            "function_call"=>messages.push(json!({"role":"assistant","content":null,"tool_calls":[{"id":item["call_id"],"type":"function","function":{"name":item["name"],"arguments":item["arguments"]}}]})),
            "function_call_output"=>messages.push(json!({"role":"tool","tool_call_id":item["call_id"],"content":item["output"]})),
            _=>return Err(unsupported())
        }
    }
    if messages.is_empty() {
        return Err(unsupported());
    }
    let mut out = json!({"messages":messages,"max_completion_tokens":r.output,"stream":r.stream});
    copy(
        b,
        &mut out,
        &["temperature", "top_p", "parallel_tool_calls", "user"],
    );
    if let Some(tools) = b["tools"].as_array() {
        let mut defs = vec![];
        for t in tools {
            if t["type"] != "function" {
                return Err(unsupported());
            }
            let mut f = json!({});
            copy(t, &mut f, &["name", "description", "parameters", "strict"]);
            defs.push(json!({"type":"function","function":f}))
        }
        out["tools"] = json!(defs)
    }
    if !b["tool_choice"].is_null() {
        let c = &b["tool_choice"];
        out["tool_choice"] = if c.is_string() {
            c.clone()
        } else if c["type"] == "function" {
            json!({"type":"function","function":{"name":c["name"]}})
        } else {
            return Err(unsupported());
        }
    }
    let f = &b["text"]["format"];
    if !f.is_null() {
        let mut schema = json!({});
        copy(f, &mut schema, &["name", "schema", "strict", "description"]);
        out["response_format"] = if f["type"] == "json_schema" {
            json!({"type":"json_schema","json_schema":schema})
        } else {
            f.clone()
        };
    }
    Ok(out)
}
pub fn chat_usage(u: Usage) -> V {
    json!({"prompt_tokens":u.total_in(),"completion_tokens":u.output,"total_tokens":u.total_in()+u.output,"prompt_tokens_details":{"cached_tokens":u.read,"cache_creation_tokens":u.write+u.write1h}})
}
pub fn response_usage(u: Usage) -> V {
    json!({"input_tokens":u.total_in(),"output_tokens":u.output,"total_tokens":u.total_in()+u.output,"input_tokens_details":{"cached_tokens":u.read}})
}
pub fn finish(reason: &V, tools: bool) -> &'static str {
    if tools {
        return "tool_calls";
    }
    match reason.as_str() {
        Some("MAX_TOKENS" | "max_tokens" | "incomplete" | "length") => "length",
        Some("SAFETY" | "RECITATION" | "refusal" | "content_filter") => "content_filter",
        _ => "stop",
    }
}
pub fn as_chat(mode: Mode, body: &V, alias: &str, uid: &str, usage: Option<Usage>) -> V {
    let mut text = String::new();
    let mut reasoning = String::new();
    let mut calls = vec![];
    let (parts, reason) = match mode {
        Mode::Claude => (&body["content"], &body["stop_reason"]),
        Mode::Google => (
            &body["candidates"][0]["content"]["parts"],
            &body["candidates"][0]["finishReason"],
        ),
        _ => (&body["output"], &body["status"]),
    };
    for p in items(parts) {
        if p["type"] == "message" {
            for c in items(&p["content"]) {
                text.push_str(
                    c["text"]
                        .as_str()
                        .or_else(|| c["refusal"].as_str())
                        .unwrap_or_default(),
                )
            }
        } else if p["type"] == "thinking" || p["thought"] == true {
            reasoning.push_str(
                p["thinking"]
                    .as_str()
                    .or_else(|| p["text"].as_str())
                    .unwrap_or_default(),
            )
        } else if let Some(t) = p["text"].as_str() {
            text.push_str(t)
        }
        let f = &p["functionCall"];
        if p["type"] == "function_call" || p["type"] == "tool_use" || f.is_object() {
            let (id, name, arguments) = if f.is_object() {
                (&f["id"], &f["name"], json!(f["args"].to_string()))
            } else if p["type"] == "tool_use" {
                (&p["id"], &p["name"], json!(p["input"].to_string()))
            } else {
                (&p["call_id"], &p["name"], p["arguments"].clone())
            };
            let id = id
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("call_{uid}_{}", calls.len()));
            calls.push(
                json!({"id":id,"type":"function","function":{"name":name,"arguments":arguments}}),
            )
        }
    }
    let mut message = json!({"role":"assistant","content":text});
    if !reasoning.is_empty() {
        message["reasoning_content"] = json!(reasoning)
    }
    let stop = finish(reason, !calls.is_empty());
    if !calls.is_empty() {
        message["tool_calls"] = json!(calls)
    }
    let mut out = json!({"object":"chat.completion","id":format!("chatcmpl-{uid}"),"model":alias,"created":crate::db::now()/1000,"choices":[{"index":0,"message":message,"finish_reason":stop}]});
    if let Some(u) = usage {
        out["usage"] = chat_usage(u)
    }
    out
}
pub fn as_response(message: &V, reason: &V, alias: &str, uid: &str, usage: Option<Usage>) -> V {
    let mut output = vec![];
    if let Some(text) = message["content"].as_str() {
        output.push(json!({"type":"message","id":format!("msg_{uid}"),"role":"assistant","status":"completed","content":[{"type":"output_text","text":text,"annotations":[]}]}))
    }
    for (i, t) in items(&message["tool_calls"]).iter().enumerate() {
        output.push(json!({"type":"function_call","id":format!("fc_{uid}_{i}"),"status":"completed","call_id":t["id"],"name":t["function"]["name"],"arguments":t["function"]["arguments"]}))
    }
    json!({"id":format!("resp_{uid}"),"object":"response","status":if reason=="length"{"incomplete"}else{"completed"},"model":alias,"created_at":crate::db::now()/1000,"output":output,"usage":usage.map(response_usage)})
}
