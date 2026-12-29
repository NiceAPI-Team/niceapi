//! DeepSeek standalone web tools. Caller input is JSON for one fixed public
//! API. NiceAPI never opens a socket to a requested web page.
use crate::{
    adapter::{self, Reply},
    db::Store,
    error::{Error, Result, flag, number},
    money::Usage,
    network::{Network, public_ip},
    request::Input,
    routing::Lane,
};
use axum::{Json, response::IntoResponse};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::RequestBuilder;
use serde_json::{Value as V, json};
use std::time::Duration;
use url::{Host, Url};
use zeroize::Zeroizing;

const SEARCH: &str = "toolsSearch";
const FETCH: &str = "toolsFetch";

pub fn model(ep: &str) -> Option<&'static str> {
    match ep {
        SEARCH => Some("deepseek-search"),
        FETCH => Some("deepseek-fetch"),
        _ => None,
    }
}

fn endpoint(ep: &str) -> Result<&'static str> {
    match ep {
        SEARCH => Ok("https://api.deepseek.com/v1/tools/search"),
        FETCH => Ok("https://api.deepseek.com/v1/tools/fetch"),
        _ => Err(Error::missing()),
    }
}

pub(crate) fn official(base: &str) -> bool {
    matches!(
        base,
        "https://api.deepseek.com" | "https://api.deepseek.com/v1"
    )
}

fn rate_valid(rate: &V) -> Result<()> {
    if !matches!(rate["mode"].as_str(), Some("request" | "free"))
        || ["fees", "batch", "serviceBps"]
            .iter()
            .any(|k| !rate[*k].is_null())
    {
        return Err(Error::invalid(
            "独立搜索与网页提取只支持免费或按次计价，请移除附加费、批处理和服务档",
        ));
    }
    Ok(())
}

pub fn validate_model(kind: &str, name: &str, rate: &V) -> Result<()> {
    let Some(fixed) = model(kind) else {
        return Ok(());
    };
    if name != fixed {
        return Err(Error::invalid(format!("该工具使用固定模型名 {fixed}")));
    }
    rate_valid(rate)
}

pub fn validate_lane(db: &Store, kind: &str, id: &str, remote: &str, cost: &V) -> Result<()> {
    let Some(fixed) = model(kind) else {
        return Ok(());
    };
    if !cost.is_null() {
        rate_valid(cost)?
    }
    let row=db.one("SELECT provider,url,secret,limits AS 'limits:json' FROM channels WHERE id=? AND archived=0",[id])?;
    let sealed = row["secret"].as_str().unwrap_or_default();
    if remote != fixed
        || row["provider"] != "openai"
        || !official(row["url"].as_str().unwrap_or_default())
        || row["limits"]["profile"]
            .as_str()
            .is_some_and(|p| !p.is_empty())
        || row["limits"]["quotaProject"]
            .as_str()
            .is_some_and(|p| !p.is_empty())
        || sealed.is_empty()
        || Zeroizing::new(db.vault.open(sealed, id)?).is_empty()
    {
        return Err(Error::invalid(format!(
            "请选择带密钥的 DeepSeek 官方 OpenAI 兼容渠道，上游名固定为 {fixed}"
        )));
    }
    Ok(())
}

pub fn eligible(ep: &str, l: &Lane) -> bool {
    model(ep) == Some(l.remote.as_str())
        && l.provider == "openai"
        && official(&l.base)
        && l.profile.is_empty()
        && l.quota_project.is_empty()
        && matches!(l.dialect.as_str(), "" | "native")
        && !l.key.is_empty()
        && l.key.bytes().all(|b| b.is_ascii_graphic())
}

