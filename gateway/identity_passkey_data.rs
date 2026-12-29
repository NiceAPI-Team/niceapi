//! A registration is owned by a local account, not by its display name.
//! Only public credential material is stored. The management response
//! excludes all authenticator identifiers and cryptographic parameters.
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub(super) struct Record {
    pub id: String,
    pub owner: String,
    pub origin: String,
    pub handle: Uuid,
    pub name: String,
    pub created: i64,
    #[serde(rename = "lastUsed")]
    pub last_used: Option<i64>,
    pub version: i64,
    pub credential: Passkey,
}

pub(super) struct Proof {
    storage: String,
    stamp: String,
    account: String,
    pub factor: bool,
}

pub(super) fn location(credential: &[u8]) -> String {
    format!("identity:passkey:{}", sha(&B64.encode(credential)))
}
fn decode(value: V) -> Result<Record> {
    serde_json::from_value(value).map_err(|_| Error::internal())
}
fn save(db: &Store, storage: &str, v: &Record) -> Result<()> {
    db.set(
        storage,
        &serde_json::to_value(v).map_err(|_| Error::internal())?,
    )
}
fn summary_data(v: &Record, site: Option<&Site>) -> V {
    json!({"id":v.id,"name":v.name,"created":v.created,"lastUsed":v.last_used,
           "version":v.version,"active":site.is_some_and(|site|v.origin==site.origin)})
}
pub(super) fn owned(db: &Store, uid: &str) -> Result<Vec<Record>> {
    let rows = db.all(
        "SELECT value AS 'record:json' FROM config
       WHERE key GLOB 'identity:passkey:*' AND value->>'owner'=? ORDER BY value->>'created' DESC",
        [uid],
    )?;
    rows.into_iter()
        .map(|mut row| decode(row["record"].take()))
        .collect()
}
pub(super) fn summary(db: &Store, s: &Session, site: Option<&Site>) -> Result<V> {
    let credentials = owned(db, &s.id)?
        .iter()
        .map(|v| summary_data(v, site))
        .collect::<Vec<_>>();
    Ok(json!({"enabled":site.is_some(),"limit":MAX_KEYS,"credentials":credentials}))
}

pub(super) fn anonymous(db: &Store, hash: &str) -> Result<()> {
    if session(db, hash)?.is_some() {
        return Err(Error::new(
            409,
            "already_signed_in",
            "当前已登录，请先退出。",
        ));
    }
    Ok(())
}

// Recheck local security settings after the OS prompt and again after MFA.
// This fingerprint never leaves the process.
pub(super) fn account(db: &Store, uid: &str) -> Result<(String, bool)> {
    let row = db
        .find(
            "SELECT u.role,u.project,u.password,a.created AS factor
         FROM users u LEFT JOIN authenticators a ON a.user=u.id WHERE u.id=? AND u.enabled=1",
            [uid],
        )?
        .ok_or_else(invalid)?;
    Ok((sha(&row.to_string()), !row["factor"].is_null()))
}
pub(super) fn get(db: &Store, storage: &str) -> Result<(Record, String)> {
    let raw = db.setting(storage)?;
    if raw.is_null() {
        return Err(invalid());
    }
    let stamp = sha(&raw.to_string());
    let record = decode(raw)?;
    if location(record.credential.cred_id().as_slice()) != storage {
        return Err(invalid());
    }
    Ok((record, stamp))
}

fn changed(db: &Store, s: &Session, event: &str) -> Result<usize> {
    crate::identity::cancel_reset(db, &s.id)?;
    let revoked = db.execute(
        "DELETE FROM sessions WHERE user=? AND hash<>?",
        params![s.id, s.hash],
    )?;
    db.audit(&s.name, event, &s.id, json!({"revoked":revoked}))?;
    Ok(revoked)
}
pub(crate) fn invalidate(db: &Store, uid: &str, reason: &str) -> Result<()> {
    let count = db.execute(
        "DELETE FROM config WHERE key GLOB 'identity:passkey:*' AND value->>'owner'=?",
        [uid],
    )?;
    if count != 0 {
        db.audit(
            "system",
            "identity.passkey.invalidated",
            uid,
            json!({"count":count,"reason":reason}),
        )?;
    }
    Ok(())
}

pub(super) fn edit(db: &Store, s: &Session, revoke: bool, d: &V) -> Result<V> {
    let id = text(d, "id", 64)?;
    let mut record = owned(db, &s.id)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or_else(Error::missing)?;
    if d["version"].as_i64() != Some(record.version) {
        return Err(Error::conflict());
    }
    let storage = location(record.credential.cred_id().as_slice());
    let (stored, _) = get(db, &storage)?;
    if stored.id != id || stored.owner != s.id {
        return Err(Error::conflict());
    }
    if revoke {
        db.execute("DELETE FROM config WHERE key=?", [storage])?;
        let count = changed(db, s, "identity.passkey.revoke")?;
        return Ok(json!({"ok":true,"revoked":count}));
    }
    record.name = text(d, "name", 40)?.to_owned();
    record.version += 1;
    save(db, &storage, &record)?;
    db.audit(&s.name, "identity.passkey.rename", &s.id, json!({}))?;
    Ok(json!({"ok":true,"version":record.version}))
}

pub(super) fn insert(
    db: &Store,
    site: &Site,
    s: &Session,
    handle: Uuid,
    name: String,
    credential: Passkey,
) -> Result<V> {
    let existing = owned(db, &s.id)?;
    let storage = location(credential.cred_id().as_slice());
    if existing.len() >= MAX_KEYS
        || existing
            .iter()
            .any(|r| r.origin == site.origin && r.handle != handle)
        || !db.setting(&storage)?.is_null()
    {
        return Err(Error::conflict());
    }
    let record = Record {
        id: id("pk"),
        owner: s.id.clone(),
        origin: site.origin.clone(),
        handle,
        name,
        created: now(),
        last_used: None,
        version: 1,
        credential,
    };
    save(db, &storage, &record)?;
    let count = changed(db, s, "identity.passkey.add")?;
    Ok(json!({"ok":true,"credential":summary_data(&record,Some(site)),"revoked":count}))
}

pub(super) fn verified(
    db: &Store,
    storage: String,
    stamp: &str,
    account_stamp: &str,
    credential: Passkey,
    expires: i64,
) -> Result<Proof> {
    if expires <= now() {
        return Err(expired());
    }
    let (mut record, current) = get(db, &storage)?;
    let (account, factor) = account(db, &record.owner)?;
    if !same(&current, stamp) || !same(account_stamp, &account) {
        return Err(expired());
    }
    record.credential = credential;
    record.version += 1;
    save(db, &storage, &record)?;
    let stamp = sha(&db.setting(&storage)?.to_string());
    Ok(Proof {
        storage,
        stamp,
        account,
        factor,
    })
}

pub(super) fn login(
    db: &Store,
    proof: &Proof,
    hash: &str,
    d: &V,
    device: &str,
    expires: i64,
) -> Result<(V, String)> {
    if expires <= now() {
        return Err(expired());
    }
    anonymous(db, hash)?;
    let (mut record, stamp) = get(db, &proof.storage)?;
    if !same(&stamp, &proof.stamp) || !same(&account(db, &record.owner)?.0, &proof.account) {
        return Err(expired());
    }
    if mfa::verify(db, &record.owner, d)? {
        db.execute("DELETE FROM sessions WHERE user=?", [&record.owner])?;
    }
    record.last_used = Some(now());
    save(db, &proof.storage, &record)?;
    issue(db, &record.owner, &format!("{device} · 通行密钥"), false)
}
