//! Vertex uses Google-issued OAuth credentials, never the AI Studio API-key
//! header. Only one server-defined service account exchange destination exists.
use super::project_id;
use crate::{
    adapter,
    crypto::sha,
    db::now,
    error::{Error, Result},
    network::Network,
    request::Input,
    routing::Lane,
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as URL64},
};
use ring::{
    rand::SystemRandom,
    signature::{RSA_PKCS1_SHA256, RsaKeyPair},
};
use serde::Deserialize;
use serde_json::{Value as V, json};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use zeroize::{Zeroize, Zeroizing};

const GOOGLE: &str = "https://oauth2.googleapis.com/token";
const SCOPE: &str = "https://www.googleapis.com/auth/cloud-platform";

pub(super) fn origin(host: &str, path: &str) -> bool {
    let fields = path.split('/').collect::<Vec<_>>();
    let [
        "",
        "v1",
        "projects",
        project,
        "locations",
        location,
        "publishers",
        "google",
    ] = fields.as_slice()
    else {
        return false;
    };
    if !project_id(project) {
        return false;
    }
    match *location {
        "global" => host == "aiplatform.googleapis.com",
        region => {
            (4..=40).contains(&region.len())
                && region.starts_with(|c: char| c.is_ascii_lowercase())
                && region.contains('-')
                && !region.contains("--")
                && region.ends_with(|c: char| c.is_ascii_digit())
                && region
                    .bytes()
                    .all(|v| v.is_ascii_lowercase() || v.is_ascii_digit() || v == b'-')
                && host == format!("{region}-aiplatform.googleapis.com")
        }
    }
}

fn invalid() -> Error {
    Error::invalid(
        "请上传 Google Cloud 服务账号 JSON，需包含有效的 client_email 与 PKCS#8 RSA 私钥。仅允许 Google 官方令牌地址。",
    )
}
fn oauth_error() -> Error {
    Error::new(
        502,
        "vertex_auth",
        "Google 服务账号未能取得访问令牌，请检查服务账号与系统时间",
    )
}
#[derive(Deserialize)]
struct Account {
    #[serde(rename = "type")]
    kind: String,
    client_email: String,
    private_key: String,
    private_key_id: Option<String>,
    token_uri: Option<String>,
    universe_domain: Option<String>,
}
impl Drop for Account {
    fn drop(&mut self) {
        self.private_key.zeroize();
    }
}
struct Key {
    email: String,
    kid: Option<String>,
    pair: RsaKeyPair,
}

fn account(raw: &str) -> Result<Key> {
    if raw.len() > 8192 {
        return Err(invalid());
    }
    let a: Account = serde_json::from_str(raw).map_err(|_| invalid())?;
    if a.kind != "service_account"
        || a.token_uri.as_deref().is_some_and(|u| u != GOOGLE)
        || a.universe_domain
            .as_deref()
            .is_some_and(|u| u != "googleapis.com")
        || a.client_email.len() > 254
        || !a.client_email.ends_with(".iam.gserviceaccount.com")
        || a.client_email.matches('@').count() != 1
        || a.client_email.starts_with('@')
        || !a
            .client_email
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".@-_".contains(&b))
        || a.private_key_id.as_deref().is_some_and(|id| {
            id.is_empty() || id.len() > 128 || !id.bytes().all(|b| b.is_ascii_hexdigit())
        })
    {
        return Err(invalid());
    }
    let pem = a
        .private_key
        .trim()
        .strip_prefix("-----BEGIN PRIVATE KEY-----")
        .and_then(|k| k.strip_suffix("-----END PRIVATE KEY-----"))
        .ok_or_else(invalid)?;
    let encoded = Zeroizing::new(pem.split_ascii_whitespace().collect::<String>());
    let der = Zeroizing::new(STANDARD.decode(encoded.as_bytes()).map_err(|_| invalid())?);
    let pair = RsaKeyPair::from_pkcs8(der.as_slice()).map_err(|_| invalid())?;
    Ok(Key {
        email: a.client_email.clone(),
        kid: a.private_key_id.clone(),
        pair,
    })
}
pub(super) fn validate(raw: &str) -> Result<()> {
    account(raw).map(drop)
}

