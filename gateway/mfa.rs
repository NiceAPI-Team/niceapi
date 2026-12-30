use crate::{
    auth::Session,
    crypto::{random, same, sha},
    db::{Store, now},
    error::{Error, Result, text},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as URL64};
use hmac::{Hmac, Mac};
use rusqlite::params;
use serde_json::{Value as V, json};
use sha1::Sha1;

fn base32(bytes: &[u8]) -> String {
    let alphabet = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut out = String::new();
    let (mut carry, mut bits) = (0_u32, 0);
    for &b in bytes {
        carry = (carry << 8) | u32::from(b);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(alphabet[((carry >> bits) & 31) as usize] as char)
        }
    }
    if bits > 0 {
        out.push(alphabet[((carry << (5 - bits)) & 31) as usize] as char)
    }
    out
}
fn otp(key: &[u8], counter: i64) -> Result<String> {
    let mut mac = Hmac::<Sha1>::new_from_slice(key).map_err(|_| Error::internal())?;
    mac.update(&counter.to_be_bytes());
    let hash = mac.finalize().into_bytes();
    let offset = usize::from(hash[19] & 15);
    let n = u32::from_be_bytes(hash[offset..offset + 4].try_into().unwrap()) & 0x7fff_ffff;
    Ok(format!("{:06}", n % 1_000_000))
}
fn validate(secret: &str, code: &str, previous: i64) -> Result<i64> {
    let key = URL64.decode(secret).map_err(|_| Error::internal())?;
    let tick = now() / 30000;
    let mut matched = -1;
    for slot in [tick - 1, tick, tick + 1] {
        if same(&otp(&key, slot)?, code) {
            matched = slot
        }
    }
    if matched <= previous {
        return Err(Error::new(401, "invalid_factor", "动态码无效或已使用"));
    }
    Ok(matched)
}
pub fn verify(db: &Store, uid: &str, data: &V) -> Result<bool> {
    let Some(auth) = db.find(
        "SELECT secret,counter FROM authenticators WHERE user=?",
        [uid],
    )?
    else {
        return Ok(false);
    };
    let raw = text(data, "code", 64)
        .map_err(|_| Error::new(401, "factor_required", "请输入动态码或一次性恢复码"))?;
    let code = raw.replace([' ', '-'], "").to_ascii_uppercase();
    if code.len() == 24 && code.bytes().all(|c| c.is_ascii_hexdigit()) {
        let n = db.execute(
            "DELETE FROM recovery_codes WHERE user=? AND digest=?",
            params![uid, sha(&format!("{uid}:{code}"))],
        )?;
        if n != 1 {
            return Err(Error::new(401, "invalid_factor", "恢复码无效或已使用"));
        }
        db.audit(uid, "security.recovery", uid, json!({}))?;
        return Ok(true);
    }
    let secret = db.vault.open(
        auth["secret"].as_str().ok_or_else(Error::internal)?,
        &format!("auth:{uid}"),
    )?;
    let counter = validate(&secret, &code, auth["counter"].as_i64().unwrap_or(-1))?;
    db.execute(
        "UPDATE authenticators SET counter=? WHERE user=?",
        params![counter, uid],
    )?;
    Ok(false)
}
pub fn info(db: &Store, s: &Session) -> Result<V> {
    let mut devices=db.all("SELECT s.hash,d.device,d.started,s.expires FROM sessions s LEFT JOIN session_devices d ON d.session=s.hash WHERE s.user=? AND s.expires>? ORDER BY s.expires DESC",params![s.id,now()])?;
    for d in &mut devices {
        let hash = d.as_object_mut().unwrap().remove("hash").unwrap();
        let hash = hash.as_str().unwrap_or_default();
        d["id"] = json!(device_id(hash));
        d["current"] = json!(hash == s.hash);
    }
    let recent=db.all("SELECT at,action,detail->>'device' AS device FROM audit WHERE subject=? AND action IN ('session.login','user.password','session.revoke','session.revokeOthers','security.recovery','identity.recovered','identity.github.bind','identity.github.unbind','identity.oauth.bind','identity.oauth.unbind','identity.passkey.add','identity.passkey.rename','identity.passkey.revoke','identity.passkey.invalidated','automation.issue','automation.rotate','automation.revoke','automation.invalidated','identity.reset.issue','identity.sessions.revoke','security.confirm','security.disable','security.codes') ORDER BY at DESC LIMIT 10",[&s.id])?;
    Ok(
        json!({"recent":recent,"devices":devices,"twoFactor":db.exists("SELECT 1 FROM authenticators WHERE user=?",[&s.id])?,"remaining":db.scalar("SELECT count(*) FROM recovery_codes WHERE user=?",[&s.id])?}),
    )
}
fn device_id(hash: &str) -> String {
    sha(&format!("device:{hash}"))[..30].to_owned()
}
pub fn change(db: &Store, s: &Session, action: &str, data: &V) -> Result<V> {
    let uid = &s.id;
    if action == "logout-others" {
        let n = db.execute(
            "DELETE FROM sessions WHERE user=? AND hash!=?",
            params![uid, s.hash],
        )?;
        db.audit(&s.name, "session.revokeOthers", uid, json!({"count":n}))?;
        return Ok(json!({"revoked":n}));
    }
    if action == "logout" {
        let id = text(data, "id", 40)?;
        let rows = db.all(
            "SELECT hash FROM sessions WHERE user=? AND hash!=?",
            params![uid, s.hash],
        )?;
        let hash = rows
            .iter()
            .filter_map(|v| v["hash"].as_str())
            .find(|value| device_id(value) == id)
            .ok_or_else(Error::missing)?;
        db.execute("DELETE FROM sessions WHERE hash=?", [hash])?;
        db.audit(&s.name, "session.revoke", uid, json!({}))?;
        return Ok(json!({"ok":true}));
    }
    let bound = db.exists("SELECT 1 FROM authenticators WHERE user=?", [uid])?;
    let label = format!("enroll:{}", s.hash);
    match action {
        "enroll" if !bound => {
            let bytes = random::<20>();
            let secret = base32(&bytes);
            let expires = now() + 600000;
            db.execute(
                "INSERT OR REPLACE INTO enrollments VALUES(?,?,?)",
                params![
                    s.hash,
                    db.vault.seal(&URL64.encode(bytes), &label)?,
                    expires
                ],
            )?;
            let name: String = url::form_urlencoded::byte_serialize(s.name.as_bytes()).collect();
            return Ok(
                json!({"secret":secret,"expires":expires,"uri":format!("otpauth://totp/NiceAPI:{name}?secret={secret}&issuer=NiceAPI&digits=6&period=30")}),
            );
        }
        "confirm" if !bound => {
            let row = db
                .find(
                    "SELECT secret FROM enrollments WHERE session=? AND expires>?",
                    params![s.hash, now()],
                )?
                .ok_or_else(|| Error::new(409, "enrollment_expired", "验证已过期，请重新开始"))?;
            let secret = db
                .vault
                .open(row["secret"].as_str().ok_or_else(Error::internal)?, &label)?;
            let counter = validate(&secret, text(data, "code", 6)?, -1)?;
            db.execute(
                "INSERT INTO authenticators VALUES (?,?,?,?)",
                params![
                    uid,
                    db.vault.seal(&secret, &format!("auth:{uid}"))?,
                    counter,
                    now()
                ],
            )?;
            db.execute("DELETE FROM enrollments WHERE session=?", [&s.hash])?;
        }
        "disable" | "codes" | "recover" if bound => {
            verify(db, uid, data)?;
            if action == "disable" {
                crate::auth::invalidate_delegation(db, uid, "mfa")?;
                db.execute("DELETE FROM authenticators WHERE user=?", [uid])?;
            }
        }
        _ => return Err(Error::conflict()),
    }
    db.execute(
        "DELETE FROM sessions WHERE user=? AND hash!=?",
        params![uid, s.hash],
    )?;
    crate::identity::cancel_reset(db, uid)?;
    if matches!(action, "confirm" | "disable") {
        crate::auth::invalidate_management(db, uid, "mfa")?;
    }
    db.execute("DELETE FROM recovery_codes WHERE user=?", [uid])?;
    let mut codes = Vec::new();
    if action != "disable" {
        for _ in 0..8 {
            let code = format!("{:024X}", u128::from_be_bytes(random()) >> 32);
            db.execute(
                "INSERT INTO recovery_codes VALUES (?,?)",
                params![uid, sha(&format!("{uid}:{code}"))],
            )?;
            codes.push(code)
        }
    }
    db.audit(&s.name, &format!("security.{action}"), uid, json!({}))?;
    Ok(json!({"codes":codes,"twoFactor":action!="disable"}))
}
#[test]
fn authenticator_profile() {
    assert_eq!(otp(b"12345678901234567890", 1).unwrap(), "287082");
    assert_eq!(base32(b"foo"), "MZXW6");
}
