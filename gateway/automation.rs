//! Account-bound, scoped, read-only management credentials. Never route bearer
//! requests through the console session API or the inference credential table.
use super::*;
use crate::{
    catalog::revision,
    error::{number, strings},
    server::Query,
};
#[path = "automation_reports.rs"]
mod reports;
const LIMIT: i64 = 20;
const RPM: i64 = 60;
const HOUR: i64 = 3_600_000;
const ACTIONS: &[&str] = &["usage", "ledger", "keys", "health", "audit"];

fn denied_token() -> Error {
    Error::new(
        401,
        "invalid_management_token",
        "管理凭证无效、已过期或已吊销。",
    )
}
fn key(id: &str) -> String {
    format!("automation:token:{id}")
}
fn allowed(role: &str) -> &'static [&'static str] {
    match role {
        "admin" => ACTIONS,
        "member" => &["usage", "ledger", "keys"],
        "viewer" => &["usage"],
        _ => &[],
    }
}
fn project(db: &Store, id: &str) -> Result<bool> {
    db.exists("SELECT 1 FROM projects p LEFT JOIN project_rules r ON r.project=p.id WHERE p.id=? AND p.enabled=1 AND (r.expires IS NULL OR r.expires>?)",params![id,now()])
}
fn active(row: &V) -> bool {
    row["revoked"].is_null() && row["expires"].as_i64().unwrap_or(0) > now()
}
fn retire(row: &mut V, reason: &str) {
    row["revoked"] = json!(now());
    row["reason"] = json!(reason);
    if let Some(obj) = row.as_object_mut() {
        obj.remove("digest");
    }
}
fn owned(db: &Store, uid: &str) -> Result<Vec<V>> {
    let rows=db.all("SELECT value AS 'row:json' FROM config WHERE key GLOB 'automation:token:*' AND value->>'user'=? ORDER BY value->>'created' DESC,key DESC",[uid])?;
    Ok(rows.into_iter().map(|mut v| v["row"].take()).collect())
}
pub(crate) fn invalidate(db: &Store, uid: &str, reason: &str) -> Result<()> {
    let mut count = 0;
    for mut entry in owned(db, uid)? {
        if active(&entry) {
            retire(&mut entry, reason);
            db.set(&key(text(&entry, "id", 32)?), &entry)?;
            count += 1;
        }
    }
    if count > 0 {
        db.audit(
            "system",
            "automation.invalidated",
            uid,
            json!({"reason":reason,"count":count}),
        )?
    }
    Ok(())
}
fn visible(row: &V) -> V {
    json!({"id":row["id"],"name":row["name"],"project":row["project"],"scopes":row["scopes"],
 "version":row["version"],"created":row["created"],"expires":row["expires"],"rotated":row["rotated"],
 "revoked":row["revoked"],"reason":row["reason"],"lastUsed":row["lastUsed"],"calls":row["calls"],"events":row["events"]})
}
fn overview(db: &Store, s: &Session, demo: bool) -> Result<V> {
    let tokens = owned(db, &s.id)?.iter().map(visible).collect::<Vec<_>>();
    Ok(
        json!({"tokens":tokens,"scopes":allowed(&s.role),"limit":LIMIT,"rpm":RPM,"clock":now(),"demo":demo,
    "twoFactor":db.exists("SELECT 1 FROM authenticators WHERE user=?",[&s.id])?}),
    )
}
fn issue(db: &Store, s: &Session, d: &V) -> Result<V> {
    let pid = text(d, "project", 96)?;
    s.scope(pid)?;
    if !project(db, pid)? {
        return Err(Error::invalid("请选择未停用且在有效期内的项目。"));
    }
    let name = crate::status::clean(text(d, "name", 48)?, 48)?;
    let scopes = if d.get("scopes").is_none() {
        vec!["usage".to_string()]
    } else {
        strings(&d["scopes"], ACTIONS.len())?
    };
    if scopes.is_empty() {
        return Err(Error::invalid("请至少勾选一项只读权限。"));
    }
    if !scopes
        .iter()
        .all(|scope| allowed(&s.role).contains(&scope.as_str()))
    {
        return Err(Error::forbidden());
    }
    let hours = number(d, "hours", 24 * 7, 1, 24 * 90)?;
    let rows = owned(db, &s.id)?;
    if rows.iter().filter(|row| active(row)).count() >= LIMIT as usize {
        return Err(Error::invalid(
            "最多启用 20 份管理凭证，请先吊销不再使用的凭证。",
        ));
    }
    // Limit retained history per owner without ever discarding an active token.
    for row in rows.iter().filter(|row| !active(row)).skip(LIMIT as usize) {
        db.execute(
            "DELETE FROM config WHERE key=?",
            [key(text(row, "id", 32)?)],
        )?;
    }
    let id = id("nmg");
    let secret = format!("{id}.{}", token());
    let created = now();
    let row = json!({"id":id,"user":s.id,"role":s.role,"name":name,"project":pid,"scopes":scopes,
   "created":created,"expires":created+hours*HOUR,"version":1,"calls":0,"events":[],"digest":sha(&secret)});
    db.execute(
        "INSERT INTO config(key,value) VALUES(?,?)",
        params![key(&id), row.to_string()],
    )?;
    db.audit(
        &s.name,
        "automation.issue",
        &s.id,
        json!({"id":id,"project":pid,"scopes":scopes,"hours":hours}),
    )?;
    Ok(json!({"token":secret,"item":visible(&row)}))
}

