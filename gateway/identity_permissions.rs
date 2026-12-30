//! Explicit grants for narrow operational tasks. Project roles and all legacy
//! administrator checks stay unchanged. No delegated handler receives an
//! administrator Session, a caller-chosen account, or an arbitrary API route.
use super::*;
use crate::{
    error::{number, strings},
    money,
};
use serde::{Deserialize, Serialize};

#[path = "identity_duties.rs"]
mod duties;
#[path = "identity_roles.rs"]
mod roles;

const ROLES: &str = "identity:roles";
const PREVIOUS: &str = "identity:roles:previous";
const WINDOW: i64 = 15 * 60 * 1000;
const DAY: i64 = 86_400_000;
const ROLE_LIMIT: usize = 48;
const PROJECT_LIMIT: usize = 64;
const PAGE: i64 = 30;

// Domain, read permission, optional independent write permission.
const MATRIX: [(&str, &str, &str); 8] = [
    ("finance", "finance.read", "finance.review"),
    ("applications", "applications.read", "applications.review"),
    ("alerts", "alerts.read", "alerts.claim"),
    ("channels", "channels.read", "channels.switch"),
    ("models", "models.read", "models.switch"),
    ("pricing", "pricing.read", "pricing.cancel"),
    ("projects", "projects.read", ""),
    ("audit", "audit.read", ""),
];

