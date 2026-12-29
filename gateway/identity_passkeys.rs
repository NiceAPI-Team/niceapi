//! Browser-bound WebAuthn. The configured HTTPS origin is the only trust
//! anchor. Neither a request Host nor a proxy header can select the RP.
use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use std::{sync::OnceLock, time::Duration};
use webauthn_rs::prelude::{
    DiscoverableAuthentication, Passkey, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Url, Uuid, Webauthn, WebauthnBuilder,
};

#[path = "identity_passkey_auth.rs"]
mod ceremonies;
#[path = "identity_passkey_data.rs"]
mod data;
pub(crate) use data::invalidate;

const COOKIE: &str = "__Host-nice_passkey";
const TTL_MS: i64 = 120_000;
const MAX_PENDING: usize = 128;
const MAX_KEYS: usize = 8;

struct Site {
    origin: String,
    rp: Webauthn,
}
impl Site {
    fn from_config(app: &App) -> Option<Self> {
        if app.cfg.demo || crate::config::var("NICEAPI_PASSKEYS").is_some_and(|v| v != "1") {
            return None;
        }
        let origin = app.cfg.origin.clone()?;
        let url = Url::parse(&origin).ok()?;
        let domain = url.domain()?;
        if url.scheme() != "https"
            || origin != url.origin().ascii_serialization()
            || domain.ends_with('.')
        {
            return None;
        }
        let rp = WebauthnBuilder::new(domain, &url)
            .ok()?
            .rp_name("NiceAPI")
            .allow_subdomains(false)
            .allow_any_port(false)
            .timeout(Duration::from_millis(TTL_MS as u64))
            .build()
            .ok()?;
        Some(Self { origin, rp })
    }
}

enum Stage {
    Enroll(Box<ceremonies::Enrollment>),
    SignIn(DiscoverableAuthentication),
    Verify(data::Proof),
}
impl Stage {
    fn name(&self) -> &'static str {
        match self {
            Self::Enroll(_) => "register/finish",
            Self::SignIn(_) => "login/finish",
            Self::Verify(_) => "login/complete",
        }
    }
}
struct Pending {
    nonce: String,
    expires: i64,
    stage: Stage,
}
#[derive(Default)]
pub(super) struct Service {
    site: OnceLock<Option<Arc<Site>>>,
    states: Mutex<HashMap<String, Pending>>,
}
fn expired() -> Error {
    Error::new(
        409,
        "passkey_expired",
        "本次验证已失效，请重新使用通行密钥。",
    )
}
fn invalid() -> Error {
    Error::new(
        401,
        "invalid_passkey",
        "无法确认通行密钥，请重新验证或使用密码登录。",
    )
}
fn site(app: &App) -> Option<Arc<Site>> {
    app.auth
        .passkeys
        .site
        .get_or_init(|| Site::from_config(app).map(Arc::new))
        .clone()
}
pub(super) fn enabled(app: &App) -> bool {
    site(app).is_some()
}

fn browser(h: &HeaderMap) -> Option<String> {
    let mut entries = h
        .get_all("cookie")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|v| v.trim().split_once('='))
        .filter(|(name, _)| *name == COOKIE);
    let (_, v) = entries.next()?;
    (v.len() == 43 && entries.next().is_none()).then(|| sha(v))
}
fn attach(mut response: Response, raw: &str) -> Result<Response> {
    let age = if raw.is_empty() { 0 } else { TTL_MS / 1000 };
    let cookie =
        format!("{COOKIE}={raw}; Max-Age={age}; Path=/; SameSite=Strict; HttpOnly; Secure");
    response
        .headers_mut()
        .append(SET_COOKIE, cookie.parse().map_err(|_| Error::internal())?);
    Ok(response)
}
impl Service {
    fn begin(&self, h: &HeaderMap, stage: Stage, mut body: V) -> Result<Response> {
        let mut states = self.states.lock().unwrap_or_else(|e| e.into_inner());
        let ts = now();
        states.retain(|_, s| s.expires > ts);
        if let Some(old) = browser(h) {
            states.remove(&old);
        }
        if states.len() >= MAX_PENDING {
            return Err(Error::busy());
        }
        let raw = token();
        let nonce = token();
        let expires = ts + TTL_MS;
        body["flow"] = json!(nonce);
        body["expires"] = json!(expires);
        states.insert(
            sha(&raw),
            Pending {
                nonce,
                expires,
                stage,
            },
        );
        drop(states);
        attach(Json(body).into_response(), &raw)
    }
    fn claim(&self, h: &HeaderMap, d: &V, action: &str) -> Result<Pending> {
        let key = browser(h).ok_or_else(expired)?;
        let nonce = d["flow"].as_str().ok_or_else(expired)?;
        let mut states = self.states.lock().unwrap_or_else(|e| e.into_inner());
        let entry = states.get(&key).ok_or_else(expired)?;
        if entry.expires <= now() || entry.stage.name() != action || !same(nonce, &entry.nonce) {
            return Err(expired());
        }
        // There is no replay window, even if verification is still running.
        states.remove(&key).ok_or_else(expired)
    }
}

