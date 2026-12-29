//! Narrow event vocabulary for a realtime conversation. Never let the client
//! pick an upstream model, a stored resource, a function or a transcription job.
use crate::{
    error::{Error, Result},
    money::Usage,
    server::json_body,
};
use serde_json::{Value as V, json};

pub(super) const REPLIES: usize = 8;
const TOTAL: usize = 8 * 1024 * 1024;

fn bad() -> Error {
    Error::invalid("实时事件或参数不受支持，请使用文本或音频会话")
}
fn malformed() -> Error {
    Error::new(502, "realtime_event", "上游返回了无法识别的实时事件")
}
pub(super) fn limit() -> Error {
    Error::new(429, "realtime_limit", "已达到本次会话上限，请重新连接")
}

fn only(v: &V, fields: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.keys().all(|k| fields.contains(&k.as_str())))
}
fn string(v: &V, n: usize) -> bool {
    v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= n)
}
fn id(v: &V) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() <= 128
            && !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
    })
}
fn audio(v: &V) -> bool {
    v.as_str().is_some_and(|s| {
        !s.is_empty()
            && s.len() % 4 == 0
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
    })
}
fn sound(settings: &V) -> bool {
    if !only(settings, &["input", "output"]) {
        return false;
    }
    for (side, cfg) in settings.as_object().unwrap() {
        if side == "input" {
            if !only(cfg, &["format", "noise_reduction", "turn_detection"]) {
                return false;
            }
            if let Some(value) = cfg.get("noise_reduction")
                && !value.is_null()
                && (!only(value, &["type"])
                    || !matches!(value["type"].as_str(), Some("near_field" | "far_field")))
            {
                return false;
            }
            if let Some(vad) = cfg.get("turn_detection")
                && !vad.is_null()
                && (!only(
                    vad,
                    &[
                        "type",
                        "threshold",
                        "prefix_padding_ms",
                        "silence_duration_ms",
                        "eagerness",
                        "create_response",
                        "interrupt_response",
                        "idle_timeout_ms",
                    ],
                ) || !matches!(vad["type"].as_str(), Some("server_vad" | "semantic_vad"))
                    || vad
                        .as_object()
                        .is_some_and(|v| v.values().any(|v| v.is_array() || v.is_object())))
            {
                return false;
            }
        } else if !only(cfg, &["format", "voice", "speed"])
            || cfg.get("voice").is_some_and(|v| !id(v))
            || cfg.get("speed").is_some_and(|v| !v.is_number())
        {
            return false;
        }
        if let Some(f) = cfg.get("format")
            && (!only(f, &["type", "rate"])
                || !matches!(
                    f["type"].as_str(),
                    Some("audio/pcm" | "audio/pcmu" | "audio/pcma")
                )
                || f.get("rate").is_some_and(|r| r != 24000))
        {
            return false;
        }
    }
    true
}

fn options(v: &V, session: bool, alias: &str) -> bool {
    (!session
        || (v.get("type").is_none_or(|s| s == "realtime")
            && v.get("model").is_none_or(|s| s == alias)))
        && v.get("instructions")
            .is_none_or(|s| s.as_str().is_some_and(|s| s.len() <= 32 * 1024))
        && v.get("max_output_tokens")
            .is_none_or(|n| n.as_u64().is_some_and(|n| (1..=4096).contains(&n)))
        && v.get("audio").is_none_or(sound)
        && v.get("output_modalities").is_none_or(|m| {
            m.as_array()
                .is_some_and(|a| a.len() == 1 && (a[0] == "text" || a[0] == "audio"))
        })
        && v.get("tools")
            .is_none_or(|m| m.as_array().is_some_and(Vec::is_empty))
        && v.get("tool_choice").is_none_or(|s| s == "none")
}

fn item(v: &V) -> bool {
    only(v, &["id", "type", "role", "content"])
        && v["type"] == "message"
        && v["role"] == "user"
        && v.get("id").is_none_or(id)
        && v["content"].as_array().is_some_and(|a| {
            (1..=32).contains(&a.len())
                && a.iter().all(|part| match part["type"].as_str() {
                    Some("input_text") => {
                        only(part, &["type", "text"]) && string(&part["text"], 64 * 1024)
                    }
                    Some("input_audio") => only(part, &["type", "audio"]) && audio(&part["audio"]),
                    _ => false,
                })
        })
}

