use crate::{
    auth::Session,
    catalog::{model_name, revision},
    crypto::{id, sha, token},
    db::{Store, boundary, now},
    error::{Error, Result, choice, flag, number, strings, text},
    money::budget,
};
use ipnet::IpNet;
use rusqlite::params;
use serde_json::{Value as V, json};
use std::net::IpAddr;

pub const PERIODS: [&str; 4] = ["day", "week", "month", "lifetime"];
pub fn windows(v: &V, skip: &str) -> Result<V> {
    let mut out = json!({});
    if v.is_null() {
        return Ok(out);
    }
    for (name, amount) in v
        .as_object()
        .ok_or_else(|| Error::invalid("预算周期格式错误"))?
    {
        choice(name, &PERIODS)?;
        if name == skip {
            return Err(Error::invalid("请勿重复设置主预算周期"));
        }
        if let Some(limit) = budget(amount)? {
            out[name] = json!(limit)
        }
    }
    Ok(out)
}
fn expiry(v: &V) -> Result<Option<i64>> {
    if v["expires"].is_null() {
        Ok(None)
    } else {
        number(v, "expires", 0, 1, 8_640_000_000_000_000).map(Some)
    }
}
pub fn rules(db: &Store, project: &str) -> Result<V> {
    let mut r=db.find("SELECT models AS 'models:json',rpm,parallel,expires,prepaid AS 'prepaid:bool',windows AS 'windows:json',perKey AS 'perKey:json' FROM project_rules WHERE project=?",[project])?
        .unwrap_or_else(||json!({"models":[],"rpm":0,"parallel":0,"expires":null,"prepaid":false,"windows":{},"perKey":{}}));
    r["protection"] = db.setting(&format!("policy:{project}"))?;
    r["capacity"] = crate::capacity::load(db, project, true)?;
    r["billing"] = crate::commerce::policy(db, project)?["billing"].clone();
    Ok(r)
}
pub fn includes(values: &V, needle: &str) -> bool {
    values
        .as_array()
        .is_none_or(|v| v.is_empty() || v.iter().any(|s| s == needle))
}
pub(crate) fn network(s: &str) -> Result<IpNet> {
    s.parse::<IpNet>()
        .or_else(|_| s.parse::<IpAddr>().map(IpNet::from))
        .map_err(|_| Error::invalid("IP 地址或 CIDR 网段格式错误"))
}
fn policy(db: &Store, p: &V) -> Result<V> {
    let networks = strings(&p["networks"], 80)?;
    for n in &networks {
        network(n)?;
    }
    let channels = strings(&p["channels"], 200)?;
    for ch in &channels {
        if !db.exists("SELECT 1 FROM channels WHERE id=? AND archived=0", [ch])? {
            return Err(Error::invalid("存在无效渠道"));
        }
    }
    let mode = |k: &str| choice(p[k].as_str().unwrap_or("off"), &["off", "block", "mask"]);
    let stateless = flag(p, "stateless", false)?;
    let batches = flag(p, "batches", false)?;
    let documents = flag(p, "documents", false)?;
    if stateless && (batches || documents) {
        return Err(Error::invalid(
            "无状态项目不能保存文档或批量任务的输入和结果",
        ));
    }
    Ok(
        json!({"networks":networks,"channels":channels,"stateless":stateless,"batches":batches,"documents":documents,"secrets":mode("secrets")?,"contact":mode("contact")?}),
    )
}
pub fn projects(db: &Store, s: &Session) -> Result<Vec<V>> {
    let mut projects=db.all("SELECT p.id,p.name,p.budget,p.enabled AS 'enabled:bool',p.version,p.created,COALESCE(w.balance,0) balance,COALESCE(w.held,0) held,COALESCE(w.version,0) walletVersion FROM projects p LEFT JOIN wallets w ON w.project=p.id WHERE ?1 OR p.id=?2 ORDER BY p.created",params![s.is_admin(),s.project])?;
    for p in &mut projects {
        let id = p["id"].as_str().unwrap().to_owned();
        let mut r = rules(db, &id)?;
        if !s.is_admin() {
            r.as_object_mut().unwrap().remove("protection");
        }
        let ts = now();
        let f = crate::ledger::project_funds(db, &id, &r, p["budget"].as_i64(), ts)?;
        let inactive = p["enabled"] != true || r["expires"].as_i64().is_some_and(|end| end <= ts);
        p["allowance"] = json!({"remaining":if inactive{Some(0)}else{f.available()},"constraint":if inactive{json!({"scope":"inactive"})}else{f.constraint},"limits":f.limits,"wallet":f.funds.wallet,"paused":inactive||f.funds.paused});
        p["rules"] = r;
        crate::capacity::attach(db, p, true)?;
        p["usage"]=db.one("SELECT COALESCE(sum(charged),0) spent,COALESCE(sum(hold),0) held FROM usage_daily WHERE project=? AND accountDay>=?",params![id,boundary(ts,db.zone,"month")])?;
        p["wallet"] = json!({"balance":p["balance"],"held":p["held"],"available":p["balance"].as_i64().unwrap()-p["held"].as_i64().unwrap(),"version":p["walletVersion"]});
        p["subscription"] = f.funds.sub;
    }
    Ok(projects)
}
pub fn save_project(db: &Store, actor: &str, pid: Option<&str>, d: &V) -> Result<V> {
    let old = if let Some(pid) = pid {
        db.one("SELECT * FROM projects WHERE id=?", [pid])?
    } else {
        V::Null
    };
    revision(&old, d)?;
    let pid = pid.map(str::to_owned).unwrap_or_else(|| id("p"));
    let prev = rules(db, &pid)?;
    let name = text(d, "name", 96)?;
    let limit = if d.get("budget").is_some() {
        budget(&d["budget"])?
    } else {
        old["budget"].as_i64()
    };
    let enabled = flag(d, "enabled", old["enabled"] != 0)?;
    let models = strings(d.get("models").unwrap_or(&prev["models"]), 500)?;
    for model in &models {
        if !db.exists(
            "SELECT 1 FROM models WHERE name=? AND archived=0",
            [model_name(model)?],
        )? {
            return Err(Error::invalid("所选模型不存在"));
        }
    }
    let prepaid = flag(d, "prepaid", prev["prepaid"] == true)?;
    let rpm = number(d, "rpm", prev["rpm"].as_i64().unwrap_or(0), 0, 1_000_000)?;
    let parallel = number(
        d,
        "parallel",
        prev["parallel"].as_i64().unwrap_or(0),
        0,
        5000,
    )?;
    let expires = if d.get("expires").is_some() {
        expiry(d)?
    } else {
        prev["expires"].as_i64()
    };
    let caps = if d.get("windows").is_some() {
        windows(&d["windows"], "month")?
    } else {
        prev["windows"].clone()
    };
    let per = if d.get("perKey").is_some() {
        windows(&d["perKey"], "")?
    } else {
        prev["perKey"].clone()
    };
    let protect = policy(db, d.get("protection").unwrap_or(&prev["protection"]))?;
    db.execute("INSERT INTO projects VALUES (?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,budget=excluded.budget,enabled=excluded.enabled,version=projects.version+1",params![pid,name,limit,enabled,now()])?;
    db.execute("INSERT INTO project_rules(project,models,rpm,parallel,expires,prepaid,windows,perKey) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET models=excluded.models,rpm=excluded.rpm,parallel=excluded.parallel,expires=excluded.expires,prepaid=excluded.prepaid,windows=excluded.windows,perKey=excluded.perKey",params![pid,json!(models).to_string(),rpm,parallel,expires,prepaid,caps.to_string(),per.to_string()])?;
    if prepaid {
        db.execute("INSERT OR IGNORE INTO wallets(project) VALUES(?)", [&pid])?;
    }
    if protect["stateless"] == true {
        db.execute("DELETE FROM response_links WHERE project=?", [&pid])?;
    }
    db.set(&format!("policy:{pid}"), &protect)?;
    crate::capacity::save(db, &pid, true, d)?;
    db.audit(
        actor,
        "project.save",
        &pid,
        json!({"name":name,"enabled":enabled,"budget":limit,"prepaid":prepaid}),
    )?;
    Ok(json!({"id":pid}))
}
pub fn keys(db: &Store, s: &Session) -> Result<Vec<V>> {
    let mut rows=db.all("SELECT k.id,k.project,k.name,k.prefix,k.models AS 'models:json',k.budget,k.period,k.modelCaps AS 'modelCaps:json',k.windows AS 'windows:json',k.rpm,k.parallel,k.expires,k.enabled AS 'enabled:bool',k.version,k.created,k.revoked,k.lastUsed,g.expires graceUntil,g.accepted graceUses FROM keys k LEFT JOIN key_grace g ON g.key=k.id AND g.expires>? WHERE ? OR k.project=? ORDER BY k.created DESC",params![now(),s.is_admin(),s.project])?;
    for k in &mut rows {
        let start = boundary(now(), db.zone, k["period"].as_str().unwrap_or("month"));
        let usage=db.one("SELECT COALESCE(sum(charged),0) spent,COALESCE(sum(hold),0) held FROM usage_daily WHERE key=? AND accountDay>=?",params![k["id"].as_str(),start])?;
        k["spent"] = usage["spent"].clone();
        k["held"] = usage["held"].clone();
        crate::capacity::attach(db, k, false)?;
    }
    Ok(rows)
}
pub fn save_key(
    db: &Store,
    s: &Session,
    kid: Option<&str>,
    action: Option<&str>,
    d: &V,
) -> Result<V> {
    s.edit()?;
    let old = if let Some(id) = kid {
        db.one("SELECT *,windows AS 'windows:json',models AS 'models:json',modelCaps AS 'modelCaps:json' FROM keys WHERE id=? AND revoked IS NULL",[id])?
    } else {
        V::Null
    };
    let project = if let Some(p) = old["project"].as_str() {
        p
    } else {
        text(d, "project", 128)?
    };
    s.scope(project)?;
    revision(&old, d)?;
    let key = kid.map(str::to_owned).unwrap_or_else(|| id("k"));
    let plain = format!("nk_{}", token());
    let ts = now();
    if let Some(action) = action {
        if kid.is_none() {
            return Err(Error::missing());
        }
        choice(action, &["rotate", "revoke", "retire"])?;
        let deleted = db.execute("DELETE FROM key_grace WHERE key=?", [&key])?;
        let mut until = None;
        if action == "rotate" {
            let minutes = number(d, "graceMinutes", 0, 0, 1440)?;
            if minutes > 0 {
                let end = (ts + minutes * 60000).min(old["expires"].as_i64().unwrap_or(i64::MAX));
                if end <= ts {
                    return Err(Error::invalid("已过期密钥无法设置过渡期"));
                }
                db.execute(
                    "INSERT INTO key_grace(key,hash,prefix,expires) VALUES(?,?,?,?)",
                    params![key, old["hash"].as_str(), old["prefix"].as_str(), end],
                )?;
                until = Some(end);
            }
            db.execute(
                "UPDATE keys SET hash=?,prefix=?,version=version+1 WHERE id=?",
                params![sha(&plain), &plain[..10], key],
            )?;
        } else if action == "revoke" {
            db.execute(
                "UPDATE keys SET enabled=0,revoked=?,version=version+1 WHERE id=?",
                params![ts, key],
            )?;
            db.execute("DELETE FROM response_links WHERE key=?", [&key])?;
        } else {
            if deleted != 1 {
                return Err(Error::conflict());
            }
            db.execute("UPDATE keys SET version=version+1 WHERE id=?", [&key])?;
        }
        db.audit(
            &s.name,
            &format!("key.{action}"),
            &key,
            json!({"project":project,"graceUntil":until}),
        )?;
        return Ok(
            json!({"id":key,"token":(action=="rotate").then_some(plain),"graceUntil":until}),
        );
    }
    if !db.exists("SELECT 1 FROM projects WHERE id=? AND enabled=1", [project])? {
        return Err(Error::invalid("项目不可用"));
    }
    let model_scope = rules(db, project)?;
    let models = strings(d.get("models").unwrap_or(&old["models"]), 500)?;
    let mut caps = old["modelCaps"].as_object().cloned().unwrap_or_default();
    if let Some(input) = d.get("modelCaps") {
        caps.clear();
        for (name, cap) in input
            .as_object()
            .filter(|a| a.len() <= 200)
            .ok_or_else(|| Error::invalid("子预算过多或格式错误"))?
        {
            caps.insert(name.clone(), json!(budget(cap)?));
        }
    }
    for m in models.iter().chain(caps.keys()) {
        if !includes(&model_scope["models"], m)
            || (!models.is_empty() && !models.contains(m))
            || !db.exists(
                "SELECT 1 FROM models WHERE name=? AND archived=0",
                [model_name(m)?],
            )?
        {
            return Err(Error::invalid("模型不在项目或密钥的可用范围内"));
        }
    }
    let period = choice(
        d["period"]
            .as_str()
            .or(old["period"].as_str())
            .unwrap_or("month"),
        &PERIODS,
    )?;
    let extra = if d.get("windows").is_some() {
        windows(&d["windows"], period)?
    } else {
        old["windows"]
            .as_object()
            .cloned()
            .map(V::Object)
            .unwrap_or(json!({}))
    };
    if extra.get(period).is_some() {
        return Err(Error::invalid("主预算与附加周期不能重复"));
    }
    let name = if d.get("name").is_some() {
        text(d, "name", 96)?
    } else {
        text(&old, "name", 96)?
    };
    let budget = if d.get("budget").is_some() {
        budget(&d["budget"])?
    } else {
        old["budget"].as_i64()
    };
    let rpm = number(d, "rpm", old["rpm"].as_i64().unwrap_or(60), 1, 100000)?;
    let parallel = number(d, "parallel", old["parallel"].as_i64().unwrap_or(8), 1, 256)?;
    let enabled = flag(d, "enabled", old["enabled"] != 0)?;
    let expires = if d.get("expires").is_some() {
        expiry(d)?
    } else {
        old["expires"].as_i64()
    };
    db.execute("INSERT INTO keys(id,name,project,hash,prefix,models,budget,period,modelCaps,windows,rpm,parallel,expires,enabled,version,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,models=excluded.models,budget=excluded.budget,period=excluded.period,modelCaps=excluded.modelCaps,windows=excluded.windows,rpm=excluded.rpm,parallel=excluded.parallel,expires=excluded.expires,enabled=excluded.enabled,version=keys.version+1",
        params![key,name,project,sha(&plain),&plain[..10],json!(models).to_string(),budget,period,V::Object(caps).to_string(),extra.to_string(),rpm,parallel,expires,enabled,ts])?;
    crate::capacity::save(db, &key, false, d)?;
    db.audit(
        &s.name,
        if kid.is_none() {
            "key.create"
        } else {
            "key.update"
        },
        &key,
        json!({"name":name,"project":project,"enabled":enabled,"budget":budget}),
    )?;
    Ok(json!({"id":key,"token":kid.is_none().then_some(plain)}))
}
pub struct Access {
    pub id: String,
    pub project: String,
    pub record: V,
    pub rules: V,
    pub grace: Option<i64>,
}
impl Access {
    pub fn allows(&self, name: &str) -> bool {
        includes(&self.record["models"], name) && includes(&self.rules["models"], name)
    }
    pub fn channel(&self, id: &str) -> bool {
        includes(&self.rules["protection"]["channels"], id)
    }
}
pub enum Identity {
    Key(String),
    Browser {
        hash: String,
        csrf: String,
        project: String,
        key: Option<String>,
    },
}
pub fn authorize(db: &Store, identity: &Identity, addr: IpAddr) -> Result<Access> {
    let fail = || Error::new(401, "invalid_api_key", "访问密钥无效、已停用或已过期");
    let (kid, grace) = match identity {
        Identity::Key(digest) => {
            let row=db.find("SELECT id,NULL grace FROM keys WHERE hash=?1 UNION ALL SELECT key,expires FROM key_grace WHERE hash=?1 AND expires>?2 LIMIT 1",params![digest,now()])?.ok_or_else(fail)?;
            (
                row["id"].as_str().unwrap().to_owned(),
                row["grace"].as_i64(),
            )
        }
        Identity::Browser {
            hash,
            csrf,
            project,
            key,
        } => {
            let s = crate::auth::require(db, hash, Some(csrf))?;
            s.scope(project)?;
            s.edit()?;
            let selected = key
                .as_deref()
                .ok_or_else(|| Error::invalid("请先在「访问密钥」中创建调用密钥"))?;
            if !db.exists(
                "SELECT 1 FROM keys WHERE id=? AND project=?",
                params![selected, project],
            )? {
                return Err(Error::forbidden());
            }
            (selected.to_owned(), None)
        }
    };
    let mut row=db.find("SELECT k.project,k.version keyRevision,p.version projectRevision,k.name,k.prefix,k.models AS 'models:json',k.budget,k.period,k.windows AS 'windows:json',k.modelCaps AS 'modelCaps:json',k.rpm,k.parallel,k.expires,p.budget projectBudget FROM keys k JOIN projects p ON k.project=p.id WHERE k.id=? AND k.enabled AND p.enabled AND k.revoked IS NULL AND (k.expires IS NULL OR k.expires>?)",params![kid,now()])?.ok_or_else(fail)?;
    if grace.is_some() {
        row["prefix"] =
            db.one("SELECT prefix FROM key_grace WHERE key=?", [&kid])?["prefix"].clone()
    }
    let project = row["project"].as_str().unwrap().to_owned();
    let r = rules(db, &project)?;
    row["capacity"] = crate::capacity::load(db, &kid, false)?;
    crate::capacity::authorize(&r, &row, addr)?;
    let nets = strings(&r["protection"]["networks"], 80)?;
    if !nets.is_empty()
        && !nets
            .iter()
            .any(|n| network(n).is_ok_and(|v| v.contains(&addr)))
    {
        return Err(Error::new(
            403,
            "source_denied",
            "请求来源不在项目允许范围内",
        ));
    }
    if r["expires"].as_i64().is_some_and(|t| t <= now()) {
        return Err(Error::new(403, "project_expired", "项目服务已到期"));
    }
    Ok(Access {
        id: kid,
        project,
        record: row,
        rules: r,
        grace,
    })
}
