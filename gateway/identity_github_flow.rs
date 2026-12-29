//! GitHub OAuth Apps web flow. No user-selected issuers or redirect locations.
//! PKCE and the browser binding are independent of the regular session cookie.
use super::*;
use crate::server::Query;
use axum::response::Redirect;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use std::time::Duration;

const FLOW_TTL: i64 = 5 * 60_000;
const CONFIRM_TTL: i64 = 2 * 60_000;
const COOKIE: &str = "__Host-nice_github";
const MAX_FLOWS: usize = 256;
const API: &str = "https://api.github.com/user";
const TOKEN: &str = "https://github.com/login/oauth/access_token";

pub(super) struct Provider {
    id: String,
    secret: Zeroizing<String>,
    callback: String,
}
impl Provider {
    pub(super) fn config(app: &App) -> Option<Self> {
        if app.cfg.demo {
            return None;
        }
        let origin = app.cfg.origin.as_deref()?.strip_prefix("https://")?;
        let id = std::env::var("NICEAPI_GITHUB_CLIENT_ID").ok()?;
        let secret = Zeroizing::new(std::env::var("NICEAPI_GITHUB_CLIENT_SECRET").ok()?);
        if !(8..=128).contains(&id.len())
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            || !(16..=512).contains(&secret.len())
            || !secret.bytes().all(|c| c.is_ascii_graphic())
        {
            return None;
        }
        Some(Self {
            id,
            secret,
            callback: format!("https://{origin}/auth/github/callback"),
        })
    }
    fn url(&self, state: &str, verifier: &str) -> String {
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let args = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs([
                ("client_id", self.id.as_str()),
                ("redirect_uri", self.callback.as_str()),
                ("state", state),
                ("code_challenge", challenge.as_str()),
                ("code_challenge_method", "S256"),
                ("scope", ""),
            ])
            .finish();
        format!("https://github.com/login/oauth/authorize?{args}")
    }
    async fn authorize(
        &self,
        client: &reqwest::Client,
        code: &str,
        verifier: &str,
    ) -> Option<String> {
        // No redirects and HTTPS-only public DNS policy from Network. Never place a
        // credential in a URL or propagate upstream errors to our client or logs.
        let resp = client
            .post(TOKEN)
            .timeout(Duration::from_secs(10))
            .header("accept", "application/json")
            .form(&[
                ("client_id", self.id.as_str()),
                ("client_secret", self.secret.as_str()),
                ("code", code),
                ("code_verifier", verifier),
                ("redirect_uri", self.callback.as_str()),
            ])
            .send()
            .await
            .ok()?;
        let raw = body(resp).await?;
        #[derive(serde::Deserialize)]
        struct Response<'a> {
            access_token: &'a str,
            token_type: &'a str,
        }
        let grant: Response<'_> = serde_json::from_slice(&raw).ok()?;
        if !grant.token_type.eq_ignore_ascii_case("bearer")
            || grant.access_token.is_empty()
            || grant.access_token.len() > 2048
        {
            return None;
        }
        let resp = client
            .get(API)
            .timeout(Duration::from_secs(10))
            .header("accept", "application/vnd.github+json")
            .bearer_auth(grant.access_token)
            .send()
            .await
            .ok()?;
        let raw = body(resp).await?;
        #[derive(serde::Deserialize)]
        struct User {
            id: u64,
        }
        let user: User = serde_json::from_slice(&raw).ok()?;
        (user.id > 0).then(|| user.id.to_string())
    }
}
async fn body(mut resp: reqwest::Response) -> Option<Zeroizing<Vec<u8>>> {
    if !resp.status().is_success() {
        return None;
    }
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(chunk) = resp.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 64 * 1024 {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

pub(crate) struct Flows {
    entries: Mutex<HashMap<String, (i64, Stage)>>,
    remote: Semaphore,
}
enum Stage {
    Started {
        owner: Option<String>,
        state: String,
        verifier: Zeroizing<String>,
    },
    Confirm(Ticket),
    Failed(Error),
}
#[derive(Clone)]
pub(super) struct Ticket {
    pub(super) github: String,
    pub(super) kind: Action,
    pub(super) expires: i64,
    attempts: u8,
}
#[derive(Clone)]
pub(super) enum Action {
    Bind { owner: String },
    Login { uid: String, link: String },
}
pub(super) fn expired() -> Error {
    Error::new(
        409,
        "github_expired",
        "GitHub 授权未完成或已过期，请重新发起。",
    )
}
fn browser(h: &HeaderMap) -> Option<String> {
    header(h, "cookie")?.split(';').find_map(|entry| {
        entry
            .trim()
            .strip_prefix(&format!("{COOKIE}="))
            .filter(|v| v.len() == 43)
            .map(sha)
    })
}
pub(super) fn attach(mut r: Response, value: &str) -> Result<Response> {
    let age = if value.is_empty() { 0 } else { FLOW_TTL / 1000 };
    let line = format!("{COOKIE}={value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={age}");
    r.headers_mut()
        .append(SET_COOKIE, line.parse().map_err(|_| Error::internal())?);
    Ok(r)
}
impl Default for Flows {
    fn default() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            remote: Semaphore::new(6),
        }
    }
}
impl Flows {
    fn put(&self, key: String, expires: i64, stage: Stage) -> Result<()> {
        let mut states = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let t = now();
        states.retain(|_, (until, _)| *until > t);
        if expires <= t {
            return Err(expired());
        }
        if states.len() >= MAX_FLOWS || states.contains_key(&key) {
            return Err(Error::busy());
        }
        states.insert(key, (expires, stage));
        Ok(())
    }
    pub(super) fn begin(&self, cfg: &Provider, owner: Option<String>) -> Result<Response> {
        let nonce = token();
        let state = token();
        let verifier = Zeroizing::new(token());
        let url = cfg.url(&state, &verifier);
        self.put(
            sha(&nonce),
            now() + FLOW_TTL,
            Stage::Started {
                owner,
                state: sha(&state),
                verifier,
            },
        )?;
        attach(Json(json!({"url":url})).into_response(), &nonce)
    }
    fn consume(
        &self,
        key: &str,
        provided: &str,
    ) -> Option<(i64, Option<String>, Zeroizing<String>)> {
        let mut states = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let (expires, Stage::Started { state, .. }) = states.get(key)? else {
            return None;
        };
        if *expires <= now() || !same(state, &sha(provided)) {
            return None;
        }
        // Remove atomically before any network I/O. No retry may exchange the code twice.
        let (
            expires,
            Stage::Started {
                owner, verifier, ..
            },
        ) = states.remove(key)?
        else {
            return None;
        };
        Some((expires, owner, verifier))
    }
    pub(super) fn ticket(&self, h: &HeaderMap, take: bool) -> Result<(String, Ticket)> {
        let key = browser(h).ok_or_else(expired)?;
        let mut states = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((until, Stage::Failed(reason))) = states.get(&key)
            && *until > now()
        {
            return Err(Error::new(409, reason.code, reason.message.clone()));
        }
        let Some((until, Stage::Confirm(ticket))) = states.get(&key) else {
            return Err(expired());
        };
        if *until <= now() {
            return Err(expired());
        }
        let ticket = ticket.clone();
        if take {
            states.remove(&key);
        }
        Ok((key, ticket))
    }
    pub(super) fn retry(&self, key: String, mut ticket: Ticket) {
        ticket.attempts += 1;
        if ticket.attempts < 4 {
            let _ = self.put(key, ticket.expires, Stage::Confirm(ticket));
        }
    }
}
async fn receive(app: &App, h: &HeaderMap, mut q: Query, provider: Provider) -> Option<()> {
    let book = &app.auth.github;
    let nonce = browser(h)?;
    let (until, owner, verifier) = book.consume(&nonce, q.get("state")?)?;
    let result = async {
        if q.contains_key("error") {
            return Err(Error::new(
                409,
                "github_cancelled",
                "GitHub 没有完成授权，你可以重新登录。",
            ));
        }
        let _guard = book.remote.try_acquire().map_err(|_| Error::busy())?;
        let code = Zeroizing::new(q.remove("code").ok_or_else(expired)?);
        if code.is_empty() || code.len() > 512 || !code.bytes().all(|c| c.is_ascii_graphic()) {
            return Err(expired());
        }
        let github = provider
            .authorize(app.net.public_client(), &code, &verifier)
            .await
            .ok_or_else(|| {
                Error::new(
                    409,
                    "github_unavailable",
                    "暂时无法向 GitHub 确认身份，请稍后重试。",
                )
            })?;
        let id = github.clone();
        let kind = app
            .db
            .call(move |db| super::identify(db, &id, owner))
            .await?;
        Ok((github, kind))
    }
    .await;
    let expires = until.min(now() + CONFIRM_TTL);
    let stage = match result {
        Ok((github, kind)) => Stage::Confirm(Ticket {
            github,
            kind,
            expires,
            attempts: 0,
        }),
        Err(e) => Stage::Failed(e),
    };
    book.put(nonce, expires, stage).ok()
}

