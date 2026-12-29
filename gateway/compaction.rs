//! Standalone Responses compaction. Unlike input counting it is a billable operation.
//! Never inject decoding defaults, and do not store a compaction id as a response link.
use crate::error::{Error, Result};
use serde_json::Value as V;

pub fn validate(body: &mut V, model: &V) -> Result<()> {
    if model["tuning"]["allowCompact"] != true {
        return Err(Error::new(
            403,
            "compaction_disabled",
            "此模型未开放原生上下文压缩",
        ));
    }
    let p = body
        .as_object_mut()
        .ok_or_else(|| Error::invalid("无效的压缩参数"))?;
    for k in ["stream", "store", "background"] {
        if p.get(k).is_some_and(|v| !v.is_null() && v != false) {
            return Err(Error::invalid("上下文压缩只支持同步请求，不能启用存储"));
        }
        p.remove(k);
    }
    if p.keys().any(|k| {
        !matches!(
            k.as_str(),
            "model"
                | "input"
                | "instructions"
                | "previous_response_id"
                | "prompt_cache_key"
                | "tools"
                | "reasoning"
                | "text"
                | "parallel_tool_calls"
                | "truncation"
        )
    }) {
        return Err(Error::invalid(
            "请移除压缩接口不支持的字段，例如输出上限、采样参数或外部资源引用",
        ));
    }
    if p.get("input").is_some_and(|v| {
        !v.is_null()
            && !v.as_str().is_some_and(|s| !s.trim().is_empty())
            && !v
                .as_array()
                .is_some_and(|a| (1..=4096).contains(&a.len()) && a.iter().all(V::is_object))
    }) {
        return Err(Error::invalid("input 应为非空文本或最多 4096 个上下文条目"));
    }
    if ["instructions", "prompt_cache_key", "previous_response_id"]
        .iter()
        .any(|k| p.get(*k).is_some_and(|v| !v.is_null() && !v.is_string()))
    {
        return Err(Error::invalid("指令、缓存标识和续接标识需为字符串"));
    }
    if p.get("tools").is_some_and(|v| {
        !v.is_null()
            && v.as_array().is_none_or(|a| {
                a.len() > 256
                    || a.iter().any(|t| {
                        !matches!(
                            t["type"].as_str(),
                            Some("function" | "custom" | "namespace")
                        )
                    })
            })
    }) {
        return Err(Error::invalid(
            "压缩时只接受本地工具声明，请移除托管工具和外部连接",
        ));
    }
    Ok(())
}
pub fn valid_reply(v: &V) -> bool {
    v["object"] == "response.compaction"
        && v["output"].as_array().is_some_and(|a| {
            a.iter().all(V::is_object)
                && a.iter().any(|d| {
                    d["type"] == "compaction"
                        && d["encrypted_content"]
                            .as_str()
                            .is_some_and(|s| !s.trim().is_empty())
                })
        })
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn requires_a_real_compaction_item() {
        let mut body = json!({"object":"response.compaction","output":[{"type":"message"}]});
        assert!(!valid_reply(&body));
        body["output"][0] = json!({"type":"compaction","encrypted_content":" "});
        assert!(!valid_reply(&body));
        body["output"][0]["encrypted_content"] = json!("opaque");
        assert!(valid_reply(&body));
    }
}
