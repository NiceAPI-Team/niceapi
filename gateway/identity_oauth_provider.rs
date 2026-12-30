//! Operator-defined authorization servers. Network locations and subject fields
//! come only from the process configuration, never from an API caller.
use super::*;
#[path = "identity_oidc.rs"]
mod oidc;
use serde::Deserialize;
use std::time::Duration;
use url::Url;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Template {
    Gitlab,
    Discord,
    Google,
    Linuxdo,
    Telegram,
    Wechat,
    Oidc,
    Custom,
}
#[derive(Clone, Copy, Deserialize, Default)]
enum ClientAuth {
    #[default]
    #[serde(rename = "client_secret_post")]
    Post,
    #[serde(rename = "client_secret_basic")]
    Basic,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    id: String,
    template: Template,
    client_id: String,
    label: Option<String>,
    origin: Option<String>,
    authorize_path: Option<String>,
    token_path: Option<String>,
    userinfo_path: Option<String>,
    subject_path: Option<String>,
    scope: Option<String>,
    token_auth: Option<ClientAuth>,
    issuer_path: Option<String>,
    jwks_path: Option<String>,
    min_trust_level: Option<u8>,
}

pub(super) struct Provider {
    pub source: Source,
    template: Template,
    client: String,
    secret: Zeroizing<String>,
    callback: String,
    authorize: String,
    token_url: String,
    userinfo_url: String,
    field: String,
    scope: String,
    auth: ClientAuth,
    pub issuer: String,
    min_trust_level: u8,
}

pub(super) fn slug(id: &str) -> bool {
    (2..=24).contains(&id.len())
        && id != "github"
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

fn safe_origin(v: &str) -> Option<String> {
    let url = Url::parse(v).ok()?;
    let host = url.domain()?;
    let origin = url.origin().ascii_serialization();
    if v.len() > 255
        || url.scheme() != "https"
        || v.strip_suffix('/').unwrap_or(v) != origin
        || url.port().is_some()
        || !host.contains('.')
        || [".local", ".internal", ".localhost", ".lan", ".home.arpa"]
            .iter()
            .any(|x| host.ends_with(x))
        || host.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return None;
    }
    Some(origin)
}

fn endpoint(origin: &str, path: &str) -> Option<String> {
    if path.len() > 256
        || !path.starts_with('/')
        || path.contains("//")
        || path.split('/').any(|s| matches!(s, "." | ".."))
        || !path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/._~-".contains(&c))
    {
        return None;
    }
    Some(format!("{origin}{path}"))
}

// Only immutable subject fields, including nested enterprise identifiers.
// Mutable emails, handles and display names can never be selected.
fn selector(path: &str) -> bool {
    let fields = path.split('.').collect::<Vec<_>>();
    fields.len() <= 6
        && path.len() <= 128
        && fields
            .iter()
            .all(|f| !f.is_empty() && f.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))
        && matches!(
            fields.last().unwrap_or(&"").to_ascii_lowercase().as_str(),
            "id" | "sub"
                | "uid"
                | "uuid"
                | "guid"
                | "subject"
                | "user_id"
                | "userid"
                | "account_id"
                | "accountid"
                | "external_id"
                | "employee_id"
                | "member_id"
                | "unionid"
        )
}