fn change(db: &Store, s: &Session, action: &str, d: &V) -> Result<V> {
    let id = text(d, "id", 32)?;
    let mut row = db.setting(&key(id))?;
    if row["user"] != s.id {
        return Err(Error::missing());
    }
    revision(&row, d)?;
    if !active(&row) {
        return Err(Error::conflict());
    }
    let mut secret = None;
    match action {
        "revoke" => retire(&mut row, "owner"),
        "rotate" => {
            let pid = text(&row, "project", 96)?;
            s.scope(pid)?;
            if row["role"] != s.role || !project(db, pid)? {
                return Err(Error::forbidden());
            }
            let new = format!("{id}.{}", token());
            row["digest"] = json!(sha(&new));
            row["rotated"] = json!(now());
            secret = Some(new);
        }
        _ => return Err(Error::missing()),
    }
    row["version"] = json!(row["version"].as_i64().unwrap_or(0) + 1);
    db.set(&key(id), &row)?;
    db.audit(
        &s.name,
        &format!("automation.{action}"),
        &s.id,
        json!({"id":id}),
    )?;
    Ok(json!({"token":secret,"item":visible(&row)}))
}

pub(super) async fn manage(
    app: &App,
    remote: IpAddr,
    h: &HeaderMap,
    path: &str,
    d: V,
    read: bool,
) -> Result<Response> {
    let hash = cookie(h);
    let demo = app.cfg.demo;
    if read && path == "list" {
        let data = app
            .db
            .call(move |db| overview(db, &require(db, &hash, None)?, demo))
            .await?;
        return Ok(Json(data).into_response());
    }
    if read || !matches!(path, "issue" | "rotate" | "revoke") {
        return Err(Error::missing());
    }
    if demo {
        return Err(Error::new(
            403,
            "demo_restricted",
            "演示环境不签发管理凭证。",
        ));
    }
    if !d.is_object() || d.to_string().len() > 8192 {
        return Err(Error::invalid("管理凭证请求格式错误或过长。"));
    }
    app.auth.attempt(remote)?;
    let csrf = header(h, "x-csrf-token").unwrap_or_default().to_owned();
    let proof = reauth(app, &hash, &csrf, &d, false).await?;
    let path = path.to_string();
    let data = app
        .db
        .write(move |db| {
            let s = require(db, &hash, Some(&csrf))?;
            check_proof(db, &s, &proof, &d)?;
            if path == "issue" {
                issue(db, &s, &d)
            } else {
                change(db, &s, &path, &d)
            }
        })
        .await?;
    Ok(Json(data).into_response())
}

fn authorization(h: &HeaderMap) -> Result<(String, String)> {
    if h.get_all("authorization").iter().count() != 1 {
        return Err(denied_token());
    }
    let (kind, secret) = header(h, "authorization")
        .and_then(|v| v.split_once(' '))
        .ok_or_else(denied_token)?;
    let (id, raw) = secret.split_once('.').ok_or_else(denied_token)?;
    if !kind.eq_ignore_ascii_case("Bearer")
        || !id.starts_with("nmg_")
        || id.len() != 20
        || raw.len() != 43
        || !id
            .bytes()
            .chain(raw.bytes())
            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
    {
        return Err(denied_token());
    }
    Ok((id.to_owned(), sha(secret)))
}
fn authenticate(db: &Store, id: &str, digest: &str) -> Result<V> {
    let row = db.setting(&key(id))?;
    if !active(&row) || !same(row["digest"].as_str().unwrap_or(""), digest) {
        return Err(denied_token());
    }
    let pid = text(&row, "project", 96)?;
    let uid = text(&row, "user", 96)?;
    let role = text(&row, "role", 16)?;
    if !db.exists(
        "SELECT 1 FROM users WHERE id=? AND role=? AND enabled=1 AND (role='admin' OR project=?)",
        params![uid, role, pid],
    )? || !project(db, pid)?
    {
        return Err(denied_token());
    }
    Ok(row)
}

