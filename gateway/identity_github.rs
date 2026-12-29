//! Optional sign-in for explicitly linked, existing accounts only.
//! Never merge by username or email and never alter roles during sign-in.
use super::*;
#[path = "identity_github_flow.rs"]
mod flow;
pub use flow::callback;
use flow::{Action, Provider, Ticket, expired};
pub(super) use flow::{Flows, new_flows};

pub(super) fn enabled(app: &App) -> bool {
    Provider::config(app).is_some()
}

fn key(uid: &str) -> String {
    format!("identity:github:{uid}")
}

fn find(db: &Store, github: &str) -> Result<Option<(String, String)>> {
    use rusqlite::OptionalExtension;
    Ok(db.query_row("SELECT u.id, c.value->>'link' FROM users u JOIN config c ON c.key='identity:github:'||u.id WHERE c.value->>'id'=? AND u.enabled=1 AND u.role IN ('member','viewer')",
  [github],|row|Ok((row.get(0)?,row.get(1)?))).optional()?)
}

fn identify(db: &Store, github: &str, owner: Option<String>) -> Result<Action> {
    if let Some(owner) = owner {
        let s = require(db, &owner, None)?;
        available(db, &s, github)?;
        return Ok(Action::Bind { owner });
    }
    let (uid, link) = find(db, github)?
        .ok_or_else(|| Error::new(409, "github_unbound", "此 GitHub 身份还没有绑定可用账号。"))?;
    Ok(Action::Login { uid, link })
}
fn available(db: &Store, s: &Session, github: &str) -> Result<()> {
    handoff::require_member(s)?;
    if !db.setting(&key(&s.id))?.is_null()
        || db.exists(
            "SELECT 1 FROM config WHERE key GLOB 'identity:github:*' AND value->>'id'=?",
            [github],
        )?
    {
        return Err(Error::new(
            409,
            "github_bound",
            "已有绑定关系，无法覆盖。请先解除原绑定。",
        ));
    }
    Ok(())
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
                return Err(already_signed());
            }
            let (found, active) = find(db, &ticket.subject)?.ok_or_else(expired)?;
            if uid != &found || link != &active {
                return Err(expired());
            }
            Ok(found)
        }
    }
}

fn already_signed() -> Error {
    Error::new(409, "already_signed_in", "当前已登录，请先退出。")
}

fn update(db: &Store, s: &Session, github: Option<&str>, d: &V) -> Result<()> {
    let event = if let Some(gh) = github {
        available(db, s, gh)?;
        // A new link revision invalidates an outstanding login after unlink/relink.
        db.set(&key(&s.id), &json!({"id":gh,"link":id("link")}))?;
        "identity.github.bind"
    } else {
        let linked = db.setting(&key(&s.id))?;
        if text(d, "github", 24)? != linked["id"] || text(d, "link", 64)? != linked["link"] {
            return Err(Error::conflict());
        }
        db.execute("DELETE FROM config WHERE key=?", [key(&s.id)])?;
        "identity.github.unbind"
    };
    crate::identity::cancel_reset(db, &s.id)?;
    let others = db.execute(
        "DELETE FROM sessions WHERE user=? AND hash<>?",
        params![s.id, s.hash],
    )?;
    db.audit(&s.name, event, &s.id, json!({"revoked":others}))
}

fn matches_ticket(ticket: &Ticket, d: &V) -> bool {
    d["github"] == ticket.subject && ticket.matches_intent(d)
}

