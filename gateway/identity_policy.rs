//! Policy copies are snapshots. Editing a template never changes active projects.
use super::*;
const ROLLOUT: &str = "identity:last-rollout";

pub(super) fn all(db: &Store) -> Result<Vec<V>> {
    Ok(db.all("SELECT value AS 'v:json' FROM config WHERE key GLOB 'identity:policy:*' ORDER BY json_extract(value,'$.updated') DESC",[])?.into_iter().map(|mut v|v["v"].take()).collect())
}
pub(super) fn get(db: &Store, pid: &str) -> Result<V> {
    let card = db.setting(&format!("identity:policy:{pid}"))?;
    if card.is_null() {
        return Err(Error::missing());
    }
    Ok(card)
}
pub(super) fn available(db: &Store, list: &V) -> Result<bool> {
    if list.as_array().is_none_or(Vec::is_empty) {
        return Ok(false);
    }
    Ok(!db.exists(
        "SELECT 1 FROM json_each(?) AS requested
        LEFT JOIN models m ON m.name=requested.value AND m.enabled=1 AND m.archived=0
        WHERE m.name IS NULL",
        [list.to_string()],
    )?)
}
fn models(db: &Store, list: &V) -> Result<Vec<String>> {
    let names = strings(list, 80)?;
    if names.is_empty() {
        return Err(Error::invalid("请选择至少一款模型，避免无意授权所有模型"));
    }
    if !available(db, &json!(names))? {
        return Err(Error::invalid("模板中存在已停用或下架的模型，请重新选择"));
    }
    Ok(names)
}
pub(super) fn ready(db: &Store, pid: &str) -> Result<V> {
    let row = get(db, pid)?;
    models(db, &row["models"])?;
    Ok(row)
}
pub(super) fn save(db: &Store, s: &Session, path: &str, d: &V) -> Result<V> {
    let archive = path.ends_with("archive");
    let (pid, old) = if d["id"].is_string() || archive {
        let pid = text(d, "id", 48)?.to_owned();
        let old = get(db, &pid)?;
        (pid, old)
    } else {
        (id("group"), V::Null)
    };
    revision(&old, d)?;
    let gate = signup::settings(db)?;
    if gate["mode"] != "closed" && gate["template"] == pid {
        return Err(Error::new(
            409,
            "template_locked",
            "当前注册正在使用此模板。请先切换模板或关闭注册。",
        ));
    }
    let key = format!("identity:policy:{pid}");
    if archive {
        db.execute("DELETE FROM config WHERE key=?", [key])?;
        db.audit(
            &s.name,
            "identity.policy.archive",
            &pid,
            json!({"name":old["name"]}),
        )?;
        return Ok(json!({"ok":true}));
    }
    let name = crate::status::clean(text(d, "name", 40)?, 40)?;
    let list = all(db)?;
    if old.is_null() && list.len() >= 48 {
        return Err(Error::invalid("最多保留 48 个模板"));
    }
    if list.iter().any(|r| {
        r["id"] != pid
            && r["name"]
                .as_str()
                .is_some_and(|n| n.eq_ignore_ascii_case(name))
    }) {
        return Err(Error::invalid("已存在同名模板"));
    }
    let budget = money::usd(money::amount(&d["budget"])?);
    let rpm = number(d, "rpm", 20, 1, 1_000_000)?;
    let parallel = number(d, "parallel", 2, 1, 5000)?;
    let models = models(db, &d["models"])?;
    let version = old["version"].as_i64().unwrap_or(0) + 1;
    let rule = json!({"id":pid,"name":name,"budget":budget,"rpm":rpm,"parallel":parallel,"models":models,"version":version,"updated":now()});
    db.set(&key, &rule)?;
    db.audit(&s.name,"identity.policy.save",&pid,json!({"name":name,"version":version,"budget":budget,"models":models.len(),"rpm":rpm,"parallel":parallel}))?;
    Ok(rule)
}

