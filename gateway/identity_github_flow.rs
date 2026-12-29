//! GitHub OAuth Apps web flow. No user-selected issuers or redirect locations.
//! PKCE and the browser binding are independent of the regular session cookie.
use super::*;
pub(super) use crate::auth::handoff::Action;
use crate::auth::handoff::{self, body};
use crate::server::Query;
use axum::response::Redirect;
use std::time::Duration;

pub(in crate::auth) type Flows = handoff::Flows<String>;
pub(super) type Ticket = handoff::Ticket<String>;
pub(in crate::auth) fn new_flows() -> Flows {
    Flows::new("__Host-nice_github", expired)
}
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
    pub(super) fn url(&self, state: &str, verifier: &str) -> String {
        let challenge = handoff::challenge(verifier);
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
pub(super) fn expired() -> Error {
    Error::new(
        409,
        "github_expired",
        "GitHub 授权未完成或已过期，请重新发起。",
    )
}

pub async fn callback(app: &App, _ip: IpAddr, h: &HeaderMap, q: Query) -> Result<Response> {
    let provider = Provider::config(app).ok_or_else(Error::missing)?;
    let cancelled = Error::new(
        409,
        "github_cancelled",
        "GitHub 没有完成授权，你可以重新登录。",
    );
    let _ = app
        .auth
        .github
        .receive(
            h,
            q,
            "github",
            cancelled,
            |code, verifier, owner| async move {
                let subject = provider
                    .authorize(app.net.public_client(), &code, &verifier)
                    .await
                    .ok_or_else(|| {
                        Error::new(
                            409,
                            "github_unavailable",
                            "暂时无法向 GitHub 确认身份，请稍后重试。",
                        )
                    })?;
                let id = subject.clone();
                let kind = app
                    .db
                    .call(move |db| super::identify(db, &id, owner))
                    .await?;
                Ok((subject, kind))
            },
        )
        .await;
    Ok(Redirect::to("/#/github").into_response())
}

#[cfg(test)]
mod tests {
    use super::super::{check, identify, key, sign_in, update};
    use super::*;
    fn ticket(kind: Action) -> Ticket {
        Ticket::new("12345".into(), kind, now() + 120_000)
    }
    fn session_for(db: &Store, id: &str) -> Session {
        let (_, cookie) = issue(db, id, "isolated", false).unwrap();
        require(db, &sha(&cookie), None).unwrap()
    }
    #[test]
    fn github_uses_pkce_and_fixed_redirect_without_exposing_credentials() {
        let state_a = token();
        let verifier = token();
        let provider = Provider {
            id: "sample-id".into(),
            secret: Zeroizing::new("private-for-test".into()),
            callback: "https://example.org/auth/github/callback".into(),
        };
        let url = provider.url(&state_a, &verifier);
        assert!(!url.contains(verifier.as_str()));
        assert!(!url.contains(provider.secret.as_str()));
        let uri = url::Url::parse(&url).unwrap();
        let q: Query = uri.query_pairs().into_owned().collect();
        assert_eq!(q["code_challenge"], handoff::challenge(&verifier));
        assert_eq!(q["code_challenge_method"], "S256");
        assert_eq!(q["state"], state_a);
        assert_eq!(q["redirect_uri"], provider.callback);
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
    fn github_viewer_promotion_stops_pending_logins_and_allows_unlink_only() {
        let db = Store::demo("UTC").unwrap();
        db.execute(
            "INSERT INTO users VALUES('v','observer','unused','viewer','default',1,0)",
            [],
        )
        .unwrap();
        let viewer = session_for(&db, "v");
        update(&db, &viewer, Some("12345"), &V::Null).unwrap();
        let login = ticket(identify(&db, "12345", None).unwrap());
        assert_eq!(check(&db, &login, "", None).unwrap(), "v");
        db.execute(
            "UPDATE users SET role='admin',project=NULL WHERE id='v'",
            [],
        )
        .unwrap();
        let promoted = session_for(&db, "v");
        assert!(check(&db, &login, "", None).is_err());
        assert!(identify(&db, "12345", None).is_err());
        let revoke = json!({"github":"12345","link":db.setting(&key("v")).unwrap()["link"]});
        update(&db, &promoted, None, &revoke).unwrap();
        assert!(db.setting(&key("v")).unwrap().is_null());
        assert!(identify(&db, "12345", Some(promoted.hash.clone())).is_err());
        assert!(update(&db, &promoted, Some("12345"), &V::Null).is_err());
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
        let revoke = json!({"github":gh, "link":db.setting(&key("u1")).unwrap()["link"]});
        update(&db, &a, None, &revoke).unwrap();
        assert!(db.setting(&key("u1")).unwrap().is_null());
        update(&db, &a, Some(gh), &V::Null).unwrap();
        assert!(check(&db, &login, "", None).is_err());
        assert!(update(&db, &a, None, &revoke).is_err());
        let mut fresh = ticket(identify(&db, gh, None).unwrap());
        assert_eq!(check(&db, &fresh, "", None).unwrap(), a.id);
        fresh.expires = now() - 1;
        assert!(check(&db, &fresh, "", None).is_err());
    }
}