fn assertion(raw: &str, issued: i64) -> Result<Zeroizing<String>> {
    let account = account(raw)?;
    let mut header = json!({"alg":"RS256","typ":"JWT"});
    if let Some(kid) = account.kid {
        header["kid"] = json!(kid)
    }
    let claims =
        json!({"iss":account.email,"scope":SCOPE,"aud":GOOGLE,"iat":issued,"exp":issued+3600});
    let mut data = Zeroizing::new(format!(
        "{}.{}",
        URL64.encode(header.to_string()),
        URL64.encode(claims.to_string())
    ));
    let mut sig = Zeroizing::new(vec![0u8; account.pair.public().modulus_len()]);
    account
        .pair
        .sign(
            &RSA_PKCS1_SHA256,
            &SystemRandom::new(),
            data.as_bytes(),
            &mut sig,
        )
        .map_err(|_| oauth_error())?;
    data.push('.');
    URL64.encode_string(sig.as_slice(), &mut data);
    Ok(data)
}
struct Token {
    value: Zeroizing<String>,
    until: i64,
}
#[derive(Deserialize)]
struct Issued {
    access_token: String,
    expires_in: i64,
    token_type: String,
}
fn issued(bytes: &[u8], at: i64) -> Result<Token> {
    let reply: Issued = serde_json::from_slice(bytes).map_err(|_| oauth_error())?;
    let value = Zeroizing::new(reply.access_token);
    if !reply.token_type.eq_ignore_ascii_case("Bearer")
        || !(180..=86400).contains(&reply.expires_in)
        || !(12..=8192).contains(&value.len())
        || !value.bytes().all(|b| b.is_ascii_graphic())
    {
        return Err(oauth_error());
    }
    Ok(Token {
        value,
        until: at + (reply.expires_in.min(3600) - 120) * 1000,
    })
}
async fn exchange(net: &Network, raw: &str) -> Result<Token> {
    let at = now();
    let jwt = assertion(raw, at / 1000)?;
    let response = net
        .public_client()
        .post(GOOGLE)
        .timeout(Duration::from_secs(10))
        .header("content-type", "application/x-www-form-urlencoded")
        .body(format!(
            "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion={}",
            jwt.as_str()
        ))
        .send()
        .await
        .map_err(|_| oauth_error())?;
    if response.status().as_u16() != 200 {
        return Err(oauth_error());
    }
    let bytes = adapter::limited(response, 32 * 1024)
        .await
        .map_err(|_| oauth_error())?;
    issued(&bytes, at)
}

type Slot = Arc<tokio::sync::Mutex<Option<Token>>>;
static TOKENS: LazyLock<Mutex<HashMap<String, Slot>>> = LazyLock::new(Default::default);
fn fingerprint(lane: &Lane) -> String {
    sha(&format!(
        "{}:{}:{}:{}",
        lane.id,
        lane.version,
        lane.base,
        sha(&lane.key)
    ))
}
fn slot(lane: &Lane) -> Result<Slot> {
    let mut slots = TOKENS.lock().map_err(|_| Error::internal())?;
    let id = fingerprint(lane);
    if let Some(s) = slots.get(&id) {
        return Ok(s.clone());
    }
    // Bound the cache even under repeated administrator credential rotation.
    slots.retain(|_, slot| {
        slot.try_lock()
            .map(|v| v.as_ref().is_some_and(|t| t.until > now()))
            .unwrap_or(true)
    });
    if slots.len() >= 128 {
        if let Some(k) = slots
            .iter()
            .find(|(_, s)| Arc::strong_count(s) == 1)
            .map(|(k, _)| k.clone())
        {
            slots.remove(&k);
        } else {
            return Err(oauth_error());
        }
    }
    Ok(slots.entry(id).or_default().clone())
}
pub(crate) fn expire(lane: &Lane) {
    if lane.profile == "vertex-sa"
        && let Ok(mut slots) = TOKENS.lock()
    {
        slots.remove(&fingerprint(lane));
    }
}
pub(crate) async fn token(net: &Network, lane: &Lane) -> Result<Zeroizing<String>> {
    // This function may run before an actual model request, never on quote,
    // publishing, startup, diagnostics, or inactive monitoring.
    net.normalize(&lane.base)?;
    super::Endpoint::bind(
        net,
        &lane.provider,
        &lane.base,
        &lane.profile,
        &lane.quota_project,
    )?;
    if lane.profile != "vertex-sa" {
        return Err(invalid());
    }
    let entry = slot(lane)?;
    let mut guard = entry.lock().await;
    if let Some(t) = guard.as_ref().filter(|t| t.until > now()) {
        return Ok(t.value.clone());
    }
    let token = exchange(net, &lane.key).await?;
    let value = token.value.clone();
    *guard = Some(token);
    Ok(value)
}

