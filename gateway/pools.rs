//! Adding accounts changes only explicitly selected model definitions.
//! Pool membership never grants routing permission on its own.
use crate::{
    catalog,
    crypto::sha,
    db::Store,
    error::{Error, Result, choice, flag, number, strings, text},
    server::App,
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::HashSet;
use zeroize::Zeroizing;
pub fn provision(db: &Store, app: &App, actor: &str, d: &V, preview: bool) -> Result<V> {
    let cid = text(d, "source", 128)?;
    let source=db.one("SELECT id,name,url,provider,version,timeout,parallel,limits AS 'limits:json',COALESCE((SELECT root FROM pool_members WHERE channel=c.id),c.id) root FROM channels c WHERE c.id=? AND archived=0",[cid])?;
    catalog::revision(&source, d)?;
    if source["limits"]["profile"] == "ollama" {
        return Err(Error::invalid(
            "本地 Ollama 无需多密钥池，请为独立实例分别添加渠道",
        ));
    }
    let root = text(&source, "root", 128)?;
    let amount = number(d, "amount", 1, 1, 15)?;
    let mode = choice(text(d, "mode", 18)?, &["split", "standby", "separate"])?;
    let enabled = flag(d, "enabled", false)?;
    let label = d["label"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(source["name"].as_str().unwrap_or_default());
    if label.chars().count() > 80 || label.chars().any(char::is_control) {
        return Err(Error::invalid("名称前缀过长或包含控制字符"));
    }
    let start = db
        .scalar("SELECT count(*) FROM pool_members WHERE root=?", [root])?
        .max(1);
    let mut names = vec![];
    for i in 1..=amount {
        let name = format!("{} · {:02}", label, start + i);
        if db.exists(
            "SELECT 1 FROM channels WHERE name=? COLLATE NOCASE",
            [&name],
        )? {
            return Err(Error::invalid("渠道名称已存在，请更换前缀"));
        }
        names.push(name);
    }
    let aliases = if mode == "separate" {
        vec![]
    } else {
        strings(&d["models"], 200)?
    };
    if aliases.is_empty() && mode != "separate" {
        return Err(Error::invalid("请选择要接入的模型"));
    }
    let mut changes = vec![];
    for name in aliases {
        let m = catalog::get(db, &name)?;
        let lanes = m["lanes"].as_array().ok_or_else(Error::internal)?;
        let lane = lanes
            .iter()
            .find(|l| l["channel"] == cid)
            .ok_or_else(|| Error::invalid("模型没有绑定模板渠道"))?;
        if lanes.len() + amount as usize > 32 {
            return Err(Error::invalid("单个模型不能超过 32 条线路"));
        }
        let weight = lane["weight"].as_i64().unwrap_or(100);
        if weight < 1 {
            return Err(Error::invalid("模板权重为零，请先启用模板线路"));
        }
        let (weights, priority) = if mode == "split" {
            let n = amount + 1;
            if weight < n {
                return Err(Error::invalid("权重太小，请提高模板权重或改用备用线路"));
            }
            (
                (0..n)
                    .map(|i| weight / n + i64::from(i < weight % n))
                    .collect::<Vec<_>>(),
                lane["priority"].as_i64().unwrap_or(1),
            )
        } else {
            if lanes
                .iter()
                .any(|l| l["priority"].as_i64().unwrap_or(1) >= 1000)
            {
                return Err(Error::invalid("无法为已有线路提高优先级"));
            }
            (vec![weight; amount as usize + 1], 1)
        };
        changes.push(json!({"name":name,"version":m["version"],"price":m["priceId"],"upstream":lane["upstream"],"priority":priority,"weights":weights,"oldWeight":weight,"attempts":m["attempts"]}));
    }
    let exclusions=db.scalar("SELECT count(*) FROM config WHERE key LIKE 'policy:%' AND EXISTS (SELECT 1 FROM json_each(config.value,'$.channels') j WHERE j.value=?)",[cid])?;
    let mut plan = json!({"root":root,"source":cid,"version":source["version"],"url":source["url"],"provider":source["provider"],"amount":amount,"mode":mode,"enabled":enabled,"names":names,"changes":changes,"exclusions":exclusions});
    let revision = sha(&plan.to_string());
    if preview {
        plan["revision"] = json!(revision);
        return Ok(plan);
    }
    if d["revision"] != revision {
        return Err(Error::conflict());
    }
    let keys = d["credentials"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if app.cfg.demo && !d["credentials"].is_null() {
        return Err(Error::invalid("演示模式不接收真实凭据"));
    }
    if !app.cfg.demo {
        let mut seen = HashSet::new();
        if keys.len() != amount as usize {
            return Err(Error::invalid("凭据数量与新增账号数不一致"));
        }
        for v in keys {
            let key = v
                .as_str()
                .map(str::trim)
                .filter(|k| {
                    !k.is_empty() && k.len() <= 8192 && k.bytes().all(|b| b.is_ascii_graphic())
                })
                .ok_or_else(|| Error::invalid("上游凭据格式不正确"))?;
            if !seen.insert(key) {
                return Err(Error::invalid("请勿重复添加相同凭据"));
            }
        }
        for row in db.all(
            "SELECT id,secret FROM channels WHERE archived=0 AND url=? AND secret!=''",
            [source["url"].as_str()],
        )? {
            let key = Zeroizing::new(
                db.vault
                    .open(text(&row, "secret", 16384)?, text(&row, "id", 128)?)?,
            );
            if seen.contains(key.as_str()) {
                return Err(Error::new(
                    409,
                    "duplicate_credential",
                    "该地址已配置相同凭据",
                ));
            }
        }
    }
    let mut added = vec![];
    for (i, name) in names.iter().enumerate() {
        let mut data = json!({"name":name,"provider":source["provider"],"url":source["url"],"noKey":app.cfg.demo,"enabled":enabled,"timeout":source["timeout"],"parallel":source["parallel"],"limits":source["limits"]});
        if !app.cfg.demo {
            data["apiKey"] = keys[i].clone()
        }
        let row = catalog::save_channel(db, &app.net, actor, None, &data)?;
        added.push(text(&row, "id", 128)?.to_owned());
    }
    for id in std::iter::once(cid).chain(added.iter().map(String::as_str)) {
        db.execute(
            "INSERT OR IGNORE INTO pool_members(channel,root) VALUES(?,?)",
            params![id, root],
        )?;
    }
    let mut models = vec![];
    for change in &changes {
        let mut m = catalog::get(db, text(change, "name", 160)?)?;
        let lanes = m["lanes"].as_array_mut().ok_or_else(Error::internal)?;
        let index = lanes
            .iter()
            .position(|v| v["channel"] == cid)
            .ok_or_else(Error::conflict)?;
        let template = lanes[index].clone();
        if mode == "split" {
            lanes[index]["weight"] = change["weights"][0].clone()
        } else {
            for l in lanes.iter_mut() {
                l["priority"] = json!(l["priority"].as_i64().unwrap_or(1) + 1)
            }
        }
        for (i, id) in added.iter().enumerate() {
            let mut lane = template.clone();
            lane["channel"] = json!(id);
            lane["priority"] = change["priority"].clone();
            lane["weight"] = change["weights"][i + 1].clone();
            lanes.push(lane);
        }
        models.push(m);
    }
    if !models.is_empty() {
        catalog::batch(
            db,
            actor,
            &json!({"models":models,"reason":"为选定模型添加独立上游账号"}),
            false,
        )?;
    }
    db.audit(
        actor,
        "pool.add",
        root,
        json!({"source":cid,"channels":added,"mode":mode,"enabled":enabled,"models":changes.len()}),
    )?;
    Ok(json!({"root":root,"channels":added,"models":changes.len()}))
}
