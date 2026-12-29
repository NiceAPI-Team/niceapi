//! Project-level content checks run before routing and before money is held.
//! A redaction record is a set of counters, never a copy of user input.
use crate::error::{Error, Result};
use regex::Regex;
use serde_json::{Value as V, json};
use std::sync::LazyLock;

struct Rule {
    category: &'static str,
    name: &'static str,
    expression: Regex,
    tag: &'static str,
}
static RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    [
        (
            "secrets",
            "key",
            r"(?:(?-u:\b)(?:nk_|sk-|rk-|gh[pousr]_|github_pat_|AIza)[a-zA-Z0-9_.-]{16,}|(?:nmg_[A-Za-z0-9_-]{16}\.|(?:recover|join|reg)_)[A-Za-z0-9_-]{43})",
            "[KEY]",
        ),
        (
            "secrets",
            "bearer",
            r"(?i)\bBearer[ \t]+[a-zA-Z0-9_./+=-]{12,}",
            "[BEARER]",
        ),
        (
            "contact",
            "email",
            r"[a-zA-Z0-9_%+.-]{1,64}@[a-zA-Z0-9.-]{1,189}\.[a-zA-Z]{2,63}\b",
            "[EMAIL]",
        ),
        (
            "contact",
            "phone",
            r"(?:\+?86[ -]?)?1[3-9][0-9][ -]?[0-9]{4}[ -]?[0-9]{4}",
            "[PHONE]",
        ),
    ]
    .into_iter()
    .map(|(category, name, re, tag)| Rule {
        category,
        name,
        expression: Regex::new(re).expect("valid pattern"),
        tag,
    })
    .collect()
});
fn sensitive() -> Error {
    Error::new(403, "sensitive_input", "输入包含受保护的信息，请移除后重试")
}
fn opaque() -> Error {
    Error::new(
        403,
        "uninspectable_input",
        "文本保护无法检查文件或上游会话内容",
    )
}
fn enabled(policy: &V, k: &str) -> bool {
    matches!(policy[k].as_str(), Some("mask" | "block"))
}
struct Scanner<'a> {
    policy: &'a V,
    count: usize,
    bytes: usize,
    result: V,
}
impl Scanner<'_> {
    fn walk(&mut self, v: &mut V, key: &str, level: usize, sealed: bool) -> Result<()> {
        self.count += 1;
        if level > 48 || self.count > 30_000 {
            return Err(Error::new(413, "inspection_limit", "文本检查达到结构上限"));
        }
        match v {
            V::String(input) => {
                self.bytes += input.len();
                if self.bytes > 1_048_576 {
                    return Err(Error::new(
                        413,
                        "inspection_limit",
                        "文本保护单次最多检查 1 MiB",
                    ));
                }
                if enabled(self.policy, "secrets") && input.contains("PRIVATE KEY-----") {
                    return Err(sensitive());
                }
                for rule in RULES.iter().filter(|r| enabled(self.policy, r.category)) {
                    if rule.name == "email" && !input.contains('@') {
                        continue;
                    }
                    let n = rule.expression.find_iter(input).count() as i64;
                    if n == 0 {
                        continue;
                    }
                    if sealed
                        || self.policy[rule.category] != "mask"
                        || !matches!(
                            key,
                            "input"
                                | "prompt"
                                | "text"
                                | "content"
                                | "instructions"
                                | "system"
                                | "query"
                                | "documents"
                                | "description"
                                | "output"
                        )
                    {
                        return Err(sensitive());
                    }
                    *input = rule.expression.replace_all(input, rule.tag).into_owned();
                    self.result[rule.name] = json!(self.result[rule.name].as_i64().unwrap_or(0) + n)
                }
            }
            V::Array(items) => {
                for item in items {
                    self.walk(item, key, level + 1, sealed)?
                }
            }
            V::Object(o) => {
                if matches!(
                    o.get("type").and_then(V::as_str),
                    Some(
                        "image"
                            | "image_url"
                            | "input_image"
                            | "input_audio"
                            | "input_file"
                            | "document"
                            | "item_reference"
                            | "file_search"
                    )
                ) {
                    return Err(opaque());
                }
                for (name, value) in o {
                    self.walk(&mut json!(name), "", level + 1, true)?;
                    if !value.is_null()
                        && matches!(
                            name.as_str(),
                            "image_url"
                                | "imageUrl"
                                | "image"
                                | "audio_url"
                                | "video_url"
                                | "inlineData"
                                | "inline_data"
                                | "fileData"
                                | "file_data"
                                | "audio"
                                | "input_audio"
                                | "file_id"
                                | "media"
                                | "source"
                                | "attachment"
                                | "attachments"
                                | "cachedContent"
                                | "cached_content"
                                | "signature"
                        )
                    {
                        return Err(opaque());
                    }
                    self.walk(
                        value,
                        name,
                        level + 1,
                        sealed
                            || matches!(
                                name.as_str(),
                                "tools"
                                    | "functions"
                                    | "tool_calls"
                                    | "tool_choice"
                                    | "response_format"
                                    | "arguments"
                                    | "functionCall"
                                    | "functionResponse"
                                    | "metadata"
                            ),
                    )?
                }
            }
            _ => {}
        }
        Ok(())
    }
}
pub fn apply(policy: &V, endpoint: &str, body: &mut V) -> Result<V> {
    if policy["stateless"] == true
        && (endpoint == "realtime"
            || body["store"] == true
            || [
                "previous_response_id",
                "conversation",
                "cachedContent",
                "cached_content",
            ]
            .iter()
            .any(|&k| !body[k].is_null()))
    {
        return Err(Error::new(
            403,
            "stateless_required",
            "该项目仅允许无状态调用",
        ));
    }
    if !enabled(policy, "secrets") && !enabled(policy, "contact") {
        return Ok(json!({}));
    }
    if matches!(
        endpoint,
        "transcription" | "translation" | "imageEdit" | "realtime"
    ) || !body["previous_response_id"].is_null()
    {
        return Err(opaque());
    }
    let mut scan = Scanner {
        policy,
        count: 0,
        bytes: 0,
        result: json!({}),
    };
    scan.walk(body, "", 0, false)?;
    Ok(scan.result)
}
#[test]
fn account_credentials_in_text() {
    for prefix in ["nmg_0123456789abcdef.", "recover_", "join_", "reg_"] {
        let raw = format!("这里是{prefix}{}", "x".repeat(43));
        let mut value = json!({"messages":[{"role":"user","content":raw}]});
        assert!(apply(&json!({"secrets":"block"}), "chat", &mut value).is_err());
        assert_eq!(
            apply(&json!({"secrets":"mask"}), "chat", &mut value).unwrap()["key"],
            1
        );
        assert_eq!(value["messages"][0]["content"], "这里是[KEY]");
    }
}
#[test]
fn mask_text_only() {
    let policy = json!({"contact":"mask"});
    let mut value = json!({"messages":[{"role":"user","content":"email: test@example.org"}]});
    assert_eq!(apply(&policy, "chat", &mut value).unwrap()["email"], 1);
    assert_eq!(value["messages"][0]["content"], "email: [EMAIL]");
    let mut metadata = json!({"metadata":{"text":"test@example.org"}});
    assert!(apply(&policy, "chat", &mut metadata).is_err());
}