#[derive(Default)]
struct Volume {
    bytes: usize,
    frames: usize,
}
impl Volume {
    fn add(&mut self, n: usize) -> Result<()> {
        self.bytes += n;
        self.frames += 1;
        if self.bytes > TOTAL || self.frames > 10000 {
            return Err(limit());
        }
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Session {
    inbound: Volume,
    outbound: Volume,
    creates: usize,
    started: usize,
    pub(super) replies: usize,
    pub(super) missing: usize,
    usage: Usage,
}
impl Session {
    pub(super) fn client(&mut self, raw: &str, alias: &str) -> Result<String> {
        self.inbound.add(raw.len())?;
        let mut e = json_body(raw.as_bytes())?;
        if e.get("event_id").is_some_and(|v| !id(v)) {
            return Err(bad());
        }
        let ok = match e["type"].as_str() {
            Some("session.update") => {
                let v = &e["session"];
                let ok = only(&e, &["type", "event_id", "session"])
                    && only(
                        v,
                        &[
                            "type",
                            "model",
                            "audio",
                            "instructions",
                            "output_modalities",
                            "max_output_tokens",
                            "tools",
                            "tool_choice",
                        ],
                    )
                    && options(v, true, alias);
                if ok && let Some(object) = e["session"].as_object_mut() {
                    object.remove("model");
                }
                ok
            }
            Some("conversation.item.create") => {
                only(&e, &["type", "event_id", "item", "previous_item_id"])
                    && e.get("previous_item_id")
                        .is_none_or(|v| v.is_null() || id(v))
                    && item(&e["item"])
            }
            Some("conversation.item.truncate") => {
                only(
                    &e,
                    &[
                        "type",
                        "event_id",
                        "item_id",
                        "content_index",
                        "audio_end_ms",
                    ],
                ) && id(&e["item_id"])
                    && e["content_index"].is_u64()
                    && e["audio_end_ms"].is_u64()
            }
            Some("conversation.item.delete") => {
                only(&e, &["type", "event_id", "item_id"]) && id(&e["item_id"])
            }
            Some("input_audio_buffer.append") => {
                only(&e, &["type", "event_id", "audio"]) && audio(&e["audio"])
            }
            Some("input_audio_buffer.commit" | "input_audio_buffer.clear") => {
                only(&e, &["type", "event_id"])
            }
            Some("response.cancel") => {
                only(&e, &["type", "event_id", "response_id"])
                    && e.get("response_id").is_none_or(id)
            }
            Some("response.create") => {
                if self.creates.max(self.started) >= REPLIES {
                    return Err(limit());
                }
                self.creates += 1;
                only(&e, &["type", "event_id", "response"])
                    && e.get("response").is_none_or(|v| {
                        only(
                            v,
                            &[
                                "audio",
                                "instructions",
                                "output_modalities",
                                "max_output_tokens",
                                "tools",
                                "tool_choice",
                            ],
                        ) && options(v, false, alias)
                    })
            }
            _ => false,
        };
        if ok { Ok(e.to_string()) } else { Err(bad()) }
    }

    pub(super) fn totals(&self) -> Option<Usage> {
        (self.replies > self.missing).then_some(self.usage)
    }
    fn record(&mut self, usage: &V) {
        self.replies += 1;
        let mut v = usage.clone();
        // Realtime calls them input_token_details and output_token_details.
        if let Some(map) = v.as_object_mut() {
            for (src, dst) in [
                ("input_token_details", "input_tokens_details"),
                ("output_token_details", "output_tokens_details"),
            ] {
                if let Some(d) = map.remove(src) {
                    map.insert(dst.into(), d);
                }
            }
        }
        let Some(u) = Usage::read_from("openai", &v) else {
            self.missing += 1;
            return;
        };
        let mut next = self.usage;
        next.input += u.input;
        next.read += u.read;
        next.output += u.output;
        next.write += u.write;
        next.write1h += u.write1h;
        next.detail.audio_read += u.detail.audio_read;
        next.detail.audio_input += u.detail.audio_input;
        next.detail.audio_output += u.detail.audio_output;
        next.detail.reasoning += u.detail.reasoning;
        next.detail.ambiguous_media |= u.detail.ambiguous_media;
        if !next.valid() {
            self.missing += 1;
            return;
        }
        self.usage = next;
    }

    pub(super) fn server(&mut self, raw: &str, alias: &str, first: bool) -> Result<Option<String>> {
        self.outbound.add(raw.len())?;
        let mut e = json_body(raw.as_bytes()).map_err(|_| malformed())?;
        let event = e["type"].as_str().ok_or_else(malformed)?;
        if event == "error" {
            return Err(Error::new(
                502,
                "realtime_rejected",
                "上游未接受实时会话或事件，已结束连接",
            ));
        }
        if (event == "session.created") != first {
            return Err(malformed());
        }
        match event {
            "rate_limits.updated" => return Ok(None),
            "session.created" | "session.updated" => {
                if !e["session"].is_object() {
                    return Err(malformed());
                }
                e["session"]["model"] = json!(alias);
            }
            "response.created" => {
                self.started += 1;
                if self.started > REPLIES {
                    return Err(limit());
                }
            }
            "response.done" => {
                if !e["response"].is_object() {
                    return Err(malformed());
                }
                if self.replies >= REPLIES {
                    return Err(limit());
                }
                self.record(&e["response"]["usage"]);
                if e["response"]["status_details"]["error"].is_object() {
                    e["response"]["status_details"]["error"] =
                        json!({"code":"realtime_rejected","message":"本轮响应未能完成"});
                }
            }
            _ if event.starts_with("conversation.")
                || event.starts_with("input_audio_buffer.")
                || event.starts_with("response.") => {}
            _ => return Err(malformed()),
        }
        redact(&mut e, alias);
        Ok(Some(e.to_string()))
    }
}
fn redact(v: &mut V, alias: &str) {
    match v {
        V::Array(a) => {
            for item in a {
                redact(item, alias)
            }
        }
        V::Object(map) => {
            for k in [
                "api_key",
                "authorization",
                "client_secret",
                "secret",
                "token",
                "prompt",
                "tracing",
                "metadata",
                "error_details",
                "request_id",
                "provider",
                "organization",
            ] {
                map.remove(k);
            }
            for (k, item) in map.iter_mut() {
                if k == "model" {
                    *item = json!(alias);
                } else {
                    redact(item, alias);
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_audio_and_text_but_blocks_side_effects() {
        let mut s = Session::default();
        let msg = json!({"type":"session.update","session":{"type":"realtime","model":"alias","audio":{"input":{"format":{"type":"audio/pcm","rate":24000},"turn_detection":{"type":"server_vad"}},"output":{"voice":"marin"}}}});
        assert!(
            !s.client(&msg.to_string(), "alias")
                .unwrap()
                .contains("model")
        );
        assert!(
            s.client(
                r#"{"type":"input_audio_buffer.append","audio":"AAEC"}"#,
                "alias"
            )
            .is_ok()
        );
        for part in [
            json!({"model":"other"}),
            json!({"prompt":{"id":"ref"}}),
            json!({"tools":[{"type":"mcp"}]}),
            json!({"audio":{"input":{"transcription":{"model":"another"}}}}),
        ] {
            assert!(
                s.client(
                    &json!({"type":"session.update","session":part}).to_string(),
                    "alias"
                )
                .is_err()
            );
        }
        for _ in 0..REPLIES {
            assert!(s.client(r#"{"type":"response.create"}"#, "alias").is_ok());
        }
        assert!(s.client(r#"{"type":"response.create"}"#, "alias").is_err());
    }

    #[test]
    fn relays_only_aliases_and_tracks_real_multi_turn_usage() {
        let mut s = Session::default();
        let result=s.server(r#"{"type":"session.created","session":{"model":"hidden","client_secret":{"value":"hidden"}}}"#,"demo",true).unwrap().unwrap();
        assert!(result.contains("demo") && !result.contains("hidden"));
        assert!(
            s.server(r#"{"type":"rate_limits.updated"}"#, "demo", false)
                .unwrap()
                .is_none()
        );
        assert!(
            !s.server(
                r#"{"type":"error","error":{"message":"hidden"}}"#,
                "demo",
                false
            )
            .unwrap_err()
            .message
            .contains("hidden")
        );
        let reply = r#"{"type":"response.done","response":{"usage":{"input_tokens":36,"input_token_details":{"cached_tokens":8,"audio_tokens":14,"cached_tokens_details":{"audio_tokens":4}},"output_tokens":9,"output_token_details":{"audio_tokens":6}}}}"#;
        for _ in 0..2 {
            s.server(reply, "demo", false).unwrap();
        }
        s.server(r#"{"type":"response.done","response":{}}"#, "demo", false)
            .unwrap();
        let u = s.totals().unwrap();
        assert_eq!(
            (s.replies, s.missing, u.input, u.output, u.read),
            (3, 1, 56, 18, 16)
        );
        assert_eq!(
            (
                u.detail.audio_input,
                u.detail.audio_output,
                u.detail.audio_read
            ),
            (20, 12, 8)
        );
    }
}
