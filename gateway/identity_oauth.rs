//! Additional OAuth 2.0 profile sources. Public issuer configuration is
//! separate from account links. No signup, role mapping, email lookup or
//! identity token parsing takes place here.
use super::*;
use crate::server::Query;
use axum::response::Redirect;
use handoff::{Action, Flows};
use rusqlite::OptionalExtension;
use std::sync::OnceLock;

#[path = "identity_oauth_provider.rs"]
mod provider;
use provider::{Provider, slug};

type Ticket = handoff::Ticket<Identity>;
const PREFIX: &str = "identity:oauth:";

#[derive(Clone)]
struct Source {
    id: String,
    label: String,
    origin: String,
    namespace: String,
}
#[derive(Clone)]
struct Identity {
    source: Source,
    digest: String,
    hint: String,
}
impl Identity {
    fn new(source: Source, subject: &str) -> Self {
        let digest = sha(&json!([source.namespace, subject]).to_string());
        let hint = if subject.len() > 6 && subject.bytes().all(|c| c.is_ascii_digit()) {
            format!("尾号 {}", &subject[subject.len() - 4..])
        } else {
            format!("标识 {}", &digest[..8])
        };
        Self {
            source,
            digest,
            hint,
        }
    }
}

struct Catalog {
    providers: Vec<Provider>,
    invalid: bool,
}
impl Catalog {
    fn load(app: &App) -> Self {
        let empty = Self {
            providers: vec![],
            invalid: false,
        };
        if app.cfg.demo {
            return empty;
        }
        let Some(raw) = crate::config::var("NICEAPI_OAUTH_PROVIDERS") else {
            return empty;
        };
        let sources = app
            .cfg
            .origin
            .as_deref()
            .and_then(|origin| provider::parse(origin, &raw, crate::config::var));
        Self {
            invalid: sources.is_none(),
            providers: sources.unwrap_or_default(),
        }
    }
    fn get(&self, id: &str) -> Result<&Provider> {
        self.providers
            .iter()
            .find(|v| v.source.id == id)
            .ok_or_else(Error::missing)
    }
    fn public(&self) -> Vec<V> {
        self.providers.iter().map(Provider::public).collect()
    }
}

pub(super) struct Service {
    providers: OnceLock<Catalog>,
    flows: Flows<Identity>,
}
impl Service {
    pub fn new() -> Self {
        Self {
            providers: OnceLock::new(),
            flows: Flows::new("__Host-nice_oauth", expired),
        }
    }
}
fn catalog(app: &App) -> &Catalog {
    app.auth.oauth.providers.get_or_init(|| Catalog::load(app))
}
pub(super) fn options(app: &App) -> Vec<V> {
    catalog(app).public()
}
fn expired() -> Error {
    Error::new(409, "oauth_expired", "授权已变化或过期，请重新发起。")
}
fn busy_link() -> Error {
    Error::new(
        409,
        "oauth_bound",
        "已有绑定，无法覆盖。请在安全设置核对后解除原关联。",
    )
}
fn key(source: &str, uid: &str) -> String {
    format!("{PREFIX}{source}:{uid}")
}

fn list(db: &Store, s: &Session, sources: Vec<V>, invalid: bool) -> Result<V> {
    let can_bind = handoff::require_member(s).is_ok();
    let rows=db.all("SELECT value AS 'row:json' FROM config WHERE key GLOB 'identity:oauth:*' AND value->>'owner'=? ORDER BY key",[&s.id])?;
    let links=rows.into_iter().map(|row|{
        let v=&row["row"];
        json!({"id":v["provider"],"label":v["label"],"origin":v["origin"],"hint":v["hint"],"link":v["link"],"enabled":
            can_bind && sources.iter().any(|p| p["id"]==v["provider"] && p["namespace"]==v["namespace"])})
    }).collect::<Vec<_>>();
    let public = sources
        .into_iter()
        .map(|mut v| {
            if let Some(o) = v.as_object_mut() {
                o.remove("namespace");
            }
            v
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"providers":public,"links":links,"canBind":can_bind,"invalid":s.is_admin() && invalid}),
    )
}

