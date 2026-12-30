//! Administrative recovery grants are deliberately short-lived and single-use.
//! Never store raw reset secrets. Recovery never weakens an existing MFA binding.
use super::*;
const VALID: i64 = 15 * 60 * 1000;
fn key(uid: &str) -> String {
    format!("identity:reset:{uid}")
}
pub(super) fn cancel(db: &Store, uid: &str) -> Result<()> {
    db.execute("DELETE FROM config WHERE key=?", [key(uid)])?;
    Ok(())
}
pub(super) fn accounts(db: &Store) -> Result<Vec<V>> {
    db.all("SELECT u.id,(a.user IS NOT NULL) AS 'twoFactor:bool',coalesce(view.n,0) AS devices,view.lastLogin,
        CASE WHEN (c.value->>'expires')>?1 THEN (c.value->>'expires') END AS resetUntil
        FROM users u LEFT JOIN authenticators a ON a.user=u.id
        LEFT JOIN config c ON c.key='identity:reset:'||u.id
        LEFT JOIN (SELECT s.user,count(*) n,max(d.started) lastLogin FROM sessions s LEFT JOIN session_devices d ON d.session=s.hash WHERE s.expires>?1 GROUP BY s.user) view ON view.user=u.id",[now()])
}
pub(super) fn manage(db: &Store, s: &Session, path: &str, d: &V) -> Result<V> {
    let uid = text(d, "id", 96)?;
    if uid == s.id {
        return Err(Error::invalid("请在自己的安全设置中管理登录。"));
    }
    let row = db.one(
        "SELECT name,role,enabled AS 'enabled:bool' FROM users WHERE id=?",
        [uid],
    )?;
    if row["role"] == "admin" {
        return Err(Error::forbidden());
    }
    let mut result = json!({"ok":true});
    if path == "reset/revoke" {
        cancel(db, uid)?;
    } else {
        if path == "reset/issue" {
            if row["enabled"] != true {
                return Err(Error::invalid("请先核对账号状态。"));
            }
            if text(d, "name", 48)? != row["name"] {
                return Err(Error::conflict());
            }
            auth::invalidate_management(db, uid, "recovery")?;
            auth::invalidate_delegation(db, uid, "recovery")?;
            let reset = format!("recover_{}", token());
            let expires = now() + VALID;
            db.set(&key(uid), &json!({"digest":sha(&reset),"expires":expires}))?;
            result["token"] = json!(reset);
            result["expires"] = json!(expires);
        }
        let count = db.execute("DELETE FROM sessions WHERE user=?", [uid])?;
        result["revoked"] = json!(count);
    }
    db.audit(
        &s.name,
        &format!("identity.{}", path.replace('/', ".")),
        uid,
        json!({"revoked":result["revoked"]}),
    )?;
    Ok(result)
}
pub(super) fn check(db: &Store, d: &V) -> Result<String> {
    let denied = || Error::new(403, "invalid_recovery", "用户名或找回码无效，或已过期。");
    let name = auth::nickname(d)?;
    let row = db
        .find(
            "SELECT id FROM users WHERE name=? AND role!='admin' AND enabled=1",
            [name],
        )?
        .ok_or_else(denied)?;
    let uid = text(&row, "id", 96)?;
    let grant = db.setting(&key(uid))?;
    if grant["expires"].as_i64().unwrap_or(0) <= now()
        || !same(
            &sha(text(d, "token", 96)?),
            grant["digest"].as_str().unwrap_or(""),
        )
    {
        return Err(denied());
    }
    Ok(uid.to_owned())
}
pub(super) fn recover(db: &Store, d: &V, password: &str) -> Result<()> {
    let uid = check(db, d)?;
    mfa::verify(db, &uid, d)?;
    cancel(db, &uid)?;
    auth::invalidate_management(db, &uid, "recovery")?;
    auth::invalidate_passkeys(db, &uid, "recovery")?;
    auth::invalidate_delegation(db, &uid, "recovery")?;
    db.execute(
        "UPDATE users SET password=? WHERE id=?",
        params![password, uid],
    )?;
    db.execute("DELETE FROM sessions WHERE user=?", [&uid])?;
    db.audit("recovery", "identity.recovered", &uid, json!({}))
}
