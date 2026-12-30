//! Registration, reusable project policy and account recovery. Stored in config
//! so pre-release v16 stores can roll back without a schema migration.
use crate::{
    access,
    auth::{self, Session},
    catalog::revision,
    crypto::{id, same, sha, token},
    db::{Store, date, now},
    error::{Error, Result, choice, flag, number, strings, text},
    mfa, money,
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::net::IpAddr;
#[path = "identity_members.rs"]
pub(crate) mod members;
#[path = "identity_policy.rs"]
mod policy;
#[path = "identity_recovery.rs"]
mod recovery;
#[path = "identity_signup.rs"]
mod signup;

pub fn public(db: &Store) -> Result<V> {
    signup::public(db)
}

pub fn read(db: &Store, s: &Session, path: &str) -> Result<V> {
    s.admin()?;
    match path {
        "overview" => {
            let queue = signup::queue(db)?;
            Ok(json!({
                "policies":policy::all(db)?,
                "gate":signup::settings(db)?,
                "queueRevision":signup::snapshot(&queue),
                "queue":queue,
                "lastRollout":policy::recent(db)?,
                "accounts":recovery::accounts(db)?,
                "time":now(),
            }))
        }
        _ => Err(Error::missing()),
    }
}

pub fn write(db: &Store, s: &Session, path: &str, d: &V) -> Result<V> {
    s.admin()?;
    match path {
        "policies/save" | "policies/archive" => policy::save(db, s, path, d),
        "policies/preview" | "policies/apply" => {
            policy::rollout(db, s, d, path.ends_with("preview"))
        }
        "policies/revert" => policy::revert(db, s, d),
        "members/preview" | "members/import" => {
            members::process(db, s, d, path == "members/import")
        }
        "settings" => signup::save(db, s, d),
        "decide" => signup::decide(db, s, d),
        "reset/issue" | "reset/revoke" | "sessions/revoke" => recovery::manage(db, s, path, d),
        _ => Err(Error::missing()),
    }
}

/// An authorized registrar can decide existing applications only. Never
/// forward user-supplied credit, policy or receipt fields to the enrollment.
pub(crate) fn review_application(
    db: &Store,
    s: &Session,
    id: &str,
    action: &str,
    version: i64,
) -> Result<V> {
    choice(action, &["approve", "reject"])?;
    signup::decide(db, s, &json!({"id":id,"action":action,"version":version}))
}

pub fn requires_password(path: &str) -> bool {
    matches!(path, "reset/issue" | "members/import")
}
pub fn anon_route(path: &str) -> bool {
    matches!(
        path,
        "apply" | "withdraw" | "status" | "register" | "activate" | "recover"
    )
}

pub fn guest(db: &Store, addr: IpAddr, path: &str, d: &V) -> Result<V> {
    match path {
        "apply" => signup::apply(db, addr, d),
        "withdraw" | "status" => signup::lookup(db, d, path == "withdraw"),
        _ => Err(Error::missing()),
    }
}

pub fn start(db: &Store, addr: IpAddr, path: &str, d: &V) -> Result<()> {
    match path {
        "register" | "activate" => {
            signup::check(db, addr, path, d)?;
        }
        "recover" => {
            recovery::check(db, d)?;
        }
        _ => return Err(Error::missing()),
    }
    Ok(())
}

pub fn finish(
    db: &Store,
    addr: IpAddr,
    path: &str,
    d: &V,
    password: &str,
) -> Result<Option<String>> {
    match path {
        "register" | "activate" => Ok(Some(signup::enroll(db, addr, path, d, password)?)),
        "recover" => {
            recovery::recover(db, d, password)?;
            Ok(None)
        }
        _ => Err(Error::missing()),
    }
}

pub fn cancel_reset(db: &Store, uid: &str) -> Result<()> {
    recovery::cancel(db, uid)
}

fn is_missing(v: &V) -> Error {
    if v.is_null() {
        Error::missing()
    } else {
        Error::conflict()
    }
}
