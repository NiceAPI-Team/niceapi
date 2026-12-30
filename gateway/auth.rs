use crate::{
    crypto::{id, password_hash, same, sha, token},
    db::{Store, now},
    error::{Error, Result, choice, flag, text},
    mfa,
    network::header,
    server::App,
};
use axum::{
    Json,
    http::{HeaderMap, header::SET_COOKIE},
    response::{IntoResponse, Response},
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Arc, Mutex},
};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

#[path = "automation.rs"]
mod automation;
pub(crate) use automation::invalidate as invalidate_management;
pub use automation::read_api as automation_read;
#[path = "identity_handoff.rs"]
mod handoff;
#[path = "identity_oauth.rs"]
mod oauth;
pub use oauth::callback as oauth_callback;
#[path = "identity_github.rs"]
mod github;
pub use github::callback as github_callback;
#[path = "identity_permissions.rs"]
mod permissions;
pub(crate) use permissions::PaymentReview;
pub(crate) use permissions::invalidate as invalidate_delegation;
#[path = "identity_passkeys.rs"]
mod passkeys;
pub(crate) use passkeys::invalidate as invalidate_passkeys;
const TTL: i64 = 43_200_000;
pub struct Auth {
    github: github::Flows,
    passkeys: passkeys::Service,
    oauth: oauth::Service,
    attempts: Mutex<HashMap<IpAddr, (i64, u32)>>,
    workers: Arc<Semaphore>,
}
impl Auth {
    pub fn new() -> Self {
        Self {
            github: github::new_flows(),
            passkeys: passkeys::Service::default(),
            oauth: oauth::Service::new(),
            attempts: Mutex::new(HashMap::new()),
            workers: Arc::new(Semaphore::new(2)),
        }
    }
    fn attempt(&self, addr: IpAddr) -> Result<()> {
        let mut map = self.attempts.lock().unwrap_or_else(|e| e.into_inner());
        let t = now();
        if map.len() > 4096 {
            map.retain(|_, (until, _)| *until > t);
        }
        if map.len() > 8192 {
            return Err(Error::busy());
        }
        let e = map.entry(addr).or_insert((t + 60000, 0));
        if e.0 < t {
            *e = (t + 60000, 0)
        }
        if e.1 >= 12 {
            return Err(Error::new(429, "rate_limit", "尝试次数过多，请稍后再试"));
        }
        e.1 += 1;
        Ok(())
    }
    async fn derive(&self, password: &str, stored: Option<&str>) -> Result<String> {
        let permit = self
            .workers
            .clone()
            .try_acquire_owned()
            .map_err(|_| Error::new(429, "busy", "登录请求过多，请稍后再试"))?;
        let password = Zeroizing::new(password.to_owned());
        let stored = stored.map(str::to_owned);
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            password_hash(&password, stored.as_deref())
        })
        .await
        .map_err(|_| Error::internal())?
    }
}
#[derive(Clone)]
pub struct Session {
    pub id: String,
    pub name: String,
    pub role: String,
    pub project: Option<String>,
    pub csrf: String,
    pub hash: String,
    pub expires: i64,
    pub created: i64,
}
impl Session {
    pub fn is_admin(&self) -> bool {
        self.role == "admin"
    }
    pub fn admin(&self) -> Result<()> {
        if self.is_admin() {
            Ok(())
        } else {
            Err(Error::forbidden())
        }
    }
    pub fn edit(&self) -> Result<()> {
        if self.role == "viewer" {
            Err(Error::forbidden())
        } else {
            Ok(())
        }
    }
    pub fn scope(&self, project: &str) -> Result<()> {
        if self.is_admin() || self.project.as_deref() == Some(project) {
            Ok(())
        } else {
            Err(Error::forbidden())
        }
    }
    pub fn project(&self) -> &str {
        self.project.as_deref().unwrap_or("default")
    }
    pub fn user_info(&self, db: &Store) -> Result<V> {
        let mut user = self.user();
        if let Some(grant) = permissions::summary(db, self)? {
            user["delegation"] = grant;
        }
        Ok(user)
    }
    pub fn user(&self) -> V {
        json!({"id":self.id,"name":self.name,"role":self.role,"project":self.project,"created":self.created})
    }
}
pub fn cookie(h: &HeaderMap) -> String {
    header(h, "cookie")
        .unwrap_or("")
        .split(';')
        .find_map(|s| {
            s.trim()
                .strip_prefix("nice_session=")
                .filter(|t| t.len() == 43)
                .map(sha)
        })
        .unwrap_or_default()
}
pub fn session(db: &Store, hash: &str) -> Result<Option<Session>> {
    use rusqlite::OptionalExtension;
    if hash.len() != 64 {
        return Ok(None);
    }
    Ok(db.prepare_cached("SELECT u.id,u.name,u.role,u.project,s.csrf,s.expires,u.created FROM sessions s JOIN users u ON s.user=u.id WHERE s.hash=? AND s.expires>? AND u.enabled=1")?.query_row(params![hash,now()],|r|{
        Ok(Session{id:r.get(0)?,name:r.get(1)?,role:r.get(2)?,project:r.get(3)?,csrf:r.get(4)?,expires:r.get(5)?,created:r.get(6)?,hash:hash.into()})
    }).optional()?)
}
pub fn require(db: &Store, hash: &str, csrf: Option<&str>) -> Result<Session> {
    let s = session(db, hash)?.ok_or_else(|| Error::new(401, "unauthorized", "请先登录"))?;
    if csrf.is_some_and(|value| !same(value, &s.csrf)) {
        return Err(Error::new(403, "bad_csrf", "登录状态已变更，请刷新页面"));
    }
    Ok(s)
}
pub fn who(db: &Store, s: Option<&Session>, demo: bool) -> Result<V> {
    let mut data = json!({"version":env!("CARGO_PKG_VERSION"),"engine":"rust","setup":!db.exists("SELECT 1 FROM users",[])?,"zone":db.zone.name(),"demo":demo,"user":s.map(|s|s.user_info(db)).transpose()?,"statusPage":db.setting("statusPage")?["enabled"]==true});
    if let Some(s) = s {
        data["csrf"] = json!(s.csrf);
        data["expires"] = json!(s.expires);
        data["twoFactor"] = json!(db.exists("SELECT 1 FROM authenticators WHERE user=?", [&s.id])?);
        data["look"] = db.setting(&format!("profile:{}", s.id))?;
    }
    Ok(data)
}
fn issue(db: &Store, uid: &str, device: &str, demo: bool) -> Result<(V, String)> {
    let raw = token();
    let hash = sha(&raw);
    let t = now();
    db.execute("DELETE FROM sessions WHERE expires<=?", [t])?;
    db.execute(
        "INSERT INTO sessions VALUES(?,?,?,?)",
        params![hash, uid, token(), t + TTL],
    )?;
    db.execute(
        "INSERT INTO session_devices VALUES(?,?,?)",
        params![hash, device, t],
    )?;
    db.execute("DELETE FROM sessions WHERE hash IN(SELECT hash FROM sessions WHERE user=? ORDER BY expires DESC,rowid DESC LIMIT -1 OFFSET 10)",[uid])?;
    let s = require(db, &hash, None)?;
    db.audit(&s.name, "session.login", uid, json!({"device":device}))?;
    Ok((who(db, Some(&s), demo)?, raw))
}
fn with_cookie(app: &App, (data, token): (V, String)) -> Result<Response> {
    let secure = if app
        .cfg
        .origin
        .as_ref()
        .is_some_and(|v| v.starts_with("https://"))
    {
        "; Secure"
    } else {
        ""
    };
    let age = if token.is_empty() { 0 } else { TTL / 1000 };
    let cookie = format!(
        "nice_session={token}; Max-Age={age}; Path=/api; HttpOnly; SameSite=Strict{secure}"
    );
    Ok(([(SET_COOKIE, cookie)], Json(data)).into_response())
}
pub fn nickname(d: &V) -> Result<&str> {
    let name = text(d, "name", 48)?;
    if name.chars().count() < 2
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || "@_+.-".contains(c))
    {
        return Err(Error::invalid("用户名需为 2 至 48 位中英文、数字或 @_+.-"));
    }
    Ok(name)
}
fn device(h: &HeaderMap) -> String {
    let ua = header(h, "user-agent").unwrap_or("");
    let br = if ua.contains("Edg/") {
        "Edge"
    } else if ua.contains("Firefox") {
        "Firefox"
    } else if ua.contains("Chrome") {
        "Chrome"
    } else if ua.contains("Safari") {
        "Safari"
    } else {
        "客户端"
    };
    let os = ["Android", "iPhone", "iPad", "Windows", "Macintosh", "Linux"]
        .iter()
        .find(|s| ua.contains(**s));
    os.map_or_else(|| br.into(), |v| format!("{br} · {v}"))
}
fn denied() -> Error {
    Error::new(401, "invalid_credentials", "用户名或密码错误")
}
pub async fn signin(app: &App, addr: IpAddr, h: &HeaderMap, path: &str, d: V) -> Result<Response> {
    let demo = app.cfg.demo;
    let dev = device(h);
    let old = cookie(h);
    if path == "demo" {
        if !demo {
            return Err(Error::missing());
        }
        let name = match d["role"].as_str() {
            Some("team") => "北辰设计",
            Some("self") => "林夏",
            Some("viewer") => "只读体验",
            _ => "许知遥",
        };
        return with_cookie(
            app,
            app.db
                .write(move |db| {
                    db.execute("DELETE FROM sessions WHERE hash=?", [old])?;
                    let uid: String = db.query_row(
                        "SELECT id FROM users WHERE name=? AND enabled=1",
                        [name],
                        |r| r.get(0),
                    )?;
                    issue(db, &uid, &dev, true)
                })
                .await?,
        );
    }
    if !matches!(path, "setup" | "login" | "join" | "enroll") {
        return Err(Error::missing());
    }
    app.auth.attempt(addr)?;
    if path == "setup" && !same(d["token"].as_str().unwrap_or(""), &app.cfg.setup) {
        return Err(Error::new(403, "invalid_setup", "首次初始化口令无效"));
    }
    let name = nickname(&d)?.to_owned();
    let password = d["password"].as_str().unwrap_or_default();
    let mode = path.to_owned();
    let stored = if path == "login" {
        let n = name.clone();
        app.db
            .call(move |db| db.find("SELECT password FROM users WHERE name=? AND enabled=1", [n]))
            .await?
            .and_then(|row| row["password"].as_str().map(str::to_owned))
    } else {
        None
    };
    let hash = app.auth.derive(password, stored.as_deref()).await?;
    if path == "login" && !same(&hash, stored.as_deref().unwrap_or("")) {
        return Err(denied());
    }
    let result = app
        .db
        .write(move |db| {
            let uid = match mode.as_str() {
                "setup" => {
                    if db.exists("SELECT 1 FROM users", [])? {
                        return Err(Error::new(403, "invalid_setup", "已完成初始化"));
                    }
                    let uid = id("u");
                    db.execute(
                        "INSERT INTO users VALUES(?,?,?,'admin',NULL,1,?)",
                        params![uid, name, hash, now()],
                    )?;
                    db.audit(&name, "setup", &uid, json!({"zone":db.zone.name()}))?;
                    uid
                }
                "login" => {
                    let uid: String = db
                        .query_row(
                            "SELECT id FROM users WHERE name=? AND password=? AND enabled=1",
                            params![name, hash],
                            |r| r.get(0),
                        )
                        .map_err(|_| denied())?;
                    if mfa::verify(db, &uid, &d)? {
                        db.execute("DELETE FROM sessions WHERE user=?", [&uid])?;
                    }
                    uid
                }
                _ => {
                    if session(db, &old)?.is_some() {
                        return Err(Error::new(409, "already_signed_in", "请退出当前账号后注册"));
                    }
                    crate::commerce::accept(db, &mode, text(&d, "token", 240)?, &name, &hash)?
                }
            };
            db.execute("DELETE FROM sessions WHERE hash=?", [old])?;
            issue(db, &uid, &dev, demo)
        })
        .await?;
    with_cookie(app, result)
}