fn vacant(db: &Store, s: &Session, source: &str) -> Result<()> {
    handoff::require_member(s)?;
    if !db.setting(&key(source, &s.id))?.is_null() {
        return Err(busy_link());
    }
    if db.scalar(
        "SELECT COUNT(*) FROM config WHERE key GLOB 'identity:oauth:*' AND value->>'owner'=?",
        [&s.id],
    )? >= 12
    {
        return Err(Error::invalid("请先解除不再使用的团队登录方式。"));
    }
    Ok(())
}

fn available(db: &Store, s: &Session, identity: &Identity) -> Result<()> {
    vacant(db, s, &identity.source.id)?;
    if db.exists(
        "SELECT 1 FROM config WHERE key GLOB 'identity:oauth:*' AND value->>'digest'=?",
        [&identity.digest],
    )? {
        return Err(busy_link());
    }
    Ok(())
}

fn find(db: &Store, identity: &Identity) -> Result<Option<(String, String)>> {
    let prefix = format!("{PREFIX}{}:", identity.source.id);
    Ok(db
        .query_row(
            "SELECT u.id,c.value->>'link' FROM users u JOIN config c ON c.key=?1||u.id
        WHERE u.enabled=1 AND u.role IN ('member','viewer') AND c.value->>'owner'=u.id
        AND c.value->>'namespace'=?2 AND c.value->>'digest'=?3",
            params![prefix, identity.source.namespace, identity.digest],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

fn identify(db: &Store, identity: &Identity, owner: Option<String>) -> Result<Action> {
    if let Some(owner) = owner {
        let s = require(db, &owner, None)?;
        available(db, &s, identity)?;
        return Ok(Action::Bind { owner });
    }
    let (uid, link) = find(db, identity)?.ok_or_else(|| {
        Error::new(
            409,
            "oauth_unbound",
            "此身份尚未绑定可登录的成员账号。请先用账号密码登录后绑定。",
        )
    })?;
    Ok(Action::Login { uid, link })
}

fn check(db: &Store, ticket: &Ticket, hash: &str, csrf: Option<&str>) -> Result<String> {
    if ticket.expires <= now() {
        return Err(expired());
    }
    match &ticket.kind {
        Action::Bind { owner } => {
            if !same(owner, hash) {
                return Err(expired());
            }
            let s = require(db, hash, csrf)?;
            available(db, &s, &ticket.subject)?;
            Ok(s.id)
        }
        Action::Login { uid, link } => {
            if session(db, hash)?.is_some() {
                return Err(Error::conflict());
            }
            let (current, revision) = find(db, &ticket.subject)?.ok_or_else(expired)?;
            if &current != uid || &revision != link {
                return Err(expired());
            }
            Ok(current)
        }
    }
}

fn bind(db: &Store, s: &Session, subject: &Identity) -> Result<()> {
    available(db, s, subject)?;
    let src = &subject.source;
    let storage = key(&src.id, &s.id);
    db.set(
        &storage,
        &json!({
            "owner":s.id,"provider":src.id,"namespace":src.namespace,"digest":subject.digest,
            "hint":subject.hint,"label":src.label,"origin":src.origin,"link":id("link")
        }),
    )?;
    changed(db, s, "identity.oauth.bind", &src.id)
}

// Unlink works even after the provider was removed or the account promoted.
// Require the exact link revision shown to this user, not just a provider ID.
fn unlink(db: &Store, s: &Session, d: &V) -> Result<()> {
    let source = text(d, "provider", 24)?;
    if !slug(source) {
        return Err(Error::invalid("请选择有效的登录方式。"));
    }
    let storage = key(source, &s.id);
    let linked = db.setting(&storage)?;
    if linked["owner"] != s.id || linked["link"] != text(d, "link", 64)? {
        return Err(Error::conflict());
    }
    db.execute("DELETE FROM config WHERE key=?", [storage])?;
    changed(db, s, "identity.oauth.unbind", source)
}

fn changed(db: &Store, s: &Session, event: &str, provider: &str) -> Result<()> {
    crate::identity::cancel_reset(db, &s.id)?;
    let others = db.execute(
        "DELETE FROM sessions WHERE user=? AND hash<>?",
        params![s.id, s.hash],
    )?;
    db.audit(
        &s.name,
        event,
        &s.id,
        json!({"provider":provider,"revoked":others}),
    )
}

fn sign_in(db: &Store, ticket: &Ticket, hash: &str, d: &V, dev: &str) -> Result<(V, String)> {
    let uid = check(db, ticket, hash, None)?;
    if mfa::verify(db, &uid, d)? {
        db.execute("DELETE FROM sessions WHERE user=?", [&uid])?;
    }
    issue(
        db,
        &uid,
        &format!("{dev} · {}", ticket.subject.source.label),
        false,
    )
}

pub async fn callback(
    app: &App,
    _ip: IpAddr,
    h: &HeaderMap,
    provider: &str,
    q: Query,
) -> Result<Response> {
    let source = catalog(app).get(provider)?;
    let issuer_ok = q.get("iss").is_none_or(|iss| iss == &source.source.origin);
    let cancelled = Error::new(
        409,
        "oauth_cancelled",
        "授权未完成，可以返回重新选择登录方式。",
    );
    let _ = app
        .auth
        .oauth
        .flows
        .receive(
            h,
            q,
            &source.source.namespace,
            cancelled,
            |code, verifier, owner| async move {
                if !issuer_ok {
                    return Err(expired());
                }
                let subject = source
                    .authorize(app.net.public_client(), &code, &verifier)
                    .await
                    .ok_or_else(|| {
                        Error::new(
                            409,
                            "oauth_unavailable",
                            "暂时无法确认团队身份，请稍后重试。",
                        )
                    })?;
                app.db
                    .call(move |db| {
                        let kind = identify(db, &subject, owner)?;
                        Ok((subject, kind))
                    })
                    .await
            },
        )
        .await;
    Ok(Redirect::to("/#/oauth").into_response())
}

fn matches_ticket(ticket: &Ticket, d: &V) -> bool {
    d["provider"] == ticket.subject.source.id && ticket.matches_intent(d)
}

pub(super) async fn handle(
    app: &App,
    remote: IpAddr,
    h: &HeaderMap,
    path: &str,
    d: V,
    read: bool,
) -> Result<Response> {
    let cfg = catalog(app);
    let hash = cookie(h);
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    let flows = &app.auth.oauth.flows;
    if !read && (!d.is_object() || d.to_string().len() > 4096) {
        return Err(Error::invalid("授权请求格式错误或过长。"));
    }
    if read && path == "info" {
        let sources = cfg
            .providers
            .iter()
            .map(|p| {
                let mut item = p.public();
                item["namespace"] = json!(p.source.namespace);
                item
            })
            .collect();
        let invalid = cfg.invalid;
        let data = app
            .db
            .call(move |db| list(db, &require(db, &hash, None)?, sources, invalid))
            .await?;
        return Ok(Json(data).into_response());
    }
    if !read && path == "unlink" && !app.cfg.demo {
        app.auth.attempt(remote)?;
        let proof = reauth(app, &hash, &csrf, &d, false).await?;
        app.db
            .write(move |db| {
                let s = require(db, &hash, Some(&csrf))?;
                check_proof(db, &s, &proof, &d)?;
                unlink(db, &s, &d)
            })
            .await?;
        return flows.attach(Json(json!({"ok":true})).into_response(), "");
    }
    if cfg.providers.is_empty() {
        return Err(Error::missing());
    }
    match (path, read) {
        ("begin", false) => {
            app.auth.attempt(remote)?;
            let provider = cfg.get(text(&d, "provider", 24)?)?;
            let id = provider.source.id.clone();
            let bind = choice(text(&d, "mode", 8)?, &["bind", "login"])? == "bind";
            let owner = app
                .db
                .call(move |db| {
                    if bind {
                        let s = require(db, &hash, Some(&csrf))?;
                        vacant(db, &s, &id)?;
                        return Ok(Some(hash));
                    }
                    if session(db, &hash)?.is_some() {
                        return Err(Error::new(
                            409,
                            "already_signed_in",
                            "当前已登录，请先退出。",
                        ));
                    }
                    if !db.exists("SELECT 1 FROM users WHERE enabled=1", [])? {
                        return Err(Error::missing());
                    }
                    Ok(None)
                })
                .await?;
            flows.begin(&provider.source.namespace, owner, |state, verifier| {
                provider.url(state, verifier)
            })
        }
        ("confirm", true) => {
            let ticket = flows.peek(h)?;
            let data=app.db.call(move |db|{
                let uid=check(db,&ticket,&hash,None)?;
                let needs=db.exists("SELECT 1 FROM authenticators WHERE user=?",[uid])?;
                let id=&ticket.subject;
                Ok(json!({"mode":ticket.mode(),"provider":id.source.id,"label":id.source.label,"origin":id.source.origin,
                   "hint":id.hint,"confirmation":ticket.confirmation,"twoFactor":needs,"expires":ticket.expires}))
            }).await?;
            Ok(Json(data).into_response())
        }
        ("cancel", false) => {
            let ticket = flows.peek(h)?;
            if !matches_ticket(&ticket, &d) {
                return Err(expired());
            }
            if ticket.mode() == "bind" {
                app.db
                    .call(move |db| check(db, &ticket, &hash, Some(&csrf)))
                    .await?;
            }
            flows.take(h, |ticket| matches_ticket(ticket, &d))?;
            flows.attach(Json(json!({"ok":true})).into_response(), "")
        }
        ("complete", false) => {
            app.auth.attempt(remote)?;
            let (nonce, ticket) = flows.take(h, |ticket| matches_ticket(ticket, &d))?;
            let result = complete(app, hash, csrf, d, ticket.clone(), device(h)).await;
            match result {
                Ok(r) => flows.attach(r, ""),
                Err(e) => {
                    if matches!(
                        e.code,
                        "invalid_credentials" | "invalid_factor" | "factor_required" | "busy"
                    ) {
                        flows.retry(nonce, ticket);
                    }
                    Err(e)
                }
            }
        }
        _ => Err(Error::missing()),
    }
}

async fn complete(
    app: &App,
    hash: String,
    csrf: String,
    d: V,
    ticket: Ticket,
    dev: String,
) -> Result<Response> {
    if ticket.mode() == "bind" {
        let proof = reauth(app, &hash, &csrf, &d, false).await?;
        app.db
            .write(move |db| {
                check(db, &ticket, &hash, Some(&csrf))?;
                let s = require(db, &hash, Some(&csrf))?;
                check_proof(db, &s, &proof, &d)?;
                bind(db, &s, &ticket.subject)
            })
            .await?;
        return Ok(Json(json!({"ok":true})).into_response());
    }
    let out = app
        .db
        .write(move |db| sign_in(db, &ticket, &hash, &d, &dev))
        .await?;
    with_cookie(app, out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Store {
        let db = Store::demo("UTC").unwrap();
        db.execute("INSERT INTO users VALUES('a','apollo','unused','member','default',1,0),('b','boreas','unused','viewer','default',1,0),('c','controller','unused','admin',NULL,1,0)",[]).unwrap();
        db
    }

    fn session_for(db: &Store, uid: &str) -> Session {
        let (_, raw) = issue(db, uid, "fixture", false).unwrap();
        require(db, &sha(&raw), None).unwrap()
    }

    fn identity(ns: &str) -> Identity {
        let source = Source {
            id: "studio".into(),
            label: "工作账号".into(),
            origin: "https://login.example.org".into(),
            namespace: ns.into(),
        };
        Identity::new(source, "member-007")
    }

    #[test]
    fn oauth_links_are_not_transferable_across_accounts_issuers_rebindings_or_roles() {
        let db = db();
        let a = session_for(&db, "a");
        let b = session_for(&db, "b");
        let admin = session_for(&db, "c");
        let other = session_for(&db, "a");
        let subject = identity("first-issuer");
        assert!(identify(&db, &subject, None).is_err());
        assert!(bind(&db, &admin, &subject).is_err());
        let ticket = Ticket::new(
            subject.clone(),
            identify(&db, &subject, Some(a.hash.clone())).unwrap(),
            now() + 60_000,
        );
        assert!(check(&db, &ticket, &b.hash, Some(&b.csrf)).is_err());
        assert!(check(&db, &ticket, &a.hash, Some(&b.csrf)).is_err());
        assert_eq!(check(&db, &ticket, &a.hash, Some(&a.csrf)).unwrap(), "a");
        bind(&db, &a, &subject).unwrap();
        assert!(session(&db, &other.hash).unwrap().is_none());
        assert!(bind(&db, &b, &subject).is_err());
        assert!(identify(&db, &identity("replacement-issuer"), None).is_err());
        let login = Ticket::new(
            subject.clone(),
            identify(&db, &subject, None).unwrap(),
            now() + 60_000,
        );
        assert_eq!(check(&db, &login, "", None).unwrap(), "a");
        assert!(check(&db, &login, &b.hash, None).is_err());
        assert!(!matches_ticket(
            &login,
            &json!({"mode":"login","provider":"studio","confirmation":ticket.confirmation})
        ));
        assert!(matches_ticket(
            &login,
            &json!({"mode":"login","provider":"studio","confirmation":login.confirmation})
        ));
        assert!(!matches_ticket(
            &login,
            &json!({"mode":"login","provider":"other","confirmation":login.confirmation})
        ));
        let inactive = list(&db, &a, vec![], false).unwrap();
        let summary = &inactive["links"][0];
        assert_eq!(summary["enabled"], false);
        assert!(!inactive.to_string().contains("member-007"));
        assert!(summary.get("digest").is_none());
        let revoke = json!({"provider":"studio","link":summary["link"]});
        assert!(unlink(&db, &b, &revoke).is_err());
        unlink(&db, &a, &revoke).unwrap();
        bind(&db, &a, &subject).unwrap();
        assert!(unlink(&db, &a, &revoke).is_err());
        assert!(check(&db, &login, "", None).is_err());
        let outstanding = Ticket::new(
            subject.clone(),
            identify(&db, &subject, None).unwrap(),
            now() + 60_000,
        );
        assert_eq!(check(&db, &outstanding, "", None).unwrap(), "a");
        db.execute("UPDATE users SET enabled=0 WHERE id='a'", [])
            .unwrap();
        assert!(identify(&db, &subject, None).is_err());
        assert!(check(&db, &outstanding, "", None).is_err());
        db.execute(
            "UPDATE users SET enabled=1,role='admin',project=NULL WHERE id='a'",
            [],
        )
        .unwrap();
        assert!(identify(&db, &subject, None).is_err());
        assert!(check(&db, &outstanding, "", None).is_err());
        let promoted = session_for(&db, "a");
        assert!(vacant(&db, &promoted, "another").is_err());
        let linked = list(&db, &promoted, vec![], false).unwrap();
        assert_eq!(linked["canBind"], false);
        unlink(
            &db,
            &promoted,
            &json!({"provider":"studio","link":linked["links"][0]["link"]}),
        )
        .unwrap();
        assert!(db.setting(&key("studio", "a")).unwrap().is_null());
    }

    #[test]
    fn oauth_member_mfa_and_recovery_code_rules_apply_to_viewers_too() {
        let db = db();
        let owner = session_for(&db, "b");
        let identity = identity("team");
        bind(&db, &owner, &identity).unwrap();
        let kind = identify(&db, &identity, None).unwrap();
        let ticket = Ticket::new(identity, kind, now() + 60_000);
        db.execute("INSERT INTO authenticators VALUES('b','fixture',-1,0)", [])
            .unwrap();
        let first = sign_in(&db, &ticket, "", &V::Null, "test").unwrap_err();
        assert_eq!(first.code, "factor_required");
        let code = "ABCDABCDABCDABCDABCDABCD";
        db.execute(
            "INSERT INTO recovery_codes VALUES('b',?)",
            [sha(&format!("b:{code}"))],
        )
        .unwrap();
        let d = json!({"code":code,"role":"admin"});
        let (session, session_token) = sign_in(&db, &ticket, "", &d, "browser").unwrap();
        assert_eq!(session["user"]["role"], "viewer");
        assert_eq!(require(&db, &sha(&session_token), None).unwrap().id, "b");
        assert!(require(&db, &owner.hash, None).is_err());
        assert_eq!(
            sign_in(&db, &ticket, "", &d, "test").unwrap_err().code,
            "invalid_factor"
        );
    }
}
