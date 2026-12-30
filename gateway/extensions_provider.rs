//! Provider presets are a small, closed set of transport differences.
//! Protocol selection, conversion, accounting and routing stay shared.
//! Only the operator can approve a local origin. Cloud credentials are
//! bound to an exact service, protocol and base path at save and use time.
use crate::{
    error::{Error, Result},
    network::Network,
};
use reqwest::{RequestBuilder, header::HeaderValue};
use serde_json::Value as V;
use url::Url;

#[path = "extensions_vertex.rs"]
pub mod vertex;

pub fn app(profile: &str) -> bool {
    matches!(profile, "dify" | "coze")
}
pub fn via_chat(profile: &str) -> bool {
    app(profile) || profile == "bedrock"
}
pub fn vertex(profile: &str) -> bool {
    matches!(profile, "vertex" | "vertex-sa")
}
fn bedrock_host(host: &str) -> bool {
    let Some(region) = host
        .strip_prefix("bedrock-runtime.")
        .and_then(|v| v.strip_suffix(".amazonaws.com"))
    else {
        return false;
    };
    let parts = region.split('-').collect::<Vec<_>>();
    (3..=4).contains(&parts.len())
        && parts[0].len() == 2
        && parts[..parts.len() - 1]
            .iter()
            .all(|s| !s.is_empty() && s.len() <= 12 && s.bytes().all(|b| b.is_ascii_lowercase()))
        && parts
            .last()
            .is_some_and(|s| s.len() == 1 && s.as_bytes()[0].is_ascii_digit())
}

pub fn validate_key(profile: &str, raw: &str) -> Result<()> {
    if profile == "vertex-sa" {
        return vertex::validate(raw);
    }
    if !raw.bytes().all(|b| b.is_ascii_graphic())
        || raw.starts_with('{') && (vertex(profile) || via_chat(profile))
    {
        return Err(Error::invalid(
            "请填写正确的上游凭据，不附加 Bearer 前缀或 JSON 外壳",
        ));
    }
    Ok(())
}

// Apps choose a private prompt, tools and generation limits. A token ceiling
// derived from the caller's text would not cover this hidden work.
pub fn validate_billing(profile: &str, rate: &V, cost: &V, dialect: &str) -> Result<()> {
    if via_chat(profile) && dialect == "responses" {
        return Err(Error::invalid(
            "该渠道通过 Chat Completions 适配，不能指定 Responses 上游",
        ));
    }
    if app(profile)
        && [rate, cost].iter().any(|r| {
            !r.is_null()
                && (!matches!(r["mode"].as_str(), Some("request" | "free"))
                    || !r["fees"].is_null()
                    || !r["serviceBps"].is_null())
        })
    {
        return Err(Error::invalid(
            "Dify / Coze 的提示词与输出上限由应用控制，请在销售和采购侧都选择按次或免费，移除附加费与服务档",
        ));
    }
    Ok(())
}

