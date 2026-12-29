//! Accept only the narrow manifest, from the offline converter or a local
//! spreadsheet projection. No source credentials
//! and no activated models cross the boundary.
use crate::{
    adapter::endpoint::Endpoint,
    catalog,
    crypto::sha,
    db::{Store, now},
    error::{Error, Result, choice, flag, number, text},
    money,
    server::App,
};
use regex::Regex;
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
pub fn drafts(db: &Store) -> Result<V> {
    Ok(json!(db.all(
        "SELECT name,spec AS 'spec:json',source,at FROM model_drafts ORDER BY at DESC,name",
        []
    )?))
}
pub fn discard(db: &Store, actor: &str, d: &V) -> Result<V> {
    let mut entries = vec![];
    if d.get("items").is_some() {
        allowed(d, &["items"])?;
        for item in list(&d["items"], 500)? {
            allowed(item, &["name", "at"])?;
            let name = catalog::model_name(safe(item, "name", 160)?)?;
            let at = item["at"]
                .as_i64()
                .filter(|v| *v > 0)
                .ok_or_else(Error::conflict)?;
            entries.push((name, Some(at)));
        }
    } else {
        allowed(d, &["names", "at"])?;
        let at = if d.get("at").is_some() {
            Some(number(d, "at", 0, 1, i64::MAX)?)
        } else {
            None
        };
        for name in list(&d["names"], 500)? {
            entries.push((catalog::model_name(name.as_str().unwrap_or_default())?, at));
        }
    }
    if entries.is_empty() {
        return Err(Error::invalid("请选择要移除的草稿"));
    }
    let mut names = vec![];
    for (id, at) in entries {
        if db.execute(
            "DELETE FROM model_drafts WHERE name=? AND (?2 IS NULL OR at=?2)",
            params![id, at],
        )? != 1
        {
            return Err(Error::conflict());
        }
        names.push(id);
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
fn clean(s: &str) -> Result<()> {
    static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)(?:bearer|basic)\s+\S+|(?:authorization|cookie|secret|password|passwd|access[ _-]?key|api[ _-]?key|token|密钥|口令|密码|令牌)\s*[:=：]|private key-----|(?:^|[^a-z0-9])(?:sk-|nk_|rk-|gh[pousr]_|github_pat_|AKIA|AIza|ya29\.|xox[bp]-)[a-z0-9_.-]{8,}|eyJ[a-z0-9_-]{8,}\.[a-z0-9._-]{6,}|[a-f0-9]{40,}"
    ).expect("valid credential pattern")
    });
    if crate::migrate::sensitive(s)
        || CREDENTIAL.is_match(s)
        || s.chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
    {
        return Err(Error::invalid("清单疑似含凭据或控制字符，请重新脱敏"));
    }
    Ok(())
}
fn safe<'a>(v: &'a V, k: &str, max: usize) -> Result<&'a str> {
    let s = text(v, k, max)?;
    clean(v[k].as_str().unwrap_or_default())?;
    if k == "url" {
        let invalid = || Error::invalid("仅接收无账号、查询参数或片段的上游基础地址");
        let u = url::Url::parse(s).map_err(|_| invalid())?;
        if !matches!(u.scheme(), "http" | "https")
            || !u.username().is_empty()
            || u.password().is_some()
            || u.query().is_some()
            || u.fragment().is_some()
            || s.contains(['%', '\\'])
            || u.path().split('/').any(|part| part.len() > 64)
        {
            return Err(invalid());
        }
    } else if s.contains("://") {
        return Err(Error::invalid("请使用本地清单，网址只允许出现在基础地址栏"));
    }
    Ok(s)
}
// Older offline manifests also contain human-readable warnings. They are not
// persisted. Validate rather than ignoring unexpected nested or secret data.
fn metadata(d: &V) -> Result<()> {
    for name in ["filtered", "skipped"] {
        number(d, name, 0, 0, 5000)?;
    }
    if let Some(warnings) = d.get("warnings") {
        for warning in list(warnings, 20000)? {
            let s = warning
                .as_str()
                .filter(|s| s.len() <= 2048 && !s.contains("://"))
                .ok_or_else(|| Error::invalid("转换提示格式无效"))?;
            clean(s)?;
        }
    }
    Ok(())
}
pub fn stage(db: &Store, app: &App, actor: &str, input: &V, preview: bool) -> Result<V> {
    if app.cfg.demo {
        return Err(Error::new(403, "demo_only", "演示站点不接收外部配置"));
    }
    allowed(
        input,
        if preview {
            &["prefix", "draft"][..]
        } else {
            &["prefix", "draft", "review"][..]
        },
    )?;
    if input.to_string().len() > 2_097_152 {
        return Err(Error::invalid("清单超过 2 MiB，请拆分后重试"));
    }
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
    metadata(d)?;
    let source = safe(d, "group", 64)?;
    let raw_prefix = match input.get("prefix") {
        Some(value) => value
            .as_str()
            .ok_or_else(|| Error::invalid("前缀格式无效"))?,
        None => "",
    };
    clean(raw_prefix)?;
    let prefix = raw_prefix.trim();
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
            &[
                "ref",
                "name",
                "provider",
                "url",
                "wasEnabled",
                "multi",
                "profile",
            ],
        )?;
        let r = text(c, "ref", 20)?;
        let name = format!("{prefix}{}", safe(c, "name", 96)?);
        clean(&name)?;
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
        let profile = match c.get("profile") {
            None => "",
            Some(v) => choice(
                v.as_str().unwrap_or("-"),
                &["", "azure", "azure-entra", "ollama", "openrouter"],
            )?,
        };
        let url = app
            .net
            .normalize(safe(c, "url", 500)?)
            .ok()
            .filter(|value| Endpoint::bind(&app.net, provider, value, profile, "").is_ok());
        if url.is_none() {
            blocked.push(format!("核对地址、协议与允许来源 · {name}"))
        }
        channels.push(json!({"ref":r,"name":name,"provider":provider,"profile":profile,"url":url,"wasEnabled":on,"multi":flag(c,"multi",false)?}));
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
        clean(&name)?;
        if m.get("warning").is_some() {
            safe(m, "warning", 512)?;
        }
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
                "completion",
                "imageEdit",
                "moderation",
                "transcription",
                "translation",
                "video",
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
            match m["rate"]["mode"].as_str() {
                Some("request") => allowed(&m["rate"], &["mode", "each"])?,
                Some("tokens") => allowed(
                    &m["rate"],
                    &["mode", "input", "output", "read", "write", "write1h"],
                )?,
                _ => return Err(Error::invalid("迁移仅允许按次或按量试算")),
            }
            let v = money::price(&m["rate"])?;
            proposed += 1;
            v
        };
        models.push(json!({"name":name,"kind":kind,"rate":rate,"enabled":false,"lanes":lanes}));
    }
    // Bind the current console's confirmation to the normalized projection.
    // Legacy offline callers are still covered by the conflict checks below.
    let review = sha(&json!([source, channels, models]).to_string());
    if preview {
        return Ok(
            json!({"review":review,"source":source,"channels":channels,"models":models,"conflicts":conflicts,"blocked":blocked,"proposed":proposed}),
        );
    }
    if !blocked.is_empty() {
        return Err(Error::new(400, "unsafe_url", "请先核对来源与服务端授权"));
    }
    if !conflicts.is_empty() || (input.get("review").is_some() && input["review"] != review) {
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
        if c["profile"] == "" {
            db.execute("UPDATE channels SET secret='' WHERE id=?", [&id])?;
        } else {
            db.execute(
                "UPDATE channels SET secret='',limits=json_set(limits,'$.profile',?) WHERE id=?",
                params![c["profile"].as_str(), &id],
            )?;
        }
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