impl Entry {
    fn build(self, app_origin: &str, secret: Zeroizing<String>) -> Option<Provider> {
        if !slug(&self.id)
            || !(2..=256).contains(&self.client_id.len())
            || !self
                .client_id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
            || !(16..=512).contains(&secret.len())
            || !secret.bytes().all(|c| c.is_ascii_graphic())
        {
            return None;
        }
        if self
            .min_trust_level
            .is_some_and(|n| self.template != Template::Linuxdo || n > 4)
        {
            return None;
        }
        if self.template != Template::Oidc
            && (self.issuer_path.is_some() || self.jwks_path.is_some())
        {
            return None;
        }
        if self.template == Template::Oidc
            && (self.userinfo_path.is_some() || self.subject_path.is_some() || self.scope.is_some())
        {
            return None;
        }
        if !matches!(self.template, Template::Custom | Template::Oidc)
            && (self.authorize_path.is_some()
                || self.token_path.is_some()
                || self.userinfo_path.is_some()
                || self.subject_path.is_some()
                || self.scope.is_some()
                || self.token_auth.is_some())
        {
            return None;
        }
        if !matches!(
            self.template,
            Template::Gitlab | Template::Custom | Template::Oidc
        ) && self.origin.is_some()
        {
            return None;
        }
        let raw = self.origin.as_deref();
        let (title, origin, authorize, token_url, userinfo_url, field, scope) = match self.template
        {
            Template::Gitlab => {
                let base = safe_origin(raw.unwrap_or("https://gitlab.com"))?;
                (
                    "GitLab",
                    base.clone(),
                    format!("{base}/oauth/authorize"),
                    format!("{base}/oauth/token"),
                    format!("{base}/api/v4/user"),
                    "id",
                    "read_user",
                )
            }
            Template::Discord => (
                "Discord",
                "https://discord.com".into(),
                "https://discord.com/oauth2/authorize".into(),
                "https://discord.com/api/oauth2/token".into(),
                "https://discord.com/api/v10/users/@me".into(),
                "id",
                "identify",
            ),
            Template::Google => (
                "Google",
                "https://accounts.google.com".into(),
                "https://accounts.google.com/o/oauth2/v2/auth".into(),
                "https://oauth2.googleapis.com/token".into(),
                "https://openidconnect.googleapis.com/v1/userinfo".into(),
                "sub",
                "openid profile",
            ),
            Template::Linuxdo => (
                "Linux DO",
                "https://connect.linux.do".into(),
                "https://connect.linux.do/oauth2/authorize".into(),
                "https://connect.linux.do/oauth2/token".into(),
                "https://connect.linux.do/api/user".into(),
                "id",
                "",
            ),
            Template::Telegram => (
                "Telegram",
                "https://oauth.telegram.org".into(),
                "https://oauth.telegram.org/auth".into(),
                "https://oauth.telegram.org/token".into(),
                "https://oauth.telegram.org/.well-known/jwks.json".into(),
                "sub",
                "openid",
            ),
            Template::Wechat => (
                "微信",
                "https://open.weixin.qq.com".into(),
                "https://open.weixin.qq.com/connect/qrconnect".into(),
                "https://api.weixin.qq.com/sns/oauth2/access_token".into(),
                "https://api.weixin.qq.com/sns/auth".into(),
                "openid",
                "snsapi_login",
            ),
            Template::Oidc => {
                let base = safe_origin(raw?)?;
                (
                    "企业登录",
                    base.clone(),
                    endpoint(&base, self.authorize_path.as_deref()?)?,
                    endpoint(&base, self.token_path.as_deref()?)?,
                    endpoint(&base, self.jwks_path.as_deref()?)?,
                    "sub",
                    "openid",
                )
            }
            Template::Custom => {
                let base = safe_origin(raw?)?;
                let field = self.subject_path.as_deref()?;
                let scope = self.scope.as_deref()?;
                if !selector(field)
                    || scope.len() > 192
                    || scope.split(' ').any(|s| {
                        s.is_empty()
                            || s == "offline_access"
                            || !s
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || b"_:.-".contains(&c))
                    })
                {
                    return None;
                }
                (
                    "团队账号",
                    base.clone(),
                    endpoint(&base, self.authorize_path.as_deref()?)?,
                    endpoint(&base, self.token_path.as_deref()?)?,
                    endpoint(&base, self.userinfo_path.as_deref()?)?,
                    field,
                    scope,
                )
            }
        };
        let label = self.label.unwrap_or_else(|| title.to_owned());
        if label.trim() != label
            || label.is_empty()
            || label.chars().count() > 28
            || !label
                .chars()
                .all(|c| c.is_alphanumeric() || " ._-".contains(c))
            || origin == app_origin
            || authorize == token_url
            || token_url == userinfo_url
            || userinfo_url == authorize
        {
            return None;
        }
        // Reusing a slug with different endpoints, app ID or subject selection
        // cannot inherit earlier bindings. Label edits and secret rotation are safe.
        let issuer = match self.issuer_path.as_deref() {
            Some(path) => endpoint(&origin, path)?,
            None => origin.clone(),
        };
        let mut namespace = sha(&json!([
            self.id,
            origin,
            authorize,
            token_url,
            userinfo_url,
            field,
            self.client_id
        ])
        .to_string());
        if matches!(
            self.template,
            Template::Oidc | Template::Telegram | Template::Wechat | Template::Linuxdo
        ) {
            namespace = sha(&json!([namespace, issuer, scope]).to_string());
        }
        let callback = format!("{app_origin}/auth/oauth/{}/callback", self.id);
        Some(Provider {
            source: Source {
                id: self.id,
                label,
                origin,
                namespace,
            },
            client: self.client_id,
            template: self.template,
            callback,
            secret,
            authorize,
            token_url,
            userinfo_url,
            field: field.to_owned(),
            scope: scope.to_owned(),
            auth: self.token_auth.unwrap_or(
                if matches!(
                    self.template,
                    Template::Linuxdo | Template::Telegram | Template::Oidc
                ) {
                    ClientAuth::Basic
                } else {
                    ClientAuth::Post
                },
            ),
            issuer,
            min_trust_level: self.min_trust_level.unwrap_or(0),
        })
    }
}