// Service-account IAM may include unrelated GCS buckets, cached prompts
// or enterprise search resources. Native payloads must remain self-contained.
fn foreign(v: &V) -> bool {
    match v {
        V::Object(map) => map.iter().any(|(k, v)| {
            matches!(
                k.as_str(),
                "fileData"
                    | "file_data"
                    | "fileUri"
                    | "file_uri"
                    | "cachedContent"
                    | "cached_content"
                    | "retrieval"
                    | "googleSearch"
                    | "google_search"
                    | "googleSearchRetrieval"
                    | "google_search_retrieval"
                    | "urlContext"
                    | "url_context"
                    | "enterpriseWebSearch"
                    | "googleMaps"
                    | "codeExecution"
                    | "code_execution"
                    | "routingConfig"
                    | "routing_config"
                    | "modelSelectionConfig"
                    | "model_selection_config"
                    | "serviceTier"
                    | "service_tier"
                    | "responseModalities"
                    | "response_modalities"
            ) || foreign(v)
        }),
        V::Array(values) => values.iter().any(foreign),
        _ => false,
    }
}
pub(crate) fn check(r: &Input) -> Result<()> {
    let denied = || {
        Error::new(
            400,
            "unsupported_conversion",
            "Vertex 仅支持自包含的对话与计数。请移除外部文件、缓存引用、内置工具、指定计算档位或模型覆盖。",
        )
    };
    if !matches!(r.endpoint.as_str(), "chat" | "generate" | "countGenerate") {
        return Err(denied());
    }
    if r.endpoint != "chat" {
        let b = &r.body;
        let allowed = [
            "model",
            "stream",
            "contents",
            "systemInstruction",
            "tools",
            "toolConfig",
            "generationConfig",
            "safetySettings",
        ];
        if b.as_object()
            .is_none_or(|m| m.keys().any(|k| !allowed.contains(&k.as_str())))
            || foreign(b)
            || b["tools"].as_array().is_some_and(|ts| {
                ts.iter().any(|t| {
                    t.as_object()
                        .is_none_or(|m| m.len() != 1 || !t["functionDeclarations"].is_array())
                })
            })
        {
            return Err(denied());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_origin_and_safe_expiry() {
        let p = "/v1/projects/sample-project/locations/us-central1/publishers/google";
        assert!(origin("us-central1-aiplatform.googleapis.com", p));
        assert!(!origin("us-west1-aiplatform.googleapis.com", p));
        assert!(!origin("aiplatform.googleapis.com", p));
        assert!(!origin(
            "us-central1-aiplatform.googleapis.com.evil.test",
            p
        ));
        assert!(origin(
            "aiplatform.googleapis.com",
            &p.replace("us-central1", "global")
        ));
        assert!(account(r#"{"type":"service_account","client_email":"u@example.org","private_key":"secret","token_uri":"https://example.org"}"#).is_err());
        let good =
            br#"{"access_token":"sample-access-token","expires_in":3600,"token_type":"Bearer"}"#;
        assert_eq!(issued(good, 2000).unwrap().until, 3482000);
        for bad in [
            br#"{}"#.as_slice(),
            br#"{"access_token":"token\r\nextra","expires_in":3600,"token_type":"Bearer"}"#
                .as_slice(),
        ] {
            assert!(issued(bad, 0).is_err())
        }
    }
}