pub(super) async fn handle(
    app: &App,
    remote: IpAddr,
    h: &HeaderMap,
    path: &str,
    d: V,
    read: bool,
) -> Result<Response> {
    let cfg = Provider::config(app);
    let hash = cookie(h);
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    if path == "info" && read {
        let enabled = cfg.is_some();
        return Ok(Json(
            app.db
                .call(move |db| {
                    let mut info = json!({"enabled":enabled,"github":null});
                    if let Some(s) = session(db, &hash)? {
                        info["enabled"] = json!(enabled && handoff::require_member(&s).is_ok());
                        let linked = db.setting(&key(&s.id))?;
                        if !linked.is_null() {
                            info["github"] = linked["id"].clone();
                            info["link"] = linked["link"].clone();
                        }
                    }
                    Ok(info)
                })
                .await?,
        )
        .into_response());
    }
    if !read && (!d.is_object() || d.to_string().len() > 4096) {
        return Err(Error::invalid("授权请求格式错误或过长"));
    }
    // A user can always disconnect a previous binding, even if the operator
    // subsequently disables OAuth or removes the provider credentials.
    if path == "unlink" && !read && !app.cfg.demo {
        app.auth.attempt(remote)?;
        let proof = reauth(app, &hash, &csrf, &d, false).await?;
        app.db
            .write(move |db| {
                let s = require(db, &hash, Some(&csrf))?;
                check_proof(db, &s, &proof, &d)?;
                update(db, &s, None, &d)
            })
            .await?;
        return app
            .auth
            .github
            .attach(Json(json!({"ok":true})).into_response(), "");
    }
    let provider = cfg.ok_or_else(Error::missing)?;
    let flows = &app.auth.github;
    match (path, read) {
        ("begin", false) => {
            app.auth.attempt(remote)?;
            let bind = choice(text(&d, "mode", 8)?, &["login", "bind"])? == "bind";
            let owner = app
                .db
                .call(move |db| {
                    if bind {
                        let s = require(db, &hash, Some(&csrf))?;
                        handoff::require_member(&s)?;
                        if !db.setting(&key(&s.id))?.is_null() {
                            return Err(Error::conflict());
                        }
                        return Ok(Some(hash));
                    }
                    if session(db, &hash)?.is_some() {
                        return Err(already_signed());
                    }
                    if !db.exists("SELECT 1 FROM users WHERE enabled=1", [])? {
                        return Err(Error::missing());
                    }
                    Ok(None)
                })
                .await?;
            flows.begin("github", owner, |state, verifier| {
                provider.url(state, verifier)
            })
        }
        ("confirm", true) => {
            let ticket = flows.peek(h)?;
            let out = app
                .db
                .call(move |db| {
                    let uid = check(db, &ticket, &hash, None)?;
                    let mfa = db.exists("SELECT 1 FROM authenticators WHERE user=?", [uid])?;
                    Ok(json!({
                        "mode":ticket.mode(), "github":ticket.subject, "confirmation":ticket.confirmation,
                        "twoFactor":mfa, "expires":ticket.expires
                    }))
                })
                .await?;
            Ok(Json(out).into_response())
        }
        ("cancel", false) => {
            let ticket = flows.peek(h)?;
            if !matches_ticket(&ticket, &d) {
                return Err(expired());
            }
            if matches!(ticket.kind, Action::Bind { .. }) {
                let copy = ticket.clone();
                app.db
                    .call(move |db| {
                        check(db, &copy, &hash, Some(&csrf))?;
                        Ok(())
                    })
                    .await?;
            }
            flows.take(h, |ticket| matches_ticket(ticket, &d))?;
            app.auth
                .github
                .attach(Json(json!({"ok":true})).into_response(), "")
        }
        ("complete", false) => {
            app.auth.attempt(remote)?;
            let (nonce, ticket) = flows.take(h, |ticket| matches_ticket(ticket, &d))?;
            let dev = device(h);
            let done = complete(app, hash, csrf, d, ticket.clone(), dev).await;
            match done {
                Ok(r) => app.auth.github.attach(r, ""),
                Err(e) => {
                    if matches!(
                        e.code,
                        "invalid_credentials" | "factor_required" | "invalid_factor" | "busy"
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
    if matches!(ticket.kind, Action::Bind { .. }) {
        let proof = reauth(app, &hash, &csrf, &d, false).await?;
        app.db
            .write(move |db| {
                check(db, &ticket, &hash, Some(&csrf))?;
                let s = require(db, &hash, Some(&csrf))?;
                check_proof(db, &s, &proof, &d)?;
                update(db, &s, Some(&ticket.subject), &d)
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
fn sign_in(db: &Store, ticket: &Ticket, hash: &str, d: &V, dev: &str) -> Result<(V, String)> {
    let uid = check(db, ticket, hash, None)?;
    if mfa::verify(db, &uid, d)? {
        db.execute("DELETE FROM sessions WHERE user=?", [&uid])?;
    }
    issue(db, &uid, &format!("{dev} · GitHub"), false)
}