pub(super) fn parse(
    origin: &str,
    json: &str,
    secret: impl Fn(&str) -> Option<String>,
) -> Option<Vec<Provider>> {
    if !origin.starts_with("https://") || json.len() > 16 * 1024 {
        return None;
    }
    let entries: Vec<Entry> = serde_json::from_str(json).ok()?;
    if entries.len() > 6 {
        return None;
    }
    let mut providers = Vec::<Provider>::new();
    for entry in entries {
        if !slug(&entry.id) || providers.iter().any(|p| p.source.id == entry.id) {
            return None;
        }
        let name = format!("NICEAPI_OAUTH_{}_SECRET", entry.id.to_ascii_uppercase());
        let provider = entry.build(origin, Zeroizing::new(secret(&name)?))?;
        providers.push(provider);
    }
    Some(providers)
}

impl Provider {
    pub fn public(&self) -> V {
        json!({"id":self.source.id,"label":self.source.label,"origin":self.source.origin,"authorize":self.authorize})
    }
    pub fn url(&self, state: &str, verifier: &str) -> String {
        let challenge = handoff::challenge(verifier);
        let mut args = url::form_urlencoded::Serializer::new(String::new());
        let wechat = self.template == Template::Wechat;
        args.append_pair(if wechat { "appid" } else { "client_id" }, &self.client)
            .append_pair("redirect_uri", &self.callback)
            .append_pair("response_type", "code")
            .append_pair("state", state);
        if !wechat {
            args.append_pair("code_challenge", &challenge)
                .append_pair("code_challenge_method", "S256");
        }
        if !self.scope.is_empty() {
            args.append_pair("scope", &self.scope);
        }
        if matches!(self.template, Template::Oidc | Template::Telegram) {
            args.append_pair("nonce", &oidc::nonce(verifier));
        }
        format!(
            "{}?{}{}",
            self.authorize,
            args.finish(),
            if wechat { "#wechat_redirect" } else { "" }
        )
    }
    fn subject(&self, raw: &[u8]) -> Option<String> {
        let profile: V = serde_json::from_slice(raw).ok()?;
        if profile.get("error").is_some() || profile.get("errors").is_some() {
            return None;
        }
        if self.template == Template::Linuxdo
            && (profile["active"] != true
                || profile["silenced"] != false
                || profile["trust_level"]
                    .as_u64()
                    .is_none_or(|n| n > 4 || n < self.min_trust_level as u64))
        {
            return None;
        }
        let value = self
            .field
            .split('.')
            .try_fold(&profile, |obj, part| obj.as_object()?.get(part))?;
        let id = match value {
            V::String(v) => v.to_owned(),
            V::Number(n) if self.template != Template::Google => n.as_u64()?.to_string(),
            _ => return None,
        };
        if id.is_empty()
            || id.len() > 200
            || id == "0"
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
        {
            return None;
        }
        if matches!(
            self.template,
            Template::Discord | Template::Gitlab | Template::Linuxdo
        ) && id
            .parse::<u64>()
            .ok()
            .is_none_or(|v| v == 0 || v.to_string() != id)
        {
            return None;
        }
        Some(id)
    }

    fn request(
        &self,
        client: &reqwest::Client,
        code: &str,
        verifier: &str,
    ) -> reqwest::RequestBuilder {
        if self.template == Template::Wechat {
            return client
                .get(&self.token_url)
                .query(&[
                    ("appid", self.client.as_str()),
                    ("secret", self.secret.as_str()),
                    ("code", code),
                    ("grant_type", "authorization_code"),
                ])
                .timeout(Duration::from_secs(10));
        }
        let mut form = vec![
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", self.callback.as_str()),
        ];
        let req = client
            .post(&self.token_url)
            .timeout(Duration::from_secs(10))
            .header("accept", "application/json");
        let req = match self.auth {
            ClientAuth::Post => {
                form.push(("client_id", self.client.as_str()));
                form.push(("client_secret", self.secret.as_str()));
                req
            }
            ClientAuth::Basic => {
                let encode = |s: &str| {
                    url::form_urlencoded::Serializer::new(String::new())
                        .append_pair("v", s)
                        .finish()[2..]
                        .to_owned()
                };
                req.basic_auth(encode(&self.client), Some(encode(&self.secret)))
            }
        };
        req.form(&form)
    }

