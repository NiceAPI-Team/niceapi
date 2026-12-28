//! Accept the offline converter's narrow manifest only. No source credentials
//! and no activated models cross the boundary.
use crate::{
    catalog,
    db::{Store, now},
    error::{Error, Result, choice, flag, number, text},
    money,
    server::App,
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::{HashMap, HashSet};
pub fn drafts(db: &Store) -> Result<V> {
    Ok(json!(db.all(
        "SELECT name,spec AS 'spec:json',source,at FROM model_drafts ORDER BY at DESC,name",
        []
    )?))
}
pub fn discard(db: &Store, actor: &str, d: &V) -> Result<V> {
    let names = list(&d["names"], 500)?;
    if names.is_empty() {
        return Err(Error::invalid("请选择要移除的草稿"));
    }
    for name in names {
        let id = catalog::model_name(name.as_str().unwrap_or_default())?;
        if db.execute(
            "DELETE FROM model_drafts WHERE name=? AND (?2 IS NULL OR at=?2)",
            params![id, d["at"].as_i64()],
        )? != 1
        {
            return Err(Error::conflict());
        }
    }
    db.audit(actor, "import.discard", "drafts", json!({"names":names}))?;
    Ok(json!({"count":names.len()}))
}
fn allowed(item: &V, names: &[&str]) -> Result<()> {
    if !item
        .as_object()
        .is_some_and(|m| m.keys().all(|k| names.contains(&k.as_str())))
    {
        return Err(Error::invalid(
            "清单包含多余字段。请先用离线工具转换，勿提交原库或密钥",
        ));
    }
    Ok(())
}
fn list(v: &V, max: usize) -> Result<&[V]> {
    v.as_array()
        .filter(|v| v.len() <= max)
        .map(Vec::as_slice)
        .ok_or_else(|| Error::invalid(format!("清单需要数组，最多 {max} 条")))
}
fn safe<'a>(v: &'a V, k: &str, max: usize) -> Result<&'a str> {
    let s = text(v, k, max)?;
    if crate::migrate::sensitive(s) || s.chars().any(char::is_control) {
        return Err(Error::invalid("字段疑似含凭据或控制字符，请核对脱敏清单"));
    }
    Ok(s)
}
pub fn stage(db: &Store, app: &App, actor: &str, input: &V, preview: bool) -> Result<V> {
    if app.cfg.demo {
        return Err(Error::new(403, "demo_only", "演示站点不接收外部配置"));
    }
    allowed(input, &["prefix", "draft"])?;
    let d = &input["draft"];
    allowed(
        d,
        &[
            "format", "group", "channels", "models", "warnings", "filtered", "skipped",
        ],
    )?;
    if d["format"] != "niceapi-draft-1" {
        return Err(Error::invalid("请使用 niceapi-draft-1 离线清单"));
    }
    let source = safe(d, "group", 64)?;
    let prefix = input["prefix"].as_str().unwrap_or_default().trim();
    if prefix.len() > 24
        || prefix.starts_with(['-', '_'])
        || !prefix
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    {
        return Err(Error::invalid(
            "前缀以字母或数字开头，允许 _ 和 -，最多 24 位",
        ));
    }
    let (mut conflicts, mut blocked) = (vec![], vec![]);
    let (mut names, mut refs) = (HashSet::new(), HashMap::new());
    let mut channels = vec![];
    for c in list(&d["channels"], 200)? {
        allowed(
            c,
            &["ref", "name", "provider", "url", "wasEnabled", "multi"],
        )?;
        let r = text(c, "ref", 20)?;
        let name = format!("{prefix}{}", safe(c, "name", 96)?);
        let on = flag(c, "wasEnabled", false)?;
        if r.starts_with('0')
            || !r.bytes().all(|x| x.is_ascii_digit())
            || refs.insert(r, on).is_some()
            || name.chars().count() > 96
            || !names.insert(name.to_lowercase())
        {
            return Err(Error::invalid("渠道编号无效、名称过长或有重复项"));
        }
        let provider = choice(text(c, "provider", 24)?, &["openai", "anthropic", "gemini"])?;
        if db.exists(
            "SELECT 1 FROM channels WHERE name=? COLLATE NOCASE",
            [&name],
        )? {
            conflicts.push(format!("同名渠道 · {name}"))
        }
        let url = app.net.normalize(safe(c, "url", 500)?).ok();
        if url.is_none() {
            blocked.push(format!("核对地址与允许来源 · {name}"))
        }
        channels.push(json!({"ref":r,"name":name,"provider":provider,"url":url,"wasEnabled":on,"multi":flag(c,"multi",false)?}));
    }
    if channels.is_empty() {
        return Err(Error::invalid("没有可迁入的渠道"));
    }
    names.clear();
    let mut models = vec![];
    let mut proposed = 0;
    for m in list(&d["models"], 500)? {
        allowed(m, &["name", "kind", "rate", "warning", "lanes"])?;
        let name = format!("{prefix}{}", catalog::model_name(safe(m, "name", 160)?)?);
        catalog::model_name(&name)?;
        if !names.insert(name.clone()) {
            return Err(Error::invalid("模型名重复"));
        }
        if db.exists(
            "SELECT 1 FROM models WHERE name=?1 UNION ALL SELECT 1 FROM model_drafts WHERE name=?1",
            [&name],
        )? {
            conflicts.push(format!("同名模型或草稿 · {name}"))
        }
        let kind = choice(
            text(m, "kind", 24)?,
            &[
                "chat",
                "embedding",
                "responses",
                "speech",
                "rerank",
                "image",
            ],
        )?;
        let mut lanes = vec![];
        let mut seen = HashSet::new();
        for l in list(&m["lanes"], 32)? {
            allowed(l, &["ref", "upstream", "priority", "weight"])?;
            let r = text(l, "ref", 20)?;
            let on = *refs
                .get(r)
                .ok_or_else(|| Error::invalid("清单引用了不存在的渠道"))?;
            if !seen.insert(r) {
                return Err(Error::invalid("同一模型重复引用渠道"));
            }
            let weight = number(l, "weight", 0, 0, 10000)?;
            lanes.push(json!({"ref":r,"upstream":catalog::model_name(safe(l,"upstream",160)?)?,"priority":number(l,"priority",1,1,1000)?,"weight":if on{weight}else{0}}));
        }
        if lanes.is_empty() {
            return Err(Error::invalid("模型需要至少一条候选线路"));
        }
        let rate = if m["rate"].is_null() {
            V::Null
        } else {
            allowed(
                &m["rate"],
                &[
                    "mode", "each", "input", "output", "read", "write", "write1h",
                ],
            )?;
            let v = money::price(&m["rate"])?;
            if v["mode"] != "tokens" && v["mode"] != "request" {
                return Err(Error::invalid("迁移仅允许按次或按量试算"));
            }
            proposed += 1;
            v
        };
        models.push(json!({"name":name,"kind":kind,"rate":rate,"enabled":false,"lanes":lanes}));
    }
    if preview {
        return Ok(
            json!({"source":source,"channels":channels,"models":models,"conflicts":conflicts,"blocked":blocked,"proposed":proposed}),
        );
    }
    if !blocked.is_empty() {
        return Err(Error::new(400, "unsafe_url", "请先核对来源与服务端授权"));
    }
    if !conflicts.is_empty() {
        return Err(Error::conflict());
    }
    let mut ids = HashMap::new();
    for c in &channels {
        let ch = catalog::save_channel(
            db,
            &app.net,
            actor,
            None,
            &json!({"name":c["name"],"provider":c["provider"],"url":c["url"],"enabled":false,"noKey":true}),
        )?;
        let id = text(&ch, "id", 128)?.to_owned();
        // Explicit no-auth is different from not configured.
        db.execute("UPDATE channels SET secret='' WHERE id=?", [&id])?;
        ids.insert(text(c, "ref", 20)?, id);
    }
    let t = now();
    for m in &mut models {
        for l in m["lanes"].as_array_mut().ok_or_else(Error::internal)? {
            let r = l["ref"].take();
            l.as_object_mut().ok_or_else(Error::internal)?.remove("ref");
            l["channel"] = json!(
                ids.get(r.as_str().unwrap_or_default())
                    .ok_or_else(Error::internal)?
            );
        }
        db.execute(
            "INSERT INTO model_drafts(name,spec,source,at) VALUES(?,?,?,?)",
            params![m["name"].as_str(), m.to_string(), source, t],
        )?;
    }
    let result = json!({"source":source,"channels":ids.len(),"drafts":models.len()});
    db.audit(actor, "import.stage", "new-api", result.clone())?;
    Ok(result)
}