pub async fn account(app: &App, h: &HeaderMap, path: &str, d: V, addr: IpAddr) -> Result<Response> {
    let hash = cookie(h);
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    let dev = device(h);
    if path == "logout" {
        app.db
            .write(move |db| {
                let s = require(db, &hash, Some(&csrf))?;
                db.execute("DELETE FROM sessions WHERE hash=?", [hash])?;
                db.audit(&s.name, "session.logout", &s.id, json!({}))
            })
            .await?;
        return with_cookie(app, (json!({"ok":true}), String::new()));
    }
    let change = path == "password";
    let mfa_action = path.strip_prefix("security/").map(str::to_string);
    let target = path.strip_prefix("users/").map(str::to_string);
    let admin = !change && mfa_action.is_none();
    let admin_password =
        admin && target.is_some() && d["password"].as_str().is_some_and(|s| !s.is_empty());
    let check = change
        || admin_password
        || mfa_action
            .as_deref()
            .is_some_and(|a| !matches!(a, "confirm" | "logout" | "logout-others"));
    if check || mfa_action.as_deref() == Some("confirm") {
        app.auth.attempt(addr)?
    }
    if admin && path != "users" && target.is_none() {
        return Err(Error::missing());
    }
    let h1 = hash.clone();
    let c1 = csrf.clone();
    let (uid, old) = app
        .db
        .call(move |db| {
            let s = require(db, &h1, Some(&c1))?;
            if admin {
                s.admin()?
            }
            let old: String =
                db.query_row("SELECT password FROM users WHERE id=?", [&s.id], |r| {
                    r.get(0)
                })?;
            Ok((s.id, old))
        })
        .await?;
    if target.as_ref() == Some(&uid) {
        return Err(Error::invalid("请在个人设置中更改自己的密码"));
    }
    if check {
        let attempt = app
            .auth
            .derive(d["current"].as_str().unwrap_or_default(), Some(&old))
            .await?;
        if !same(&attempt, &old) {
            return Err(denied());
        }
    }
    let new_password = if change
        || admin && (target.is_none() || d["password"].as_str().is_some_and(|s| !s.is_empty()))
    {
        Some(
            app.auth
                .derive(d["password"].as_str().unwrap_or(""), None)
                .await?,
        )
    } else {
        None
    };
    let demo = app.cfg.demo;
    let (out,raw)=app.db.write(move|db|{
        let s=require(db,&hash,Some(&csrf))?;
        if !db.exists("SELECT 1 FROM users WHERE id=? AND password=?",params![uid,old])?{return Err(Error::conflict())}
        if let Some(action)=mfa_action{return Ok((mfa::change(db,&s,&action,&d)?,None))}
        if change{
            mfa::verify(db,&s.id,&d)?;
            crate::identity::cancel_reset(db,&s.id)?;
            automation::invalidate(db,&s.id,"password")?;
            passkeys::invalidate(db,&s.id,"password")?;
            permissions::invalidate(db,&s.id,"password")?;
            db.execute("UPDATE users SET password=? WHERE id=?",params![new_password,s.id])?;
            db.execute("DELETE FROM sessions WHERE user=?",[&s.id])?;
            db.audit(&s.name,"user.password",&s.id,json!({}))?;
            let (out,raw)=issue(db,&s.id,&dev,demo)?;
            return Ok((out,Some(raw)))
        }
        s.admin()?;
        let role=choice(text(&d,"role",16)?,&["admin","member","viewer"])?;
        let project=if role=="admin"{None}else{Some(text(&d,"project",100)?)};
        let enabled=flag(&d,"enabled",true)?;
        let who=if let Some(id)=target{
            if admin_password{
                if role=="admin"||db.exists("SELECT 1 FROM users WHERE id=? AND role='admin'",[&id])?{return Err(Error::forbidden())}
                mfa::verify(db,&s.id,&d)?;
            }
            crate::identity::cancel_reset(db,&id)?;
            if admin_password || db.exists("SELECT 1 FROM users WHERE id=? AND (role<>? OR project IS NOT ? OR enabled<>?)",params![id,role,project,enabled])?{
                automation::invalidate(db,&id,"account")?;
                passkeys::invalidate(db,&id,"account")?;
                permissions::invalidate(db,&id,"account")?;
            }
            if db.execute("UPDATE users SET role=?,project=?,enabled=?,password=COALESCE(?,password) WHERE id=?",params![role,project,enabled,new_password,id])?!=1{return Err(Error::missing())}
            db.execute("DELETE FROM sessions WHERE user=?",[&id])?;
            id
        }else{
            let id=id("u");
            db.execute("INSERT INTO users VALUES(?,?,?,?,?,?,?)",params![id,nickname(&d)?,new_password,role,project,enabled,now()])?;
            id
        };
        db.audit(&s.name,"user.save",&who,json!({"role":role,"project":project,"enabled":enabled}))?;
        Ok((json!({"id":who}),None))
    }).await?;
    if let Some(raw) = raw {
        with_cookie(app, (out, raw))
    } else {
        Ok(Json(out).into_response())
    }
}