    pub async fn authorize(
        &self,
        client: &reqwest::Client,
        code: &str,
        verifier: &str,
    ) -> Option<Identity> {
        let resp = self.request(client, code, verifier).send().await.ok()?;
        let raw = handoff::body(resp).await?;
        if matches!(self.template, Template::Oidc | Template::Telegram) {
            let subject = oidc::verify(self, client, &raw, verifier).await?;
            return Some(Identity::new(self.source.clone(), &subject));
        }
        if self.template == Template::Wechat {
            let grant: V = serde_json::from_slice(&raw).ok()?;
            if grant.get("errcode").is_some()
                || grant["access_token"].as_str().is_none_or(str::is_empty)
                || !grant["scope"]
                    .as_str()?
                    .split(',')
                    .any(|v| v == "snsapi_login")
            {
                return None;
            }
            let subject = self.subject(&raw)?;
            return Some(Identity::new(self.source.clone(), &subject));
        }
        let bearer = bearer(&raw)?;
        let response = client
            .get(&self.userinfo_url)
            .timeout(Duration::from_secs(10))
            .header("accept", "application/json")
            .bearer_auth(bearer)
            .send()
            .await
            .ok()?;
        // OAuth profile templates rely only on their configured UserInfo endpoint.
        let raw = handoff::body(response).await?;
        let subject = self.subject(&raw)?;
        Some(Identity::new(self.source.clone(), &subject))
    }
}

fn bearer(raw: &[u8]) -> Option<&str> {
    #[derive(Deserialize)]
    struct Grant<'a> {
        access_token: &'a str,
        token_type: &'a str,
        error: Option<&'a str>,
    }
    let grant: Grant<'_> = serde_json::from_slice(raw).ok()?;
    let token = grant.access_token;
    (grant.error.is_none()
        && grant.token_type.eq_ignore_ascii_case("bearer")
        && (1..=4096).contains(&token.len())
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._~+/=-".contains(&c)))
    .then_some(token)
}

#[cfg(test)]
mod tests {
    use super::*;
    const APP: &str = "https://app.example.org";
    const SECRET: &str = "unused-credential-for-fixtures";
    fn team() -> V {
        json!({"id":"studio","template":"custom","clientId":"test-app","origin":"https://login.example.org",
            "authorizePath":"/grant","tokenPath":"/oauth/token","userinfoPath":"/api/me",
            "subjectPath":"data.profile.uid","scope":"read:profile"})
    }
    fn parse_one(entry: &V) -> Option<Provider> {
        parse(APP, &json!([entry]).to_string(), |_| Some(SECRET.into()))?.pop()
    }

    #[test]
    fn oauth_profiles_only_accept_the_configured_stable_subject() {
        let custom = parse_one(&team()).unwrap();
        let ok=br#"{"data":{"profile":{"uid":"uid-0087","role":"admin"}},"email":"unused@example.org","id":1}"#;
        assert_eq!(custom.subject(ok).as_deref(), Some("uid-0087"));
        for raw in [
            json!({"id":123,"sub":"other"}),
            json!({"data":{"profile":{"uid":"name@example.org"}}}),
            json!({"data":{"profile":{"uid":-1}}}),
            json!({"error":"not_authenticated","data":{"profile":{"uid":"fake"}}}),
            json!({"data":{"profile":{"uid":true}}}),
        ] {
            assert!(custom.subject(raw.to_string().as_bytes()).is_none());
        }
        let fixtures = [
            ("gitlab", "read_user", json!({"id":1234}), "1234"),
            (
                "discord",
                "identify",
                json!({"id":"123456789123456789"}),
                "123456789123456789",
            ),
            (
                "google",
                "openid profile",
                json!({"sub":"s-234","email":"test@example.org"}),
                "s-234",
            ),
        ];
        for (template, scope, profile, id) in fixtures {
            let source =
                parse_one(&json!({"id":template,"clientId":"demo-client","template":template}))
                    .unwrap();
            assert_eq!(
                source.subject(profile.to_string().as_bytes()).as_deref(),
                Some(id)
            );
            assert_eq!(source.scope, scope);
            assert_eq!(
                source.callback,
                format!("{APP}/auth/oauth/{template}/callback")
            );
        }
    }