pub struct Endpoint<'a> {
    base: &'a str,
    provider: &'a str,
    profile: &'a str,
    quota_project: &'a str,
}
fn azure_host(host: &str) -> bool {
    [".openai.azure.com", ".services.ai.azure.com"]
        .iter()
        .any(|suffix| {
            host.strip_suffix(suffix).is_some_and(|name| {
                (1..=63).contains(&name.len())
                    && !name.starts_with('-')
                    && !name.ends_with('-')
                    && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
        })
}
fn project_id(s: &str) -> bool {
    (6..=30).contains(&s.len())
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && !s.ends_with('-')
        && s.bytes()
            .all(|c| c == b'-' || c.is_ascii_lowercase() || c.is_ascii_digit())
}
impl<'a> Endpoint<'a> {
    pub fn bind(
        net: &Network,
        provider: &'a str,
        base: &'a str,
        profile: &'a str,
        quota_project: &'a str,
    ) -> Result<Self> {
        let endpoint = Self {
            base,
            provider,
            profile,
            quota_project,
        };
        if profile != "gemini-oauth" && !quota_project.is_empty() {
            return Err(Error::invalid("只有 Gemini OAuth 渠道接受配额项目"));
        }
        if profile.is_empty() {
            return Ok(endpoint);
        }
        let url = Url::parse(base).map_err(|_| Error::invalid("上游地址无效"))?;
        if url.query().is_some()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(Error::invalid("基础地址不得包含认证信息、查询参数或片段"));
        }
        let host = url.host_str().unwrap_or("");
        let cloud = url.scheme() == "https" && url.port().is_none();
        match profile {
            "vertex" | "vertex-sa" => {
                if provider != "gemini" || !cloud || !vertex::origin(host, url.path()) {
                    return Err(Error::invalid(
                        "请填写 Vertex AI 官方地址，项目、地区与 publishers/google 路径需匹配",
                    ));
                }
            }
            "bedrock" => {
                if provider != "openai" || !cloud || !bedrock_host(host) || url.path() != "/" {
                    return Err(Error::invalid(
                        "Bedrock 需要对应区域的官方 HTTPS 运行时根地址",
                    ));
                }
            }
            "mj" => {
                let local = matches!(url.host(),Some(url::Host::Ipv4(ip)) if ip.is_loopback())
                    || matches!(url.host(),Some(url::Host::Ipv6(ip)) if ip.is_loopback());
                if provider != "openai"
                    || !url.path().ends_with("/mj")
                    || !(url.scheme() == "https" || local && net.approved_origin(&url))
                {
                    return Err(Error::invalid("MJ 任务网关请填写以 /mj 结尾的 HTTPS 地址"));
                }
            }
            "fal-kling" if provider == "openai" && base == crate::jobs::vendors::FAL => (),
            "coze" => {
                if provider != "openai"
                    || !cloud
                    || !matches!(host, "api.coze.com" | "api.coze.cn")
                    || url.path() != "/v3"
                {
                    return Err(Error::invalid(
                        "扣子请使用 https://api.coze.cn/v3 或 https://api.coze.com/v3",
                    ));
                }
            }
            "dify" => {
                let local = matches!(url.host(),Some(url::Host::Ipv4(ip)) if ip.is_loopback())
                    || matches!(url.host(),Some(url::Host::Ipv6(ip)) if ip.is_loopback());
                let approved = net.approved_origin(&url) && (url.scheme() == "https" || local);
                if provider != "openai"
                    || url.path() != "/v1"
                    || !(cloud && host == "api.dify.ai" || approved)
                {
                    return Err(Error::invalid(
                        "Dify 请使用 https://api.dify.ai/v1 或在 NICEAPI_ALLOW_ORIGINS 明确批准的 HTTPS / 本机环回服务，路径限定 /v1",
                    ));
                }
            }
            "azure" | "azure-entra" => {
                if provider != "openai" || !cloud || !azure_host(host) || url.path() != "/openai/v1"
                {
                    return Err(Error::invalid(
                        "Azure 请使用资源的官方 HTTPS 地址，以 /openai/v1 结尾，无需 api-version",
                    ));
                }
            }
            "ollama" => {
                if provider != "openai" || !net.approved_origin(&url) || url.path() != "/v1" {
                    return Err(Error::invalid(
                        "Ollama 请使用已在 NICEAPI_ALLOW_ORIGINS 中明确批准的服务来源，基础地址以 /v1 结尾",
                    ));
                }
            }
            "openrouter" => {
                if provider != "openai"
                    || !cloud
                    || host != "openrouter.ai"
                    || url.path() != "/api/v1"
                {
                    return Err(Error::invalid(
                        "OpenRouter 需要官方地址 https://openrouter.ai/api/v1",
                    ));
                }
            }
            "gemini-oauth" => {
                if provider != "gemini"
                    || !cloud
                    || host != "generativelanguage.googleapis.com"
                    || !matches!(url.path(), "/v1" | "/v1beta")
                {
                    return Err(Error::invalid(
                        "Gemini OAuth 请使用官方 generativelanguage.googleapis.com 的 /v1 或 /v1beta 地址",
                    ));
                }
                if !project_id(quota_project) {
                    return Err(Error::invalid(
                        "请填写 6 至 30 位 Google Cloud 项目 ID，只用小写字母、数字和连字符，并以字母开头",
                    ));
                }
            }
            _ => return Err(Error::invalid("不支持的渠道接入方式")),
        }
        Ok(endpoint)
    }
    pub fn catalog_url(&self) -> String {
        if self.profile == "ollama" {
            // The native tag list exposes locally installed models, not
            // arbitrary remote models a proxy may advertise on /v1/models.
            format!("{}/api/tags", self.base.trim_end_matches("/v1"))
        } else {
            format!("{}/models", self.base)
        }
    }
    pub fn authorize(&self, req: RequestBuilder, key: &str) -> Result<RequestBuilder> {
        if self.profile.is_empty() {
            return Ok(super::authorized(req, self.provider, key));
        }
        if self.profile == "ollama" {
            if !key.is_empty() {
                return Err(Error::invalid("本地 Ollama 不接收上游密钥"));
            }
            return Ok(req);
        }
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Error::new(
                400,
                "credential_required",
                "此接入方式需要有效凭据",
            ));
        }
        let sensitive = |s: &str| -> Result<HeaderValue> {
            let mut value =
                HeaderValue::from_str(s).map_err(|_| Error::invalid("上游认证信息无效"))?;
            value.set_sensitive(true);
            Ok(value)
        };
        Ok(match self.profile {
            "azure" => req.header("api-key", sensitive(key)?),
            "azure-entra" | "openrouter" | "vertex" | "bedrock" | "dify" | "coze" => {
                req.bearer_auth(key)
            }
            // Service-account JSON must never be a bearer credential.
            "vertex-sa" => return Err(Error::internal()),
            "gemini-oauth" => req
                .bearer_auth(key)
                .header("x-goog-user-project", sensitive(self.quota_project)?),
            _ => return Err(Error::internal()),
        })
    }
    pub fn check_request(&self, body: &V) -> Result<()> {
        if self.profile == "openrouter" && !body["models"].is_null() {
            return Err(Error::invalid(
                "此渠道不支持由请求指定备用模型，请使用已发布的模型名",
            ));
        }
        Ok(())
    }
}
pub fn check_inventory(profile: &str) -> Result<()> {
    if matches!(
        profile,
        "vertex" | "vertex-sa" | "bedrock" | "dify" | "coze" | "mj" | "fal-kling"
    ) {
        return Err(Error::new(
            400,
            "manual_upstream",
            "此渠道需在模型与定价中手填上游 ID，不使用模型目录。请保存后在检测台验证。",
        ));
    }
    Ok(())
}