#[derive(Default, Serialize, Deserialize)]
struct Directory {
    version: i64,
    roles: Vec<Role>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
struct Role {
    id: String,
    name: String,
    permissions: Vec<String>,
    cap: Option<String>,
}

impl Role {
    fn allows(&self, key: &str) -> bool {
        !key.is_empty() && self.permissions.iter().any(|x| x == key)
    }
    fn valid(&self) -> bool {
        !self.permissions.is_empty()
            && self.permissions.iter().all(|key| {
                MATRIX.iter().any(|(_, read, write)| {
                    key == read || (!write.is_empty() && key == write && self.allows(read))
                })
            })
    }
    fn writes(&self) -> bool {
        MATRIX.iter().any(|(_, _, write)| self.allows(write))
    }
    fn scoped(&self) -> bool {
        self.allows("projects.read") || self.allows("finance.read")
    }
}
#[derive(Serialize, Deserialize)]
struct Grant {
    id: String,
    user: String,
    role: String,
    issued: i64,
    issuer: String,
    expires: Option<i64>,
    all: bool,
    projects: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unlock: Option<Unlock>,
}
#[derive(Serialize, Deserialize)]
struct Unlock {
    key: String,
    until: i64,
}

impl Grant {
    fn active(&self) -> bool {
        self.expires.is_none_or(|t| t > now())
    }
    fn until(&self, s: &Session) -> Option<i64> {
        self.unlock
            .as_ref()
            .filter(|t| t.until > now() && same(&t.key, &sha(&s.hash)))
            .map(|t| t.until)
    }
    fn public(&self) -> V {
        json!({"id":self.id,"user":self.user,"role":self.role,"issued":self.issued,
            "issuer":self.issuer,"expires":self.expires,"all":self.all,"projects":self.projects})
    }
    fn save(&self, db: &Store) -> Result<()> {
        db.set(&grant_key(&self.user), &json!(self))
    }
}
fn grant_key(uid: &str) -> String {
    format!("identity:grant:{uid}")
}
fn directory(db: &Store) -> Result<Directory> {
    let value = db.setting(ROLES)?;
    if value.is_null() {
        return Ok(Directory::default());
    }
    serde_json::from_value(value).map_err(|_| Error::internal())
}
struct Duty {
    grant: Grant,
    role: Role,
}
impl Duty {
    fn summary(&self) -> V {
        json!({"id":self.role.id,"name":self.role.name,"permissions":self.role.permissions,"expires":self.grant.expires})
    }
    fn require(&self, s: &Session, domain: &str, write: bool) -> Result<()> {
        let Some((_, view, change)) = MATRIX.iter().find(|(k, _, _)| *k == domain) else {
            return Err(Error::missing());
        };
        if !self.role.allows(view) || write && !self.role.allows(change) {
            return Err(Error::forbidden());
        }
        if self.grant.until(s).is_none() {
            return Err(Error::new(
                403,
                "duty_locked",
                "请重新验证身份后再进入授权工作台。",
            ));
        }
        Ok(())
    }
    fn status(&self, db: &Store, s: &Session) -> Result<V> {
        let mfa = db.exists("SELECT 1 FROM authenticators WHERE user=?", [&s.id])?;
        Ok(
            json!({"role":self.summary(),"until":self.grant.until(s),"time":now(),"twoFactor":mfa,
            "cap":self.role.cap,"all":self.grant.all,"scopeCount":self.grant.projects.len()}),
        )
    }
}
fn active(db: &Store, s: &Session) -> Result<Option<Duty>> {
    if !matches!(s.role.as_str(), "member" | "viewer") {
        return Ok(None);
    }
    let raw = db.setting(&grant_key(&s.id))?;
    if raw.is_null() {
        return Ok(None);
    }
    let Ok(grant) = serde_json::from_value::<Grant>(raw) else {
        return Ok(None);
    };
    if grant.user != s.id || !grant.active() {
        return Ok(None);
    }
    let Some(role) = directory(db)?
        .roles
        .into_iter()
        .find(|r| r.id == grant.role)
    else {
        return Ok(None);
    };
    if !role.valid() || role.writes() && grant.expires.is_none() {
        return Ok(None);
    }
    Ok(Some(Duty { grant, role }))
}
pub(super) fn summary(db: &Store, s: &Session) -> Result<Option<V>> {
    Ok(active(db, s)?.map(|d| d.summary()))
}
fn duty(db: &Store, s: &Session) -> Result<Duty> {
    active(db, s)?.ok_or_else(Error::forbidden)
}

pub(crate) fn invalidate(db: &Store, uid: &str, reason: &str) -> Result<()> {
    if db.execute("DELETE FROM config WHERE key=?", [grant_key(uid)])? != 0 {
        let mut dir = directory(db)?;
        dir.version += 1;
        db.set(ROLES, &json!(dir))?;
        db.execute("DELETE FROM config WHERE key=?", [PREVIOUS])?;
        db.audit(
            "system",
            "permissions.invalidate",
            uid,
            json!({"reason":reason}),
        )?;
    }
    Ok(())
}

fn read(db: &Store, app: &App, s: &Session, path: &str) -> Result<V> {
    if path == "overview" {
        s.admin()?;
        return roles::overview(db, s);
    }
    let current = duty(db, s)?;
    if path == "status" {
        return current.status(db, s);
    }
    let Some((domain, page)) = path.strip_prefix("data/").and_then(|x| x.split_once('/')) else {
        return Err(Error::missing());
    };
    current.require(s, domain, false)?;
    let page = page
        .parse::<i64>()
        .ok()
        .filter(|p| (1..=100_000).contains(p))
        .ok_or_else(|| Error::invalid("请使用有效页码"))?;
    duties::page(db, app, s, &current, domain, page)
}

fn change(db: &Store, app: &App, s: &Session, path: &str, d: &V) -> Result<V> {
    if matches!(
        path,
        "roles/save" | "roles/remove" | "roles/undo" | "assign" | "revoke"
    ) {
        s.admin()?;
        return roles::change(db, s, path, d);
    }
    let mut current = duty(db, s)?;
    match path {
        "unlock" | "lock" => {
            if path == "unlock" {
                let until = (now() + WINDOW)
                    .min(s.expires)
                    .min(current.grant.expires.unwrap_or(i64::MAX));
                current.grant.unlock = Some(Unlock {
                    key: sha(&s.hash),
                    until,
                });
            } else {
                if current.grant.until(s).is_none() {
                    return Err(Error::forbidden());
                }
                current.grant.unlock = None;
            }
            current.grant.save(db)?;
            db.audit(
                &s.name,
                &format!("permissions.{path}"),
                &s.id,
                json!({"role":current.role.id}),
            )?;
            current.status(db, s)
        }
        _ => {
            let domain = path.strip_prefix("act/").ok_or_else(Error::missing)?;
            current.require(s, domain, true)?;
            duties::change(db, app, s, &current, domain, d)
        }
    }
}

pub(super) async fn handle(
    app: &App,
    remote: IpAddr,
    h: &HeaderMap,
    path: &str,
    d: V,
    get: bool,
) -> Result<Response> {
    let hash = cookie(h);
    let a = app.clone();
    let path = path.to_owned();
    if get {
        let data = app
            .db
            .call(move |db| {
                let s = require(db, &hash, None)?;
                read(db, &a, &s, &path)
            })
            .await?;
        return Ok(Json(data).into_response());
    }
    if app.cfg.demo {
        return Err(Error::new(
            403,
            "demo_restricted",
            "演示环境不更改后台授权。",
        ));
    }
    if !d.is_object() || d.to_string().len() > 16384 {
        return Err(Error::invalid("授权操作参数格式错误或过长。"));
    }
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    let admin = matches!(
        path.as_str(),
        "roles/save" | "roles/remove" | "roles/undo" | "assign" | "revoke"
    );
    let verify = admin || matches!(path.as_str(), "unlock" | "act/finance");
    if !admin && !matches!(path.as_str(), "lock" | "unlock") && !path.starts_with("act/") {
        return Err(Error::missing());
    }
    if !admin && verify {
        // Do not run a password check on behalf of a caller without this grant.
        let (h, c, finance) = (hash.clone(), csrf.clone(), path == "act/finance");
        app.db
            .call(move |db| {
                let s = require(db, &h, Some(&c))?;
                let current = duty(db, &s)?;
                if finance {
                    current.require(&s, "finance", true)?
                }
                Ok(())
            })
            .await?;
    }
    let proof = if verify {
        app.auth.attempt(remote)?;
        Some(reauth(app, &hash, &csrf, &d, admin).await?)
    } else {
        None
    };
    let out = app
        .db
        .write(move |db| {
            let s = require(db, &hash, Some(&csrf))?;
            if let Some(old) = proof {
                check_proof(db, &s, &old, &d)?
            }
            // Authorization is always repeated inside the transaction that writes.
            change(db, &a, &s, &path, &d)
        })
        .await?;
    Ok(Json(out).into_response())
}

// Constructed only after checking a currently unlocked grant, matching
// project scope and amount, independent applicant, and the platform policy.
pub(crate) struct PaymentReview<'a> {
    actor: &'a Session,
    order: V,
}
impl<'a> PaymentReview<'a> {
    pub(crate) fn into_order(self) -> (&'a Session, V) {
        (self.actor, self.order)
    }
}