pub async fn callback(app: &App, _ip: IpAddr, h: &HeaderMap, q: Query) -> Result<Response> {
    let cfg = Provider::config(app).ok_or_else(Error::missing)?;
    // Always leave the provider callback URL immediately. The SPA receives no
    // OAuth parameters and reads the HttpOnly-bound handoff through a local API.
    let _ = receive(app, h, q, cfg).await;
    Ok(Redirect::to("/#/github").into_response())
}

#[cfg(test)]
mod tests {
    use super::super::{check, identify, key, sign_in, update};
    use super::*;
    fn challenge(book: &Flows, nonce: &str, state: &str) {
        book.put(
            sha(nonce),
            now() + FLOW_TTL,
            Stage::Started {
                owner: None,
                state: sha(state),
                verifier: Zeroizing::new(token()),
            },
        )
        .unwrap();
    }
    fn ticket(kind: Action) -> Ticket {
        Ticket {
            github: "12345".into(),
            kind,
            expires: now() + CONFIRM_TTL,
            attempts: 0,
        }
    }
    fn session_for(db: &Store, id: &str) -> Session {
        let (_, cookie) = issue(db, id, "isolated", false).unwrap();
        require(db, &sha(&cookie), None).unwrap()
    }
    #[test]
    fn github_binds_state_and_pkce_to_exact_browser_once() {
        let flows = Flows::default();
        let a = token();
        let b = token();
        let state_a = token();
        let state_b = token();
        challenge(&flows, &a, &state_a);
        challenge(&flows, &b, &state_b);
        assert!(flows.consume(&sha(&a), &state_b).is_none());
        assert!(flows.consume(&sha(&b), &state_a).is_none());
        let (_, _, verifier) = flows.consume(&sha(&a), &state_a).unwrap();
        assert!(flows.consume(&sha(&a), &state_a).is_none());
        let provider = Provider {
            id: "sample-id".into(),
            secret: Zeroizing::new("private-for-test".into()),
            callback: "https://example.org/auth/github/callback".into(),
        };
        let url = provider.url(&state_a, &verifier);
        assert!(!url.contains(verifier.as_str()));
        assert!(!url.contains(provider.secret.as_str()));
        assert!(!url.contains(&a));
        let uri = url::Url::parse(&url).unwrap();
        let q: Query = uri.query_pairs().into_owned().collect();
        assert_eq!(
            q["code_challenge"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
        );
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["state"], state_a);
        assert_eq!(q["redirect_uri"], provider.callback);
        flows.entries.lock().unwrap().get_mut(&sha(&b)).unwrap().0 = now() - 1;
        assert!(flows.consume(&sha(&b), &state_b).is_none());
    }
    #[test]
    fn github_tickets_expire_are_single_use_and_bound_retries() {
        let flows = Flows::default();
        let value = token();
        let key = sha(&value);
        let entry = ticket(Action::Bind { owner: token() });
        let mut headers = HeaderMap::new();
        headers.insert("cookie", format!("{COOKIE}={value}").parse().unwrap());
        assert!(
            flows
                .put(key.clone(), now() - 1, Stage::Confirm(entry.clone()))
                .is_err()
        );
        flows
            .put(key.clone(), entry.expires, Stage::Confirm(entry))
            .unwrap();
        assert!(flows.ticket(&HeaderMap::new(), true).is_err());
        assert!(flows.ticket(&headers, false).is_ok());
        for attempt in 0..4 {
            let (nonce, one) = flows.ticket(&headers, true).unwrap();
            assert!(flows.ticket(&headers, true).is_err());
            assert_eq!(one.attempts, attempt);
            flows.retry(nonce, one);
        }
        assert!(flows.ticket(&headers, true).is_err());
    }
    #[test]
    fn github_sign_in_requires_the_members_existing_mfa_before_issuing_a_session() {
        let db = Store::demo("UTC").unwrap();
        db.execute(
            "INSERT INTO users VALUES('u1','tester','unused','member','default',1,0)",
            [],
        )
        .unwrap();
        let current = session_for(&db, "u1");
        update(&db, &current, Some("12345"), &V::Null).unwrap();
        let grant = ticket(identify(&db, "12345", None).unwrap());
        db.execute("INSERT INTO authenticators VALUES('u1','test',-1,0)", [])
            .unwrap();
        let code = "AAAAABBBBBCCCCCDDDDDEEEE";
        db.execute(
            "INSERT INTO recovery_codes VALUES('u1',?)",
            [sha(&format!("u1:{code}"))],
        )
        .unwrap();
        assert_eq!(
            sign_in(&db, &grant, "", &V::Null, "browser")
                .unwrap_err()
                .code,
            "factor_required"
        );
        assert_eq!(db.scalar("SELECT count(*) FROM sessions", []).unwrap(), 1);
        let data = json!({"code":code});
        let (session, token) = sign_in(&db, &grant, "", &data, "browser").unwrap();
        assert_eq!(session["user"]["role"], "member");
        assert_eq!(session["twoFactor"], true);
        assert_ne!(sha(&token), current.hash);
        assert_eq!(require(&db, &sha(&token), None).unwrap().id, "u1");
        assert_eq!(
            sign_in(&db, &grant, "", &data, "browser").unwrap_err().code,
            "invalid_factor"
        );
        assert_eq!(db.scalar("SELECT count(*) FROM sessions", []).unwrap(), 1);
        assert!(require(&db, &current.hash, None).is_err());
    }
    #[test]
    fn github_never_matches_display_name_and_rechecks_binding_before_login() {
        let db = Store::demo("UTC").unwrap();
        db.execute("INSERT INTO users VALUES('u1','12345','unused','member','default',1,0),('u2','other','unused','member','default',1,0)",[]).unwrap();
        let a = session_for(&db, "u1");
        let previous = session_for(&db, "u1");
        let b = session_for(&db, "u2");
        let gh = "12345";
        assert!(identify(&db, gh, None).is_err());
        let binding = ticket(identify(&db, gh, Some(a.hash.clone())).unwrap());
        assert!(check(&db, &binding, &b.hash, Some(&b.csrf)).is_err());
        assert!(check(&db, &binding, &a.hash, Some(&b.csrf)).is_err());
        assert_eq!(check(&db, &binding, &a.hash, Some(&a.csrf)).unwrap(), a.id);
        update(&db, &a, Some(gh), &V::Null).unwrap();
        assert!(session(&db, &previous.hash).unwrap().is_none());
        assert!(check(&db, &binding, &a.hash, None).is_err());
        assert!(identify(&db, gh, Some(b.hash.clone())).is_err());
        assert!(update(&db, &b, Some(gh), &V::Null).is_err());
        assert!(update(&db, &a, Some("54321"), &V::Null).is_err());
        let login = ticket(identify(&db, gh, None).unwrap());
        assert_eq!(check(&db, &login, "", None).unwrap(), a.id);
        assert!(check(&db, &login, &b.hash, None).is_err());
        db.execute("UPDATE users SET enabled=0 WHERE id='u1'", [])
            .unwrap();
        assert!(check(&db, &login, "", None).is_err());
        db.execute("UPDATE users SET enabled=1 WHERE id='u1'", [])
            .unwrap();
        update(&db, &a, None, &json!({"github":gh})).unwrap();
        assert!(db.setting(&key("u1")).unwrap().is_null());
        update(&db, &a, Some(gh), &V::Null).unwrap();
        assert!(check(&db, &login, "", None).is_err());
        let mut fresh = ticket(identify(&db, gh, None).unwrap());
        assert_eq!(check(&db, &fresh, "", None).unwrap(), a.id);
        fresh.expires = now() - 1;
        assert!(check(&db, &fresh, "", None).is_err());
    }
}