pub fn validate_lane(profile: &str, kind: &str, upstream: &str) -> Result<()> {
    if kind == "mj" || profile == "mj" {
        return if profile == "mj" && kind == "mj" && upstream == "midjourney" {
            Ok(())
        } else {
            Err(Error::invalid(
                "MJ 任务渠道仅用于 MJ 模型，上游 ID 固定为 midjourney",
            ))
        };
    }
    if profile == "fal-kling" {
        return if kind == "video" && upstream == "kling-2.6-pro" {
            Ok(())
        } else {
            Err(Error::invalid(
                "可灵 2.6 文生视频使用 video 类型，上游 ID 固定为 kling-2.6-pro",
            ))
        };
    }
    if profile.is_empty() {
        return Ok(());
    }
    if matches!(profile, "azure" | "azure-entra")
        && !upstream
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(Error::invalid(
            "Azure 上游模型请填写该资源所用的部署名称，勿填完整地址",
        ));
    }
    if (via_chat(profile) || vertex(profile)) && kind != "chat" {
        return Err(Error::invalid("此渠道仅支持对话模型，请另外配置其他接口"));
    }
    let plain = |s: &str| {
        s.starts_with(|c: char| c.is_ascii_alphanumeric())
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    match profile {
        "coze"
            if !(5..=32).contains(&upstream.len())
                || !upstream.bytes().all(|b| b.is_ascii_digit()) =>
        {
            return Err(Error::invalid("扣子请填写 5 至 32 位数字的智能体 ID"));
        }
        "dify" if upstream != "app" => {
            return Err(Error::invalid("Dify 应用由渠道密钥绑定，上游名固定为 app"));
        }
        "vertex" | "vertex-sa" if !plain(upstream) => {
            return Err(Error::invalid("Vertex 请只填写 Google 模型 ID"));
        }
        "bedrock" if upstream.matches(':').count() > 1 || !upstream.split(':').all(plain) => {
            return Err(Error::invalid(
                "请填写 Bedrock 基础模型或推理配置文件 ID，不支持 ARN 或资源路径",
            ));
        }
        _ => {}
    }
    // Asynchronous video status requests use a different vendor API.
    if kind == "video" {
        return Err(Error::invalid("所选接入方式不支持该视频任务协议"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        adapter,
        request::{Chain, Input},
        routing::Lane,
    };
    use reqwest::Request;
    use serde_json::json;
    use zeroize::Zeroizing;
    const AZURE: &str = "https://example-resource.openai.azure.com/openai/v1";
    const GOOGLE: &str = "https://generativelanguage.googleapis.com/v1beta";
    const ROUTER: &str = "https://openrouter.ai/api/v1";
    const CREDENTIAL: &str = "offline-test-only";

    fn lane(base: &str, profile: &str) -> Lane {
        let google = profile == "gemini-oauth";
        Lane {
            base: base.into(),
            profile: profile.into(),
            provider: if google { "gemini" } else { "openai" }.into(),
            quota_project: if google { "test-project" } else { "" }.into(),
            remote: match profile {
                "openrouter" => "provider/model",
                "gemini-oauth" => "gemini-demo",
                _ => "service-deployment",
            }
            .into(),
            key: Zeroizing::new(CREDENTIAL.to_owned()),
            id: "test".into(),
            name: "Test".into(),
            dialect: "native".into(),
            cost: None,
            timeout: 15,
            version: 1,
            parallel: 5,
            rpm: 0,
            tpm: 0,
            weight: 1,
            priority: 1,
            constraints: V::Null,
        }
    }
    fn assert_headers(req: &Request, profile: &str) {
        let h = req.headers();
        assert!(!h.contains_key("x-goog-api-key"));
        assert!(!h.contains_key("x-api-key"));
        if profile == "azure" {
            assert_eq!(h["api-key"], CREDENTIAL);
            assert!(h["api-key"].is_sensitive());
            assert!(!h.contains_key("authorization"));
        } else {
            assert_eq!(h["authorization"], format!("Bearer {CREDENTIAL}"));
            assert!(!h.contains_key("api-key"));
        }
        if profile == "gemini-oauth" {
            assert_eq!(h["x-goog-user-project"], "test-project");
            assert!(h["x-goog-user-project"].is_sensitive());
        } else {
            assert!(!h.contains_key("x-goog-user-project"));
        }
        assert!(!req.url().as_str().contains(CREDENTIAL));
    }
    #[test]
    fn official_cloud_requests_are_built_without_network_io() {
        let net = Network::new("", false).unwrap();
        for (base, profile) in [
            (AZURE, "azure"),
            (
                "https://test.services.ai.azure.com/openai/v1",
                "azure-entra",
            ),
            (ROUTER, "openrouter"),
            (GOOGLE, "gemini-oauth"),
        ] {
            let item = lane(base, profile);
            let ep =
                Endpoint::bind(&net, &item.provider, base, profile, &item.quota_project).unwrap();
            let catalog = ep
                .authorize(net.client(base).unwrap().get(ep.catalog_url()), CREDENTIAL)
                .unwrap()
                .build()
                .unwrap();
            assert_eq!(catalog.url().as_str(), format!("{base}/models"));
            assert_headers(&catalog, profile);
            for stream in [false, true] {
                // Active monitors also use adapter::build on a Chat input.
                let mut request = Input {
                    endpoint: "chat".into(),
                    alias: "public".into(),
                    stream,
                    counting: false,
                    input: 30,
                    output: 64,
                    chain: Chain::default(),
                    vector: 0,
                    files: vec![],
                    body: json!({"model":"public","stream":stream,"messages":[{"role":"user","content":"ping"}],"max_tokens":64}),
                };
                let built = adapter::build(&net, &request, &item)
                    .unwrap()
                    .build()
                    .unwrap();
                assert_headers(&built, profile);
                let body: V =
                    serde_json::from_slice(built.body().unwrap().as_bytes().unwrap()).unwrap();
                if profile == "gemini-oauth" {
                    let suffix = if stream {
                        "streamGenerateContent?alt=sse"
                    } else {
                        "generateContent"
                    };
                    assert_eq!(
                        built.url().as_str(),
                        format!("{base}/models/gemini-demo:{suffix}")
                    );
                    assert_eq!(body["generationConfig"]["maxOutputTokens"], 64);
                } else {
                    assert_eq!(built.url().as_str(), format!("{base}/chat/completions"));
                    assert_eq!(body["model"], item.remote);
                    if stream {
                        assert_eq!(body["stream_options"]["include_usage"], true);
                    }
                }
                if profile == "openrouter" {
                    request.body["models"] = json!(["unlisted-model"]);
                    assert!(adapter::build(&net, &request, &item).is_err());
                }
            }
        }
    }
}