fn rate(row: &V, t: i64) -> Result<i64> {
    let prior = if row["bucket"] == t / 60_000 {
        row["minute"].as_i64().unwrap_or_default()
    } else {
        0
    };
    if prior >= RPM {
        return Err(Error::new(
            429,
            "automation_limit",
            "此凭证本分钟的请求已达上限。",
        ));
    }
    Ok(prior + 1)
}

fn record(db: &Store, row: &mut V, action: &str, status: u16, t: i64, minute: i64) -> Result<()> {
    let bucket = t / 60_000;
    row["bucket"] = json!(bucket);
    row["minute"] = json!(minute);
    row["lastUsed"] = json!(t);
    row["calls"] = json!(row["calls"].as_i64().unwrap_or(0) + 1);
    let events = row["events"].as_array_mut().ok_or_else(Error::internal)?;
    events.insert(0, json!({"at":t,"action":action,"status":status}));
    events.truncate(12);
    db.set(&key(text(row, "id", 32)?), row)
}

pub async fn read_api(
    app: &App,
    h: &HeaderMap,
    path: &str,
    q: Query,
    read: bool,
) -> Result<Response> {
    if !read {
        return Err(Error::new(405, "read_only", "管理凭证仅支持 GET 查询。"));
    }
    if app.cfg.demo {
        return Err(Error::missing());
    }
    let (id, digest) = authorization(h)?;
    if path != "whoami" && !ACTIONS.contains(&path) {
        return Err(Error::missing());
    }
    let path = path.to_string();
    let routes = app.routes.clone();
    // Keep authorization, statistics and the immutable projection on one SQLite
    // transaction. A revoked credential cannot race a separate follow-up lookup.
    let output = app.db.write(move |db| {
        let mut row = authenticate(db, &id, &digest)?;
        let t=now();
        let minute=rate(&row,t)?;
        let may_read=allowed(text(&row,"role",16)?).contains(&path.as_str())
            && row["scopes"].as_array().is_some_and(|a|a.iter().any(|s|s==path.as_str()));
        let response=match path.as_str(){
            "whoami" if q.is_empty()=>Ok(json!({"id":id,"project":row["project"],"scopes":row["scopes"],"expires":row["expires"],"rpm":RPM})),
            "whoami"=>Err(Error::invalid("身份查询无需参数。")),
            _ if !may_read=>Err(Error::forbidden()),
            _=>reports::read(db,&routes,text(&row,"project",96)?,&path,&q),
        };
        let status=response.as_ref().map_or_else(|e|e.status.as_u16(),|_|200);
        record(db,&mut row,&path,status,t,minute)?;
        Ok(response)
    }).await??;
    Ok(Json(output).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automation_credentials_expire_and_recheck_the_current_role() {
        let db = Store::demo("UTC").unwrap();
        db.execute(
            "INSERT INTO users VALUES('u1','reporter','unused','member','default',1,0)",
            [],
        )
        .unwrap();
        let (_, raw) = super::super::issue(&db, "u1", "test", false).unwrap();
        let session = require(&db, &sha(&raw), None).unwrap();
        let issued = issue(
            &db,
            &session,
            &json!({"name":"Daily","project":"default","hours":1}),
        )
        .unwrap();
        let id = issued["item"]["id"].as_str().unwrap();
        let digest = sha(issued["token"].as_str().unwrap());
        let mut row = authenticate(&db, id, &digest).unwrap();
        assert_eq!(
            row["expires"].as_i64().unwrap() - row["created"].as_i64().unwrap(),
            HOUR
        );
        assert!(authenticate(&db, id, &sha("incorrect")).is_err());
        db.execute("UPDATE users SET role='viewer' WHERE id='u1'", [])
            .unwrap();
        assert!(authenticate(&db, id, &digest).is_err());
        db.execute("UPDATE users SET role='member' WHERE id='u1'", [])
            .unwrap();
        row["expires"] = json!(now());
        db.set(&key(id), &row).unwrap();
        assert!(authenticate(&db, id, &digest).is_err());
    }
    #[test]
    fn automation_keeps_bounded_history_and_a_per_credential_rate_limit() {
        let db = Store::demo("UTC").unwrap();
        let mut row = json!({"id":"local","events":[]});
        let t = 111_000;
        for i in 1..=RPM {
            let count = rate(&row, t).unwrap();
            assert_eq!(count, i);
            record(&db, &mut row, "usage", 200, t, count).unwrap();
        }
        assert_eq!(row["events"].as_array().unwrap().len(), 12);
        assert_eq!(row["calls"], RPM);
        assert_eq!(rate(&row, t).unwrap_err().code, "automation_limit");
        assert_eq!(rate(&row, t + 60_000).unwrap(), 1);
    }
}