fn invalid_url() -> Error {
    Error::new(
        400,
        "public_page_required",
        "请提供公开 HTTPS 地址，移除端口、登录信息、片段或签名参数，不接受内网和 IP 地址",
    )
}
fn page(raw: &str) -> Result<Url> {
    if raw.len() > 8192
        || raw.contains(['\\', '#'])
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(invalid_url());
    }
    let url = Url::parse(raw).map_err(|_| invalid_url())?;
    let Some(Host::Domain(host)) = url.host() else {
        return Err(invalid_url());
    };
    let authority = raw
        .strip_prefix("https://")
        .and_then(|p| p.split(['/', '?']).next())
        .ok_or_else(invalid_url)?;
    if !authority.eq_ignore_ascii_case(host)
        || !host.contains('.')
        || host.len() > 253
        || host.split('.').any(|s| {
            s.is_empty()
                || s.len() > 63
                || s.starts_with('-')
                || s.ends_with('-')
                || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        || [
            ".localhost",
            ".local",
            ".internal",
            ".arpa",
            ".home",
            ".lan",
            ".onion",
            ".localdomain",
            ".corp",
        ]
        .iter()
        .any(|suffix| host.ends_with(*suffix))
        || url.query_pairs().any(|(k, v)| {
            let name = k.to_ascii_lowercase().replace(['-', '_'], "");
            [
                "token",
                "signature",
                "credential",
                "secret",
                "password",
                "apikey",
                "authorization",
                "session",
                "accesskey",
                "xamz",
                "xgoog",
            ]
            .iter()
            .any(|part| name.contains(*part))
                || matches!(
                    name.as_str(),
                    "key"
                        | "sig"
                        | "auth"
                        | "code"
                        | "url"
                        | "redirect"
                        | "redirecturi"
                        | "next"
                        | "returnto"
                )
                || v.contains("://")
                || v.starts_with("//")
                || v.contains('\\')
                || v.chars().any(char::is_control)
        })
    {
        return Err(invalid_url());
    }
    Ok(url)
}

const IMAGE_LIMIT: usize = 4 * 1024 * 1024;
fn bad_image() -> Error {
    Error::invalid(
        "图片需为单个公开 HTTPS 地址或不含前缀的标准 Base64 图片，支持 PNG、JPEG、GIF、WebP，解码后最多 4 MiB",
    )
}

fn region(v: &V) -> Result<V> {
    let bad = || Error::invalid("裁剪区域需使用 0 到 1 的相对坐标，且右下角必须大于左上角");
    if v.as_object().is_none_or(|o| {
        o.keys()
            .any(|k| !matches!(k.as_str(), "x_min" | "x_max" | "y_min" | "y_max"))
    }) {
        return Err(bad());
    }
    let at = |k: &str, default: f64| match v.get(k) {
        None => Ok(default),
        Some(value) => value
            .as_f64()
            .filter(|f| (0.0..=1.0).contains(f))
            .ok_or_else(bad),
    };
    let (left, right, top, bottom) = (
        at("x_min", 0.)?,
        at("x_max", 1.)?,
        at("y_min", 0.)?,
        at("y_max", 1.)?,
    );
    if left >= right || top >= bottom {
        return Err(bad());
    }
    Ok(json!({"x_min":left,"x_max":right,"y_min":top,"y_max":bottom}))
}
fn image(v: &V) -> Result<V> {
    if v.as_object().is_none_or(|o| {
        o.keys()
            .any(|k| !matches!(k.as_str(), "url" | "base64" | "region"))
    }) {
        return Err(bad_image());
    }
    let mut result = match (v.get("url"), v.get("base64")) {
        (Some(V::String(url)), None) => {
            page(url)?;
            json!({"url":url})
        }
        (None, Some(V::String(raw))) => {
            // Bound allocation before decoding, and check the decoded length
            // again to account for the final Base64 quartet.
            if raw.len() > IMAGE_LIMIT.div_ceil(3) * 4 {
                return Err(bad_image());
            }
            let bytes = STANDARD.decode(raw).map_err(|_| bad_image())?;
            if !(12..=IMAGE_LIMIT).contains(&bytes.len())
                || !(bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                    || bytes.starts_with(b"\xff\xd8\xff")
                    || bytes.starts_with(b"GIF87a")
                    || bytes.starts_with(b"GIF89a")
                    || bytes.starts_with(b"RIFF") && bytes[8..12] == *b"WEBP")
            {
                return Err(bad_image());
            }
            json!({"base64":raw})
        }
        _ => return Err(bad_image()),
    };
    if let Some(crop) = v.get("region") {
        result["region"] = region(crop)?
    }
    Ok(result)
}

fn query(b: &V, k: &str) -> Result<String> {
    let value = b[k]
        .as_str()
        .filter(|s| {
            s.len() <= 40_000
                && s.chars().count() <= 10_000
                && !s.trim().is_empty()
                && !s
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
        })
        .ok_or_else(|| Error::invalid(format!("{k} 需要 1 至 10000 个字符，不能全为空白")))?;
    Ok(value.to_owned())
}

fn body(ep: &str, b: &V) -> Result<V> {
    let name = model(ep).ok_or_else(Error::missing)?;
    if b.get("model").is_some_and(|v| v != name) || flag(b, "stream", false)? {
        return Err(Error::invalid(
            "搜索和网页提取按固定工具名授权，不可指定其他模型或流式响应",
        ));
    }
    let known = if ep == SEARCH {
        &[
            "model",
            "stream",
            "query",
            "count",
            "type",
            "need_content",
            "ori_question",
            "localization",
            "image",
        ][..]
    } else {
        &["model", "stream", "url"][..]
    };
    if b.as_object()
        .is_none_or(|m| m.keys().any(|k| !known.contains(&k.as_str())))
    {
        return Err(Error::invalid(
            "包含不支持的工具字段，请移除额外模型、请求头、参数或凭据",
        ));
    }
    if ep == FETCH {
        let raw = b["url"].as_str().ok_or_else(invalid_url)?;
        page(raw)?;
        return Ok(json!({"url":raw}));
    }
    let kind = match b.get("type") {
        None => "text",
        Some(v) => v
            .as_str()
            .filter(|k| matches!(*k, "text" | "text_to_image" | "image_to_image"))
            .ok_or_else(|| {
                Error::invalid(
                    "支持 text 文字搜索、text_to_image 以文搜图和 image_to_image 以图搜图",
                )
            })?,
    };
    let count = number(b, "count", 10, 1, 50)?;
    let content = flag(b, "need_content", false)?;
    let mut out = json!({"type":kind,"count":count,"need_content":content});
    if kind == "image_to_image" {
        out["image"] = image(&b["image"])?
    } else if b.get("image").is_some() {
        return Err(Error::invalid("只有 image_to_image 模式可以提交图片"));
    }
    if kind != "image_to_image" || b.get("query").is_some() {
        out["query"] = json!(query(b, "query")?)
    }
    if !b["ori_question"].is_null() {
        out["ori_question"] = json!(query(b, "ori_question")?)
    }
    if b.get("localization").is_some_and(|v| v != "") {
        return Err(Error::invalid(
            "请移除 localization，网关不会将访客 IP 传给搜索服务",
        ));
    }
    Ok(out)
}

pub fn prepare(r: &mut Input, m: &mut V) -> Result<(String, i64)> {
    let ep = r.endpoint.as_str();
    if model(ep) != Some(r.alias.as_str())
        || m["kind"] != ep
        || m["name"] != r.alias.as_str()
        || r.stream
        || r.counting
        || !r.files.is_empty()
    {
        return Err(Error::invalid(
            "仅允许固定工具名、单条 JSON 请求和非流式响应",
        ));
    }
    validate_model(ep, &r.alias, &m["rate"])?;
    r.body = body(ep, &r.body)?;
    r.input = 0;
    r.output = 0;
    Ok((String::new(), 1))
}

// Resolve only after key, model, price and quota authorization. Reject mixed
// public/private answers. The gateway makes no HTTP connection to this host.
fn public_answers(mut iter: impl Iterator<Item = std::net::SocketAddr>) -> bool {
    iter.next().is_some_and(|a| public_ip(a.ip())) && iter.all(|a| public_ip(a.ip()))
}
pub async fn preflight(r: &Input) -> Result<()> {
    let target = match r.endpoint.as_str() {
        FETCH => r.body["url"].as_str().ok_or_else(invalid_url)?,
        SEARCH => match r.body["image"]["url"].as_str() {
            Some(url) => url,
            None => return Ok(()),
        },
        _ => return Err(Error::missing()),
    };
    let url = page(target)?;
    // A fully qualified DNS name avoids appending local search domains.
    let host = format!("{}.", url.host_str().ok_or_else(invalid_url)?);
    let addresses =
        tokio::time::timeout(Duration::from_secs(3), tokio::net::lookup_host((host, 443)))
            .await
            .map_err(|_| invalid_url())?
            .map_err(|_| invalid_url())?;
    if !public_answers(addresses) {
        return Err(invalid_url());
    }
    Ok(())
}

pub fn build(net: &Network, r: &Input, l: &Lane) -> Result<RequestBuilder> {
    let ep = r.endpoint.as_str();
    if !eligible(ep, l) || model(ep) != Some(r.alias.as_str()) || r.stream || !r.files.is_empty() {
        return Err(Error::invalid("工具仅支持 DeepSeek 官方固定接口"));
    }
    net.normalize(&l.base)?;
    let payload = body(ep, &r.body)?;
    Ok(net
        .public_client()
        .post(endpoint(ep)?)
        .timeout(Duration::from_secs(l.timeout.clamp(2, 60)))
        .bearer_auth(l.key.as_str())
        .json(&payload))
}

fn parsed(ep: &str, b: &V, requested: &V) -> Result<(V, Usage)> {
    if !b.is_object() || !b["error"].is_null() {
        return Err(adapter::invalid());
    }
    let mut usage = Usage::default();
    if ep == FETCH {
        let content = b["content"].as_str().ok_or_else(adapter::invalid)?;
        let title = b["title"].as_str().unwrap_or_default();
        usage.detail.web_fetch = i64::from(!content.trim().is_empty());
        return Ok((json!({"title":title,"content":content}), usage));
    }
    let kind = requested["type"].as_str().unwrap_or("text");
    if ep != SEARCH || b.get("type").is_some_and(|v| v != kind) {
        return Err(adapter::invalid());
    }
    let list = b["results"]
        .as_array()
        .filter(|a| a.len() <= 50)
        .ok_or_else(adapter::invalid)?;
    let mut rows = Vec::with_capacity(list.len());
    for row in list {
        if !row["title"].is_string() || !row["url"].is_string() {
            return Err(adapter::invalid());
        }
        let mut clean = json!({});
        for field in [
            "title",
            "url",
            "snippet",
            "summary",
            "site_name",
            "site_icon",
            "date",
            "rerank_score",
            "authority",
        ] {
            if let Some(v) = row
                .get(field)
                .filter(|v| v.is_string() || v.is_number() || v.is_null())
            {
                clean[field] = v.clone()
            }
        }
        if kind == "text" {
            clean["content"] = json!(row["content"].as_str().unwrap_or_default())
        } else {
            let mut parts = Vec::new();
            for x in row["content"].as_array().into_iter().flatten() {
                match x["type"].as_str() {
                    Some("text") => parts.push(json!({
                        "type": "text",
                        "text": x["text"].as_str().unwrap_or_default()
                    })),
                    Some("image") => parts.push(json!({
                        "type": "image",
                        "img_url": x["img_url"].as_str(),
                        "img_alt": x["img_alt"].as_str()
                    })),
                    _ => {}
                }
            }
            clean["content"] = V::Array(parts);
            let image = &row["image"];
            if image.is_object() {
                clean["image"] = json!({"originurl":image["originurl"].as_str(),"image_alt":image["image_alt"].as_str(),
                    "url":image["url"].as_str(),"thumbnail_url":image["thumbnail_url"].as_str()})
            }
        }
        rows.push(clean)
    }
    usage.detail.web_search = i64::from(!rows.is_empty());
    Ok((json!({"type":kind,"results":rows}), usage))
}

pub async fn decode(response: reqwest::Response, r: &Input) -> Result<Reply> {
    if response.status().as_u16() != 200 {
        return Err(adapter::invalid());
    }
    let data = adapter::limited(response, 12 << 20).await?;
    let b: V = serde_json::from_slice(&data).map_err(|_| adapter::invalid())?;
    let (clean, usage) = parsed(&r.endpoint, &b, &r.body)?;
    Ok(Reply {
        response: Json(clean).into_response(),
        usage: Some(usage),
        issue: None,
        model: None,
        remote: None,
    })
}

#[cfg(test)]
#[path = "search_tools_tests.rs"]
mod tests;
