//! The local administrator owns a versioned directory. Snapshots contain
//! roles only: an undo can never recreate an expired/revoked assignment.
use super::*;

#[derive(Serialize, Deserialize)]
struct Undo {
    version: i64,
    role: String,
    name: String,
    before: Option<Role>,
    at: i64,
}
fn previous(db: &Store) -> Result<Option<Undo>> {
    let v = db.setting(PREVIOUS)?;
    if v.is_null() {
        return Ok(None);
    }
    serde_json::from_value(v)
        .map(Some)
        .map_err(|_| Error::internal())
}
fn grants(db: &Store, role: Option<&str>) -> Result<Vec<Grant>> {
    db.all(
        "SELECT value AS 'grant:json' FROM config WHERE key GLOB 'identity:grant:*'
        AND (?1 IS NULL OR value->>'role'=?1) ORDER BY value->>'issued' DESC",
        [role],
    )?
    .into_iter()
    .map(|mut r| serde_json::from_value(r["grant"].take()).map_err(|_| Error::internal()))
    .collect()
}
pub(super) fn overview(db: &Store, s: &Session) -> Result<V> {
    let dir = directory(db)?;
    let prev = previous(db)?.filter(|x| x.version == dir.version);
    let list = grants(db, None)?
        .iter()
        .map(Grant::public)
        .collect::<Vec<_>>();
    let events=db.all("SELECT at,actor,action,subject,detail AS 'detail:json' FROM audit
        WHERE action GLOB 'permissions.*' AND action NOT IN ('permissions.unlock','permissions.lock')
        ORDER BY id DESC LIMIT 24",[])?;
    let two_factor = db.exists("SELECT 1 FROM authenticators WHERE user=?", [&s.id])?;
    Ok(
        json!({"version":dir.version,"roles":dir.roles,"grants":list,"previous":prev,
        "matrix":MATRIX,"events":events,"twoFactor":two_factor,"time":now(),
        "roleLimit":ROLE_LIMIT,"projectLimit":PROJECT_LIMIT}),
    )
}
fn build(d: &V, id: &str) -> Result<Role> {
    let name = text(d, "name", 32)?.to_owned();
    if matches!(
        name.as_str(),
        "平台管理员" | "系统管理员" | "管理员" | "完整管理员"
    ) || matches!(name.to_ascii_lowercase().as_str(), "admin" | "root")
    {
        return Err(Error::invalid("请使用能体现职责的名称。管理员为保留角色。"));
    }
    let mut permissions = strings(&d["permissions"], MATRIX.len() * 2)?;
    permissions.sort();
    let mut role = Role {
        id: id.to_owned(),
        name,
        permissions,
        cap: None,
    };
    if !role.valid() {
        return Err(Error::invalid(
            "请至少选择一个有效权限，并为操作开启对应的查看权限。",
        ));
    }
    if role.allows("finance.review") {
        let amount = money::budget(&d["cap"])?
            .filter(|a| (1_000_000_000..=10_000_000_000_000).contains(a) && a % 10_000_000 == 0)
            .ok_or_else(|| Error::invalid("单笔复核上限为 1 至 10000 USD，最多两位小数。"))?;
        role.cap = Some(money::usd(amount));
    }
    Ok(role)
}
fn reset(db: &Store, uid: &str) -> Result<usize> {
    crate::identity::cancel_reset(db, uid)?;
    Ok(db.execute("DELETE FROM sessions WHERE user=?", [uid])?)
}
fn role_change(db: &Store, dir: &mut Directory, path: &str, d: &V) -> Result<(String, V)> {
    let undo = path == "roles/undo";
    let old = if undo {
        Some(
            previous(db)?
                .filter(|r| r.version == dir.version)
                .ok_or_else(Error::conflict)?,
        )
    } else {
        None
    };
    let rid = if let Some(revision) = &old {
        revision.role.clone()
    } else if path == "roles/save" && d["id"].is_null() {
        id("role")
    } else {
        text(d, "id", 64)?.to_owned()
    };
    let before = dir.roles.iter().find(|r| r.id == rid).cloned();
    if !undo && !d["id"].is_null() && before.is_none() {
        return Err(Error::missing());
    }
    let next = match old {
        Some(revision) => revision.before,
        None if path == "roles/save" => Some(build(d, &rid)?),
        _ => None,
    };
    let name = next
        .as_ref()
        .or(before.as_ref())
        .ok_or_else(Error::conflict)?
        .name
        .clone();
    if before == next {
        return Err(Error::invalid("角色没有变化。"));
    }
    let assigned = grants(db, Some(&rid))?;
    if next.is_none() && !assigned.is_empty() {
        return Err(Error::invalid("请先移交或撤销此角色的全部授权。"));
    }
    if let Some(next) = &next {
        if dir
            .roles
            .iter()
            .any(|r| r.id != rid && r.name.to_lowercase() == next.name.to_lowercase())
        {
            return Err(Error::invalid("已有同名角色，请换一个名称。"));
        }
        if before.is_none() && dir.roles.len() >= ROLE_LIMIT {
            return Err(Error::invalid("自定义角色已达上限。"));
        }
        if next.writes() && assigned.iter().any(|g| g.expires.is_none()) {
            return Err(Error::invalid(
                "此角色包含长期授权。添加操作权限前请先改为限时授权。",
            ));
        }
        if next.scoped() && assigned.iter().any(|g| !g.all && g.projects.is_empty()) {
            return Err(Error::invalid(
                "新增项目范围时，请另存角色并为成员指定项目。",
            ));
        }
    }
    if d["affected"].as_u64() != Some(assigned.len() as u64) {
        return Err(Error::conflict());
    }
    // The mutation, session revocation and audit record commit together.
    let mut sessions = 0;
    for mut grant in assigned {
        grant.unlock = None;
        grant.save(db)?;
        sessions += reset(db, &grant.user)?;
    }
    let detail = json!({"name":name,"before":before,"after":next,"affected":d["affected"],"sessions":sessions});
    dir.roles.retain(|r| r.id != rid);
    if let Some(role) = next {
        dir.roles.push(role)
    }
    if undo {
        db.execute("DELETE FROM config WHERE key=?", [PREVIOUS])?;
    } else {
        db.set(
            PREVIOUS,
            &json!(Undo {
                version: dir.version + 1,
                role: rid.clone(),
                name,
                before,
                at: now()
            }),
        )?;
    }
    Ok((rid, detail))
}

fn assign(db: &Store, s: &Session, dir: &Directory, uid: &str, d: &V) -> Result<Grant> {
    let user=db.find("SELECT role,project,name FROM users WHERE id=? AND enabled=1 AND role IN ('member','viewer')",[uid])?
        .ok_or_else(Error::forbidden)?;
    if user["role"] != d["accountRole"]
        || user["project"] != d["accountProject"]
        || user["name"] != d["accountName"]
    {
        return Err(Error::conflict());
    }
    let role = dir
        .roles
        .iter()
        .find(|r| d["role"] == r.id)
        .ok_or_else(Error::missing)?;
    if !role.valid() {
        return Err(Error::forbidden());
    }
    let issued = now();
    let expires = if d.get("expires") == Some(&V::Null) && !role.writes() {
        None
    } else {
        Some(number(
            d,
            "expires",
            0,
            issued + 30_000,
            issued + 180 * DAY,
        )?)
    };
    let all = flag(d, "all", false)?;
    let mut projects = strings(&d["projects"], PROJECT_LIMIT)?;
    projects.sort();
    if all && !projects.is_empty() || role.scoped() != (all || !projects.is_empty()) {
        return Err(Error::invalid("请为项目数据明确指定可查看的项目范围。"));
    }
    for project in &projects {
        if !db.exists("SELECT 1 FROM projects WHERE id=?", [project])? {
            return Err(Error::conflict());
        }
    }
    Ok(Grant {
        id: id("grant"),
        user: uid.into(),
        role: role.id.clone(),
        issued,
        issuer: s.name.clone(),
        expires,
        all,
        projects,
        unlock: None,
    })
}
fn assignment(db: &Store, s: &Session, dir: &Directory, path: &str, d: &V) -> Result<(String, V)> {
    let uid = text(d, "user", 96)?;
    if uid == s.id {
        return Err(Error::forbidden());
    }
    let key = grant_key(uid);
    let mut before = db.setting(&key)?;
    if before["id"] != d["previous"] {
        return Err(Error::conflict());
    }
    if let Some(map) = before.as_object_mut() {
        map.remove("unlock");
    }
    let after = if path == "assign" {
        let grant = assign(db, s, dir, uid, d)?;
        grant.save(db)?;
        grant.public()
    } else {
        if before.is_null() {
            return Err(Error::missing());
        }
        db.execute("DELETE FROM config WHERE key=?", [key])?;
        V::Null
    };
    let sessions = reset(db, uid)?;
    db.execute("DELETE FROM config WHERE key=?", [PREVIOUS])?;
    Ok((
        uid.to_owned(),
        json!({"before":before,"after":after,"sessions":sessions}),
    ))
}

pub(super) fn change(db: &Store, s: &Session, path: &str, d: &V) -> Result<V> {
    let mut dir = directory(db)?;
    if d["version"].as_i64() != Some(dir.version) {
        return Err(Error::conflict());
    }
    let reason = text(d, "reason", 160)?;
    let (subject, mut detail) = if path.starts_with("roles/") {
        role_change(db, &mut dir, path, d)?
    } else {
        assignment(db, s, &dir, path, d)?
    };
    dir.version += 1;
    detail["reason"] = json!(reason);
    detail["version"] = json!(dir.version);
    db.set(ROLES, &json!(dir))?;
    db.audit(
        &s.name,
        &format!("permissions.{}", path.replace('/', ".")),
        &subject,
        detail,
    )?;
    Ok(json!({"ok":true,"version":dir.version}))
}
