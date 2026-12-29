//! Distinguish an empty provider success from useful output. Never parse the
//! user's payload for this decision, and never retry an explicit safety block.
use crate::error::Error;
use serde_json::Value as V;

pub fn text(v: &V) -> bool {
    v.as_str().is_some_and(|s| !s.trim().is_empty())
}
fn array(v: &V, f: impl FnMut(&V) -> bool) -> bool {
    v.as_array().is_some_and(|a| a.iter().any(f))
}
fn call(v: &V) -> bool {
    text(&v["name"]) || text(&v["arguments"]) || text(&v["custom"]["input"])
}
pub fn part(v: &V) -> bool {
    if text(v) {
        return true;
    }
    if !v.is_object() {
        return false;
    }
    if [
        "text",
        "content",
        "thinking",
        "reasoning_content",
        "reasoning",
        "refusal",
        "partial_json",
        "arguments",
        "output_text",
        "transcript",
    ]
    .iter()
    .any(|k| text(&v[k]))
    {
        return true;
    }
    if ["content", "parts", "summary"]
        .iter()
        .any(|k| array(&v[k], part))
    {
        return true;
    }
    if array(&v["tool_calls"], |c| {
        call(&c["function"]) || call(&c["custom"]) || text(&c["id"])
    }) || call(&v["function_call"])
        || call(&v["functionCall"])
        || text(&v["audio"]["data"])
        || text(&v["audio"]["transcript"])
        || text(&v["inlineData"]["data"])
        || text(&v["executableCode"]["code"])
        || text(&v["codeExecutionResult"]["output"])
        || text(&v["image_url"]["url"])
        || text(&v["image_url"])
        || array(&v["images"], part)
    {
        return true;
    }
    match v["type"].as_str() {
        Some(
            "tool_use" | "server_tool_use" | "function_call" | "custom_tool_call" | "mcp_call",
        ) => call(v),
        Some("image_generation_call") => text(&v["result"]),
        Some("computer_call") => v["action"].is_object(),
        Some("redacted_thinking") => text(&v["data"]),
        Some("reasoning") => text(&v["encrypted_content"]),
        _ => false,
    }
}
pub fn filtered(reason: &V) -> bool {
    matches!(
        reason.as_str(),
        Some(
            "content_filter"
                | "refusal"
                | "SAFETY"
                | "RECITATION"
                | "PROHIBITED_CONTENT"
                | "BLOCKLIST"
                | "SPII"
                | "IMAGE_SAFETY"
        )
    )
}
pub fn empty(block: bool) -> Error {
    if block {
        Error::new(
            422,
            "content_filtered",
            "上游拦截了请求，未产生可用结果，本次不扣费",
        )
    } else {
        Error::new(502, "empty_response", "上游未返回可用结果，本次不扣费")
    }
}
pub fn image(v: &V) -> bool {
    let url = v["url"].as_str().unwrap_or("").trim();
    if text(&v["b64_json"])
        || url.starts_with("data:image/")
            && url
                .split_once(',')
                .is_some_and(|(_, body)| !body.trim().is_empty())
    {
        return true;
    }
    matches!(url::Url::parse(url),Ok(u) if matches!(u.scheme(),"http"|"https") && u.host_str().is_some())
}
pub fn inspect(ep: &str, b: &V) -> Option<Error> {
    let c = &b["choices"][0];
    let g = &b["candidates"][0];
    let (present, blocked) = match ep {
        "chat" | "completion" => (
            array(&b["choices"], |x| part(&x["message"]) || text(&x["text"])),
            filtered(&c["finish_reason"]),
        ),
        "messages" => (array(&b["content"], part), filtered(&b["stop_reason"])),
        "responses" => (
            array(&b["output"], part) || text(&b["output_text"]),
            filtered(&b["incomplete_details"]["reason"]),
        ),
        "generate" => (
            array(&b["candidates"], |x| part(&x["content"])),
            filtered(&g["finishReason"]) || text(&b["promptFeedback"]["blockReason"]),
        ),
        "image" | "imageEdit" => (array(&b["data"], image), false),
        _ => return None,
    };
    (!present).then(|| empty(blocked))
}

// TTFT already includes token one. Very short single-frame replies cannot
// provide a reliable decoding rate and must not dominate adaptive routing.
pub fn speed(first: Option<i64>, n: i64, elapsed: i64) -> Option<f64> {
    let span = elapsed - first?;
    (span >= 50 && n > 1).then(|| ((n - 1) as f64 * 10000.0 / span as f64).round() / 10.0)
}

pub fn trace(headers: &axum::http::HeaderMap, key: &str) -> Option<String> {
    [
        "x-request-id",
        "request-id",
        "x-amzn-requestid",
        "x-goog-request-id",
        "x-ms-request-id",
    ]
    .iter()
    .filter_map(|h| headers.get(*h)?.to_str().ok())
    .find(|s| {
        (6..=96).contains(&s.len())
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_:.".contains(&c))
            && (key.is_empty() || !s.contains(key))
            && !s.to_ascii_lowercase().contains("sk-")
            && !s.contains("nk_")
            && !["nmg_", "reg_", "join_", "recover_"]
                .iter()
                .any(|prefix| s.contains(prefix))
            && !s.starts_with("eyJ")
    })
    .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn meaningful_and_empty() {
        for msg in [
            json!({"role":"assistant","content":" \n "}),
            json!({"role":"assistant","tool_calls":[]}),
            json!({"content":[{"text":""}]}),
        ] {
            assert!(!part(&msg));
        }
        for msg in [
            json!({"content":[{"text":"hi"}]}),
            json!({"tool_calls":[{"function":{"name":"add"}}]}),
            json!({"refusal":"no"}),
            json!({"reasoning_content":"step"}),
            json!({"type":"tool_use","name":"test"}),
            json!({"functionCall":{"name":"add"}}),
            json!({"audio":{"data":"xyz"}}),
        ] {
            assert!(part(&msg));
        }
        assert_eq!(
            inspect("responses", &json!({"output":[]})).unwrap().code,
            "empty_response"
        );
        assert_eq!(
            inspect(
                "generate",
                &json!({"promptFeedback":{"blockReason":"SAFETY"}})
            )
            .unwrap()
            .code,
            "content_filtered"
        );
        assert_eq!(
            inspect("image", &json!({"data":[{"url":" "}]}))
                .unwrap()
                .code,
            "empty_response"
        );
        assert!(inspect("image", &json!({"data":[{"b64_json":"eA=="}]})).is_none());
        assert!(inspect("rerank", &json!({"results":[]})).is_none());
    }
    #[test]
    fn precise_speed_and_trace() {
        assert_eq!(speed(Some(60), 3, 160), Some(20.0));
        assert_eq!(speed(Some(60), 1, 300), None);
        assert_eq!(speed(Some(60), 400, 61), None);
        for v in [
            "sk-secretkey",
            "Bearer abc123",
            "http://example.org",
            "req-private-value",
        ] {
            let mut h = axum::http::HeaderMap::new();
            h.insert("x-request-id", v.parse().unwrap());
            assert!(trace(&h, "private-value").is_none());
        }
    }
}