fn snapshot(db: &Store, pid: &str) -> Result<V> {
    let mut p=db.one("SELECT p.id,p.version,p.name,p.enabled AS 'enabled:bool',p.budget,r.prepaid AS 'prepaid:bool',coalesce(r.rpm,0) rpm,coalesce(r.parallel,0) parallel,coalesce(r.models,'[]') AS 'models:json' FROM projects p LEFT JOIN project_rules r ON r.project=p.id WHERE p.id=?",[pid])?;
    p["budget"] = json!(p["budget"].as_i64().map(money::usd));
    p["prepaid"] = json!(p["prepaid"] == true);
    Ok(p)
}
fn apply(db: &Store, actor: &str, before: &V, target: &V) -> Result<()> {
    let pid = text(before, "id", 100)?;
    let rule = json!({"name":before["name"],"version":before["version"],"budget":target["budget"],
        "models":target["models"],"rpm":target["rpm"],"parallel":target["parallel"]});
    access::save_project(db, actor, Some(pid), &rule)?;
    Ok(())
}
pub(super) fn recent(db: &Store) -> Result<V> {
    let data = db.setting(ROLLOUT)?;
    if data["until"].as_i64().unwrap_or(0) <= now() {
        return Ok(V::Null);
    }
    let projects = data["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|p| &p["name"])
        .collect::<Vec<_>>();
    Ok(
        json!({"id":data["id"],"name":data["name"],"until":data["until"],"projects":projects,"actor":data["actor"]}),
    )
}
pub(super) fn rollout(db: &Store, s: &Session, d: &V, preview: bool) -> Result<V> {
    let rule = ready(db, text(d, "id", 48)?)?;
    revision(&rule, d)?;
    let ids = strings(&d["projects"], 24)?;
    if ids.is_empty() {
        return Err(Error::invalid("需要选择目标项目"));
    }
    let mut projects = vec![];
    for pid in &ids {
        projects.push(snapshot(db, pid)?);
    }
    let proof = sha(&json!([s.id, rule, projects]).to_string());
    if preview {
        return Ok(json!({"revision":proof,"projects":projects,"target":rule}));
    }
    if !same(&proof, text(d, "revision", 64)?) {
        return Err(Error::conflict());
    }
    for p in &projects {
        apply(db, &s.name, p, &rule)?;
    }
    let rid = id("rollout");
    let until = now() + 30 * 60 * 1000;
    db.set(
        ROLLOUT,
        &json!({"id":rid,"name":rule["name"],"projects":projects,"actor":s.name,"until":until}),
    )?;
    db.audit(
        &s.name,
        "identity.policy.apply",
        &rid,
        json!({"projects":ids,"policy":rule["id"],"version":rule["version"]}),
    )?;
    Ok(json!({"id":rid,"until":until,"count":ids.len()}))
}
pub(super) fn revert(db: &Store, s: &Session, d: &V) -> Result<V> {
    let rid = text(d, "id", 48)?;
    let data = db.setting(ROLLOUT)?;
    if data["id"] != rid || data["until"].as_i64().unwrap_or(0) <= now() {
        return Err(Error::conflict());
    }
    let projects = data["projects"].as_array().ok_or_else(Error::internal)?;
    for before in projects {
        let current = snapshot(db, text(before, "id", 100)?)?;
        if current["version"].as_i64() != before["version"].as_i64().map(|n| n + 1) {
            return Err(Error::new(
                409,
                "project_changed",
                "项目在应用模板后有其他更改，未撤回任何项目。",
            ));
        }
        apply(db, &s.name, &current, before)?;
    }
    db.execute("DELETE FROM config WHERE key=?", [ROLLOUT])?;
    db.audit(
        &s.name,
        "identity.policy.revert",
        rid,
        json!({"count":projects.len()}),
    )?;
    Ok(json!({"ok":true}))
}