fn origin(app: &App, h: &HeaderMap) -> Result<()> {
    if h.get_all("origin").iter().count() != 1
        || app
            .cfg
            .origin
            .as_deref()
            .is_some_and(|v| header(h, "origin") != Some(v))
        || header(h, "sec-fetch-site").is_some_and(|v| v != "same-origin")
        || header(h, "x-niceapi") != Some("1")
    {
        return Err(Error::new(403, "bad_origin", "请从本站页面重新发起验证。"));
    }
    Ok(())
}

pub(super) async fn handle(
    app: &App,
    remote: IpAddr,
    h: &HeaderMap,
    path: &str,
    d: V,
    read: bool,
) -> Result<Response> {
    if app.cfg.demo {
        return Err(Error::missing());
    }
    let hash = cookie(h);
    let site = site(app);
    if read {
        if path != "info" {
            return Err(Error::missing());
        }
        let out = app
            .db
            .call(move |db| {
                let s = require(db, &hash, None)?;
                data::summary(db, &s, site.as_deref())
            })
            .await?;
        return Ok(Json(out).into_response());
    }
    origin(app, h)?;
    if !d.is_object() || d.to_string().len() > 40 * 1024 {
        return Err(Error::invalid("通行密钥数据格式错误或过长。"));
    }
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    if matches!(path, "rename" | "revoke") {
        app.auth.attempt(remote)?;
        let proof = reauth(app, &hash, &csrf, &d, false).await?;
        let revoke = path == "revoke";
        let out = app
            .db
            .write(move |db| {
                let s = require(db, &hash, Some(&csrf))?;
                check_proof(db, &s, &proof, &d)?;
                data::edit(db, &s, revoke, &d)
            })
            .await?;
        return Ok(Json(out).into_response());
    }
    let site = site.ok_or_else(Error::missing)?;
    let service = &app.auth.passkeys;
    match path {
        "register/begin" => {
            app.auth.attempt(remote)?;
            let proof = reauth(app, &hash, &csrf, &d, false).await?;
            let (state, options) = app
                .db
                .write(move |db| {
                    let s = require(db, &hash, Some(&csrf))?;
                    check_proof(db, &s, &proof, &d)?;
                    ceremonies::start_registration(db, &site, &s, &d)
                })
                .await?;
            service.begin(h, Stage::Enroll(Box::new(state)), options)
        }
        "login/begin" => {
            app.auth.attempt(remote)?;
            app.db.call(move |db| data::anonymous(db, &hash)).await?;
            let (options, state) = site
                .rp
                .start_discoverable_authentication()
                .map_err(|_| Error::internal())?;
            // Browser interaction is always started by an explicit button.
            service.begin(
                h,
                Stage::SignIn(state),
                json!({"publicKey":options.public_key}),
            )
        }
        "register/finish" | "login/finish" | "login/complete" => {
            let Pending { stage, expires, .. } = service.claim(h, &d, path)?;
            match stage {
                Stage::Enroll(enrollment) => {
                    let out = ceremonies::finish_registration(
                        app,
                        site,
                        *enrollment,
                        hash,
                        csrf,
                        d,
                        expires,
                    )
                    .await?;
                    attach(Json(out).into_response(), "")
                }
                Stage::SignIn(state) => {
                    let proof = ceremonies::verify(app, site, state, hash, d, expires).await?;
                    let factor = proof.factor;
                    service.begin(h, Stage::Verify(proof), json!({"twoFactor":factor}))
                }
                Stage::Verify(proof) => {
                    // A failed second factor consumes the grant too. A new
                    // biometric/PIN confirmation is required for a new attempt.
                    let device = device(h);
                    let out = app
                        .db
                        .write(move |db| data::login(db, &proof, &hash, &d, &device, expires))
                        .await?;
                    attach(with_cookie(app, out)?, "")
                }
            }
        }
        _ => Err(Error::missing()),
    }
}