async fn reauth(app: &App, hash: &str, csrf: &str, d: &V, admin: bool) -> Result<String> {
    let (hash, csrf) = (hash.to_owned(), csrf.to_owned());
    let old: String = app
        .db
        .call(move |db| {
            let s = require(db, &hash, Some(&csrf))?;
            if admin {
                s.admin()?;
            }
            Ok(
                db.query_row("SELECT password FROM users WHERE id=?", [s.id], |row| {
                    row.get(0)
                })?,
            )
        })
        .await?;
    let derived = app
        .auth
        .derive(d["current"].as_str().unwrap_or_default(), Some(&old))
        .await?;
    if !same(&derived, &old) {
        return Err(denied());
    }
    Ok(old)
}
fn check_proof(db: &Store, s: &Session, old: &str, d: &V) -> Result<()> {
    if !db.exists(
        "SELECT 1 FROM users WHERE id=? AND password=?",
        params![s.id, old],
    )? {
        return Err(Error::conflict());
    }
    mfa::verify(db, &s.id, d)?;
    Ok(())
}

// All mutations use the gateway's same-origin X-NiceAPI guard. Administrative
// decisions also require a current admin session and its per-session CSRF value.
pub async fn identity(
    app: &App,
    remote: IpAddr,
    h: &HeaderMap,
    p: &str,
    d: V,
    read: bool,
) -> Result<Response> {
    use crate::identity as ops;
    let path = p
        .strip_prefix("identity/")
        .ok_or_else(Error::missing)?
        .to_owned();
    if let Some(action) = path.strip_prefix("automation/") {
        return automation::manage(app, remote, h, action, d, read).await;
    }
    if let Some(action) = path.strip_prefix("permissions/") {
        return permissions::handle(app, remote, h, action, d, read).await;
    }
    if let Some(action) = path.strip_prefix("passkeys/") {
        return passkeys::handle(app, remote, h, action, d, read).await;
    }
    if let Some(action) = path.strip_prefix("oauth/") {
        return oauth::handle(app, remote, h, action, d, read).await;
    }
    if let Some(action) = path.strip_prefix("github/") {
        return github::handle(app, remote, h, action, d, read).await;
    }
    let hash = cookie(h);
    if read {
        // No additional provider request on a standard login page.
        let github = path == "options" && github::enabled(app);
        let passkeys = path == "options" && passkeys::enabled(app);
        let sources = if path == "options" {
            oauth::options(app)
        } else {
            Vec::new()
        };
        return Ok(Json(
            app.db
                .call(move |db| {
                    if path == "options" {
                        let mut options = ops::public(db)?;
                        if passkeys {
                            options["passkeys"] = V::Bool(true);
                        }
                        if github {
                            options["github"] = V::Bool(true);
                        }
                        if !sources.is_empty() {
                            options["oauth"] = V::Array(sources);
                        }
                        return Ok(options);
                    }
                    let s = require(db, &hash, None)?;
                    ops::read(db, &s, &path)
                })
                .await?,
        )
        .into_response());
    }
    if !d.is_object() || d.to_string().len() > 32 * 1024 {
        return Err(Error::invalid("身份请求格式错误或过长"));
    }
    let dev = device(h);
    let demo = app.cfg.demo;
    if ops::anon_route(&path) {
        app.auth.attempt(remote)?;
        let signed = || Error::new(409, "already_signed_in", "请先退出当前账号");
        if matches!(path.as_str(), "apply" | "withdraw" | "status") {
            let data = app
                .db
                .write(move |db| {
                    if session(db, &hash)?.is_some() {
                        return Err(signed());
                    }
                    ops::guest(db, remote, &path, &d)
                })
                .await?;
            return Ok(Json(data).into_response());
        }
        let pre = d.clone();
        let guest = hash.clone();
        let route = path.clone();
        app.db
            .call(move |db| {
                if session(db, &guest)?.is_some() {
                    return Err(signed());
                }
                ops::start(db, remote, &route, &pre)
            })
            .await?;
        let password = app
            .auth
            .derive(d["password"].as_str().unwrap_or_default(), None)
            .await?;
        let issued = app
            .db
            .write(move |db| {
                if session(db, &hash)?.is_some() {
                    return Err(signed());
                }
                if let Some(uid) = ops::finish(db, remote, &path, &d, &password)? {
                    return issue(db, &uid, &dev, demo).map(Some);
                }
                Ok(None)
            })
            .await?;
        return match issued {
            Some(new) => with_cookie(app, new),
            None => Ok(Json(json!({"ok":true})).into_response()),
        };
    }
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    let proof = if ops::requires_password(&path) {
        if demo {
            return Err(Error::new(
                403,
                "demo_restricted",
                "演示环境不签发找回码或导入成员",
            ));
        }
        app.auth.attempt(remote)?;
        Some(reauth(app, &hash, &csrf, &d, true).await?)
    } else {
        None
    };
    let result = app
        .db
        .write(move |db| {
            let s = require(db, &hash, Some(&csrf))?;
            s.admin()?;
            if let Some(old) = proof {
                check_proof(db, &s, &old, &d)?;
            }
            ops::write(db, &s, &path, &d)
        })
        .await?;
    Ok(Json(result).into_response())
}
