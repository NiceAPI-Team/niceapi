//! Dify and Coze applications are isolated per invocation. There are no
//! client-controlled upstream users, conversations, attachment URLs or bots.
use super::{Error, Frame, Output, Result, Usage, V, accept, invalid, json, unsupported};
use std::collections::HashSet;

fn plain(v: &V) -> Result<String> {
    let mut out = String::new();
    if let Some(text) = v.as_str() {
        out.push_str(text)
    } else if let Some(parts) = v.as_array() {
        for part in parts {
            accept(part, &["type", "text"])?;
            if part["type"] != "text" {
                return Err(unsupported());
            }
            out.push_str(part["text"].as_str().ok_or_else(unsupported)?)
        }
    }
    if out.trim().is_empty() || out.len() > 128 * 1024 {
        return Err(unsupported());
    }
    Ok(out)
}
pub(super) fn chat(b: &V, profile: &str, bot: &str, user: &str) -> Result<V> {
    accept(
        b,
        &[
            "model",
            "stream",
            "stream_options",
            "max_tokens",
            "max_completion_tokens",
            "messages",
            "user",
            "n",
            "store",
            "response_format",
        ],
    )?;
    if !b["response_format"].is_null() && b["response_format"]["type"] != "text"
        || b["store"] == true
    {
        return Err(unsupported());
    }
    let msgs = b["messages"].as_array().ok_or_else(unsupported)?;
    if profile == "dify" {
        if msgs.len() != 1 || msgs[0]["role"] != "user" {
            return Err(Error::new(
                400,
                "unsupported_conversion",
                "Dify 应用仅接收一条用户消息，应用提示词请在 Dify 设置",
            ));
        }
        accept(&msgs[0], &["role", "content"])?;
        return Ok(json!({
            "query":plain(&msgs[0]["content"])?,"inputs":{},"response_mode":"streaming",
            "user":user,"auto_generate_name":false
        }));
    }
    if profile != "coze"
        || msgs.is_empty()
        || msgs.len() > 50
        || msgs.last().is_none_or(|m| m["role"] != "user")
    {
        return Err(unsupported());
    }
    let mut history = Vec::with_capacity(msgs.len());
    for msg in msgs {
        accept(msg, &["role", "content"])?;
        let kind = match msg["role"].as_str() {
            Some("user") => "question",
            Some("assistant") => "answer",
            _ => return Err(unsupported()),
        };
        history.push(json!({"role":msg["role"],"type":kind,"content":plain(&msg["content"])?,"content_type":"text"}))
    }
    Ok(
        json!({"bot_id":bot,"user_id":user,"stream":true,"auto_save_history":false,"additional_messages":history}),
    )
}
pub(super) struct Events {
    dify: bool,
    seen: HashSet<String>,
}
impl Events {
    pub(super) fn new(profile: &str) -> Self {
        Self {
            dify: profile == "dify",
            seen: HashSet::new(),
        }
    }
    pub(super) fn process(&mut self, frame: Frame, out: &mut Output) -> Result<()> {
        if frame.event == "ping" || frame.data.trim() == "ping" {
            return Ok(());
        }
        let data: V = serde_json::from_str(&frame.data).map_err(|_| invalid())?;
        if !data.is_object() || !data["error"].is_null() || frame.event == "error" {
            return Err(invalid());
        }
        if self.dify {
            match data["event"].as_str() {
                Some("message" | "agent_message") => {
                    let text = data["answer"].as_str().ok_or_else(invalid)?;
                    if !text.is_empty() {
                        out.delta(json!({"content":text}))
                    }
                }
                Some("message_end") => {
                    let used = Usage::read_from("openai", &data["metadata"]["usage"]);
                    out.finish("stop", used)
                }
                Some("error" | "message_replace" | "workflow_paused") => return Err(invalid()),
                Some("workflow_finished") if data["data"]["status"] == "failed" => {
                    return Err(invalid());
                }
                // Never expose retrieval metadata, chains of thought, private
                // workflow outputs, or generated file links.
                _ => {}
            }
            return Ok(());
        }
        match frame.event.as_str() {
            "conversation.message.delta" | "conversation.message.completed"
                if data["type"] == "answer" =>
            {
                if data["role"] != "assistant" || data["content_type"] != "text" {
                    return Err(invalid());
                }
                let id = data["id"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 128)
                    .ok_or_else(invalid)?;
                let text = data["content"].as_str().ok_or_else(invalid)?;
                if text.is_empty() || frame.event.ends_with(".completed") && self.seen.contains(id)
                {
                    return Ok(());
                }
                let first = self.seen.insert(id.into());
                if self.seen.len() > 128 {
                    return Err(invalid());
                }
                if first && self.seen.len() > 1 {
                    out.delta(json!({"content":"\n\n"}))
                }
                out.delta(json!({"content":text}))
            }
            "conversation.chat.completed" => {
                if data["status"] != "completed"
                    || data["last_error"]["code"].as_i64().is_some_and(|v| v != 0)
                {
                    return Err(invalid());
                }
                let u = &data["usage"];
                let used = Usage::read_from(
                    "openai",
                    &json!({"prompt_tokens":u["input_count"],"completion_tokens":u["output_count"]}),
                );
                out.finish("stop", used)
            }
            "conversation.chat.failed"
            | "conversation.chat.requires_action"
            | "conversation.chat.canceled"
            | "conversation.chat.cancelled"
            | "done" => return Err(invalid()),
            _ => {}
        }
        Ok(())
    }
}