    #[test]
    fn oauth_invalid_configuration_cannot_redirect_or_select_a_mutable_field() {
        for (field, value) in [
            ("origin", "http://login.example.org"),
            ("origin", "https://127.0.0.1"),
            ("origin", "https://a.local"),
            ("origin", "https://login.example.org:8443"),
            ("origin", "https://x@bad.example.org"),
            ("origin", "https://user.example.org/org"),
            ("origin", APP),
            ("id", "github"),
            ("id", "issuer/a"),
            ("userinfoPath", "//other.example.org/me"),
            ("userinfoPath", "/%2fsecret"),
            ("authorizePath", "/grant?redirect_uri=x"),
            ("tokenPath", "/other/../token"),
            ("subjectPath", "data.email"),
            ("subjectPath", "user.name"),
            ("subjectPath", "user.__id"),
            ("clientSecret", "bad"),
            ("scope", "read offline_access"),
        ] {
            let mut value_for_test = team();
            value_for_test[field] = json!(value);
            assert!(
                parse_one(&value_for_test).is_none(),
                "unexpected setting {field}"
            );
        }
        let duplicate = json!([team(), team()]).to_string();
        assert!(parse(APP, &duplicate, |_| Some(SECRET.to_owned())).is_none());
        assert!(parse(APP, &json!([team()]).to_string(), |_| None).is_none());
        assert!(parse_one(&json!({"id":"google","template":"google","origin":"https://bad.example.org","clientId":"demo"})).is_none());
        let original = parse_one(&team()).unwrap();
        let mut updated = team();
        updated["label"] = json!("工作账号");
        assert_eq!(
            original.source.namespace,
            parse_one(&updated).unwrap().source.namespace
        );
        for (k, v) in [
            ("origin", "https://example.net"),
            ("clientId", "other-app"),
            ("subjectPath", "data.id"),
        ] {
            let mut changed = team();
            changed[k] = json!(v);
            assert_ne!(
                original.source.namespace,
                parse_one(&changed).unwrap().source.namespace
            );
        }
    }

    #[test]
    fn oauth_pkce_and_client_credentials_are_separate_from_browser_urls() {
        let provider = parse_one(&team()).unwrap();
        let verifier = token();
        let url = provider.url("state-fixture", &verifier);
        assert!(!url.contains(SECRET));
        assert!(!url.contains(&verifier));
        let auth = Url::parse(&url).unwrap();
        let fields: Query = auth.query_pairs().into_owned().collect();
        assert_eq!(fields["code_challenge"], handoff::challenge(&verifier));
        assert_eq!(fields["state"], "state-fixture");
        assert_eq!(fields["redirect_uri"], provider.callback);
        let client = reqwest::Client::new();
        let req = provider
            .request(&client, "only-in-form", &verifier)
            .build()
            .unwrap();
        assert_eq!(req.url().as_str(), "https://login.example.org/oauth/token");
        let data: Query = url::form_urlencoded::parse(req.body().unwrap().as_bytes().unwrap())
            .into_owned()
            .collect();
        assert_eq!(data["code_verifier"], verifier);
        assert_eq!(data["client_secret"], SECRET);
        let mut basic = team();
        basic["tokenAuth"] = json!("client_secret_basic");
        let req = parse_one(&basic)
            .unwrap()
            .request(&client, "code", &verifier)
            .build()
            .unwrap();
        assert!(req.headers().contains_key("authorization"));
        let form = std::str::from_utf8(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert!(!form.contains(SECRET));
        assert!(!form.contains("client_secret"));
        assert_eq!(
            bearer(br#"{"token_type":"Bearer","access_token":"sample.token","id_token":"unused"}"#),
            Some("sample.token")
        );
        assert!(bearer(br#"{"token_type":"Bearer","id_token":"unused"}"#).is_none());
        assert!(bearer(br#"{"token_type":"Basic","access_token":"unused"}"#).is_none());
        assert!(bearer(br#"{"token_type":"Bearer","access_token":"bad token"}"#).is_none());
    }

    #[tokio::test]
    async fn oauth_body_rejects_redirects_and_oversized_profiles() {
        let response = |status: u16, len: usize| {
            reqwest::Response::from(
                axum::http::Response::builder()
                    .status(status)
                    .body(vec![0u8; len])
                    .unwrap(),
            )
        };
        assert!(handoff::body(response(302, 12)).await.is_none());
        assert!(handoff::body(response(200, 65_537)).await.is_none());
        assert_eq!(handoff::body(response(200, 19)).await.unwrap().len(), 19);
    }
}
