//! Built-in request policies. No executable user code, networking, model rewrites,
//! credentials, free-form patches or price overrides. All endpoints using Admission
//! see the same behavior, including estimates, browser tests and batch workers.
use crate::{
    access, catalog,
    crypto::sha,
    db::{Store, now},
    error::{Error, Result, choice, flag, number, strings, text},
    protect,
    request::{Chain, Input},
    status::clean,
};
use serde_json::{Value as V, json};
use std::collections::HashSet;

#[path = "extension_packs.rs"]
mod packs;
const LIVE: &str = "extensions.live";
const HISTORY: &str = "extensions.history";
const LABELS: &str = "extensions.labels";
const ENDPOINTS: &[&str] = &[
    "chat",
    "responses",
    "messages",
    "generate",
    "completion",
    "countMessages",
    "countResponses",
    "compactResponses",
    "countGenerate",
];
const KINDS: &[&str] = &[
    "temperature",
    "topP",
    "temperatureLimit",
    "outputLimit",
    "messageLimit",
    "noTools",
    "textOnly",
    "stateless",
    "secrets",
];
const LIMIT: usize = 32;

fn current(db: &Store) -> Result<V> {
    let v = db.setting(LIVE)?;
    Ok(if v.is_null() {
        json!({"version":0,"rules":[],"at":null,"actor":"","reason":"初始配置"})
    } else {
        v
    })
}
fn history(db: &Store) -> Result<Vec<V>> {
    let value = db.setting(HISTORY)?;
    Ok(value.as_array().cloned().unwrap_or_default())
}
pub fn overview(db: &Store) -> Result<V> {
    let versions = history(db)?
        .into_iter()
        .map(|mut item| {
            let count = item["rules"].as_array().map_or(0, Vec::len);
            item.as_object_mut().map(|o| o.remove("rules"));
            item["count"] = json!(count);
            item
        })
        .collect::<Vec<_>>();
    Ok(json!({"live":current(db)?,"versions":versions}))
}
#[path = "vendor_balance.rs"]
pub mod balances;

/// The channel screen only needs catalog metadata and balance snapshots. Do not return
/// API keys, upstream lists, extension settings, or sample bodies here.
pub fn channel_overview(db: &Store) -> Result<V> {
    let labels = db.setting(LABELS)?;
    let rows = db.all(
        "SELECT c.id, i.checked, i.minutes, i.due, i.latency, i.error, i.failures,
                i.items, i.added, i.removed
           FROM channels c LEFT JOIN inventory i ON c.id=i.channel
          WHERE NOT c.archived ORDER BY c.id",
        [],
    )?;
    let mut channels = json!({});
    let mut active_labels = json!({});
    for mut row in rows {
        let id = row["id"].as_str().ok_or_else(Error::internal)?.to_string();
        if let Some(label) = labels[&id].as_str() {
            active_labels[&id] = json!(label);
        }
        if !row["checked"].is_null() || !row["minutes"].is_null() {
            row.as_object_mut()
                .ok_or_else(Error::internal)?
                .remove("id");
            channels[&id] = row;
        }
    }
    Ok(json!({"labels":active_labels,"inventory":channels,"balances":balances::summary(db)?}))
}
fn exact(v: &V, keys: &[&str]) -> Result<()> {
    if v.as_object()
        .is_none_or(|map| map.keys().any(|k| !keys.contains(&k.as_str())))
    {
        return Err(Error::invalid("配置包含未支持的字段"));
    }
    Ok(())
}
fn decimal(v: &V, lower: f64, upper: f64) -> Result<f64> {
    v.as_f64()
        .filter(|x| x.is_finite() && (*x >= lower && *x <= upper))
        .ok_or_else(|| Error::invalid(format!("数值需要在 {lower} 到 {upper} 之间")))
}
fn normalize(db: &Store, v: &V) -> Result<V> {
    let rows = v
        .as_array()
        .filter(|a| a.len() <= LIMIT)
        .ok_or_else(|| Error::invalid("最多支持 32 条请求规则"))?;
    let mut names = HashSet::new();
    let mut models = HashSet::new();
    let mut projects = HashSet::new();
    let mut list = vec![];
    for r in rows {
        exact(
            r,
            &[
                "name",
                "enabled",
                "kind",
                "value",
                "projects",
                "models",
                "endpoints",
                "package",
            ],
        )?;
        let name = clean(text(r, "name", 36)?, 36)?;
        if !names.insert(name) {
            return Err(Error::invalid("请求规则名称不能重复"));
        }
        let kind = choice(text(r, "kind", 32)?, KINDS)?;
        let value = match kind {
            "temperature" | "temperatureLimit" => json!(decimal(&r["value"], 0., 2.)?),
            "topP" => json!(decimal(&r["value"], 0.001, 1.)?),
            "outputLimit" => json!(number(r, "value", 0, 1, 1_000_000)?),
            "messageLimit" => json!(number(r, "value", 0, 1, 4096)?),
            _ if r["value"].is_null() => V::Null,
            _ => return Err(Error::invalid("开关规则不支持参数值")),
        };
        let allowed_projects = strings(&r["projects"], 32)?;
        let allowed_models = strings(&r["models"], 32)?;
        let endpoints = strings(&r["endpoints"], ENDPOINTS.len())?;
        for e in &endpoints {
            choice(e, ENDPOINTS)?;
            if (matches!(
                kind,
                "temperature" | "topP" | "temperatureLimit" | "outputLimit"
            ) && (count_endpoint(e) || e == "compactResponses"))
                || (kind == "messageLimit" && e == "completion")
            {
                return Err(Error::invalid("此规则不适用于所选接口"));
            }
        }
        if kind == "temperature"
            && value.as_f64().is_some_and(|v| v > 1.)
            && (endpoints.is_empty() || endpoints.iter().any(|e| e == "messages"))
        {
            return Err(Error::invalid(
                "Messages 默认温度最多为 1，请降低温度或缩小接口范围",
            ));
        }
        for p in &allowed_projects {
            if projects.insert(p.clone()) && !db.exists("SELECT 1 FROM projects WHERE id=?", [p])? {
                return Err(Error::invalid("项目不存在，请重新选择"));
            }
        }
        for m in &allowed_models {
            if models.insert(m.clone())
                && !db.exists("SELECT 1 FROM models WHERE name=? AND archived=0 AND kind IN ('chat','responses','completion')", [m])?
            {
                return Err(Error::invalid("请选择未归档的文本生成模型"));
            }
        }
        let mut rule = json!({
            "name":name,"kind":kind,"enabled":flag(r,"enabled",true)?,"value":value,
            "projects":allowed_projects,"models":allowed_models,"endpoints":endpoints
        });
        if let Some(package) = r.get("package") {
            if allowed_projects.len() != 1 {
                return Err(Error::invalid("规则包只可作用于一个项目，请先解除关联"));
            }
            rule["package"] = packs::metadata(package)?;
        }
        list.push(rule);
    }
    let value = json!(list);
    if value.to_string().len() > 32_768 {
        return Err(Error::invalid("配置过大，请精简规则范围"));
    }
    Ok(value)
}

// Return actionable overlaps only. Empty scope lists are wildcards and all
// dimensions must intersect for a pair of rules to interact.
fn overlaps(a: &V, b: &V) -> bool {
    ["projects", "models", "endpoints"].into_iter().all(|key| {
        let (Some(left), Some(right)) = (a[key].as_array(), b[key].as_array()) else {
            return false;
        };
        left.is_empty() || right.is_empty() || left.iter().any(|v| right.contains(v))
    })
}
fn covers(a: &V, b: &V) -> bool {
    ["projects", "models", "endpoints"].into_iter().all(|key| {
        let (Some(left), Some(right)) = (a[key].as_array(), b[key].as_array()) else {
            return false;
        };
        left.is_empty() || !right.is_empty() && right.iter().all(|v| left.contains(v))
    })
}
fn diagnostics(rows: &V) -> Vec<V> {
    let rules = rows
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["enabled"] == true)
        .collect::<Vec<_>>();
    let mut out = vec![];
    for (index, r) in rules.iter().enumerate() {
        if !matches!(r["kind"].as_str(), Some("temperature" | "topP")) {
            continue;
        }
        if let Some(prior) = rules[..index]
            .iter()
            .find(|p| p["kind"] == r["kind"] && covers(p, r))
        {
            out.push(json!({"type":"shadowed","rule":r["name"],"other":prior["name"]}));
            continue;
        }
        if r["kind"] == "temperature"
            && let Some(cap) = rules.iter().find(|p| {
                p["kind"] == "temperatureLimit"
                    && overlaps(p, r)
                    && p["value"].as_f64() < r["value"].as_f64()
            })
        {
            out.push(json!({"type":"threshold","rule":r["name"],"other":cap["name"]}));
        }
    }
    out
}

fn count_endpoint(endpoint: &str) -> bool {
    matches!(
        endpoint,
        "countMessages" | "countResponses" | "countGenerate"
    )
}
fn matches(rule: &V, project: &str, input: &Input) -> bool {
    if rule["enabled"] != true
        || !access::includes(&rule["projects"], project)
        || !access::includes(&rule["models"], &input.alias)
        || !access::includes(&rule["endpoints"], &input.endpoint)
    {
        return false;
    }
    match rule["kind"].as_str() {
        Some("temperature" | "topP" | "temperatureLimit" | "outputLimit") => {
            !input.counting && input.endpoint != "compactResponses"
        }
        Some("messageLimit") => input.endpoint != "completion",
        _ => true,
    }
}
fn denied(message: &'static str) -> Error {
    Error::new(403, "request_rule", message)
}
fn messages(ep: &str, b: &V) -> usize {
    let v = match ep {
        "generate" | "countGenerate" if b["contents"].is_null() => {
            &b["generateContentRequest"]["contents"]
        }
        "generate" | "countGenerate" => &b["contents"],
        "responses" | "countResponses" | "compactResponses" => &b["input"],
        _ => &b["messages"],
    };
    v.as_array()
        .map_or_else(|| usize::from(!v.is_null()), Vec::len)
}
fn requested(ep: &str, b: &V, model: &V) -> i64 {
    let n = match ep {
        "generate" => b["generationConfig"]["maxOutputTokens"].as_i64(),
        "responses" => b["max_output_tokens"].as_i64(),
        "completion" => b["max_tokens"].as_i64(),
        _ => b["max_completion_tokens"]
            .as_i64()
            .or(b["max_tokens"].as_i64()),
    };
    n.or(model["maxOutput"].as_i64()).unwrap_or_default()
}
fn structured_media(body: &V) -> bool {
    match body {
        V::Object(o) => {
            matches!(
                body["type"].as_str(),
                Some(
                    "image"
                        | "image_url"
                        | "input_file"
                        | "input_audio"
                        | "input_image"
                        | "document"
                        | "video_url"
                        | "file"
                        | "item_reference"
                )
            ) || o.iter().any(|(k, v)| {
                (!v.is_null()
                    && matches!(
                        k.as_str(),
                        "image_url"
                            | "imageUrl"
                            | "audio"
                            | "input_audio"
                            | "inline_data"
                            | "inlineData"
                            | "fileData"
                            | "file_data"
                            | "file_id"
                            | "file_url"
                            | "fileUrl"
                            | "media"
                            | "image"
                            | "previous_response_id"
                            | "attachment"
                            | "attachments"
                            | "audio_url"
                            | "video_url"
                            | "cachedContent"
                            | "cached_content"
                    ))
                    || (!matches!(
                        k.as_str(),
                        "parameters" | "schema" | "responseSchema" | "metadata" | "input_schema"
                    ) && structured_media(v))
            })
        }
        V::Array(items) => items.iter().any(structured_media),
        _ => false,
    }
}

// Match tool history in addition to the model capability detector. Legacy
// function roles, nested Gemini counting requests and Responses built-in tool
// items do not all advertise a top-level "tools" array.
fn tool_history(b: &V) -> bool {
    match b {
        V::Array(items) => items.iter().any(tool_history),
        V::Object(map) => {
            b["role"] == "function"
                || b["type"].as_str().is_some_and(|t| {
                    t.ends_with("_call")
                        || t.ends_with("_call_output")
                        || matches!(
                            t,
                            "server_tool_use"
                                | "custom_tool_call_output"
                                | "mcp_list_tools"
                                | "mcp_approval_response"
                                | "mcp_approval_request"
                        )
                })
                || map.iter().any(|(k, v)| match k.as_str() {
                    "parameters" | "schema" | "responseSchema" | "metadata" | "input_schema" => {
                        false
                    }
                    "tools" | "functions" | "tool_calls" => {
                        !v.is_null() && v.as_array().is_none_or(|a| !a.is_empty())
                    }
                    "tool_choice" | "function_call" => !v.is_null() && v != "none",
                    "tool_config" | "function_response" | "toolConfig" => !v.is_null(),
                    _ => tool_history(v),
                })
        }
        _ => false,
    }
}

// Defaults are evaluated before constraints so moving a rule never bypasses a limit.
// The first matching default for the same field wins. Explicit client settings win.
fn evaluate(
    project: &str,
    input: &mut Input,
    model: &V,
    live: &V,
    mut failed: Option<&mut V>,
) -> Result<V> {
    let details = failed.is_some();
    let rules = live["rules"].as_array().ok_or_else(Error::internal)?;
    let mut fields = vec![];
    let mut matched = 0;
    let mut skipped = vec![];
    let mut steps = vec![];
    let mut inspected_tools = None;
    let mut inspected_media = None;
    let mut inspected_secrets = false;
    let mut inspected_history = false;
    let ep = input.endpoint.clone();
    let google = ep == "generate";
    for stage in [true, false] {
        for row in rules {
            let kind = row["kind"].as_str().ok_or_else(Error::internal)?;
            if stage != matches!(kind, "temperature" | "topP") {
                continue;
            }
            if !matches(row, project, input) {
                if details {
                    skipped.push(&row["name"])
                }
                continue;
            }
            matched += 1;
            if let Some(out) = failed.as_deref_mut() {
                *out = row["name"].clone();
            }
            if google
                && matches!(
                    kind,
                    "temperature" | "topP" | "outputLimit" | "temperatureLimit"
                )
                && (!input.body["generation_config"].is_null()
                    || !input.body["generationConfig"]["top_p"].is_null()
                    || !input.body["generationConfig"]["max_output_tokens"].is_null())
            {
                return Err(Error::invalid(
                    "Gemini 请使用 generationConfig、topP、maxOutputTokens 字段",
                ));
            }
            let val = &row["value"];
            let mut effect = "pass";
            match kind {
                "temperature" | "topP" => {
                    let field = if kind == "temperature" {
                        "temperature"
                    } else if google {
                        "topP"
                    } else {
                        "top_p"
                    };
                    let b = &mut input.body;
                    if google
                        && !b["generationConfig"].is_null()
                        && !b["generationConfig"].is_object()
                    {
                        return Err(Error::invalid("无效的 generationConfig"));
                    }
                    let params = if google {
                        &mut b["generationConfig"]
                    } else {
                        b
                    };
                    let other = if field == "temperature" {
                        "top_p"
                    } else {
                        "temperature"
                    };
                    if !params[field].is_null() || ep == "messages" && !params[other].is_null() {
                        effect = "kept"
                    } else {
                        if ep == "messages"
                            && field == "temperature"
                            && val.as_f64().is_some_and(|v| v > 1.)
                        {
                            return Err(denied("Messages 默认温度不能超过 1，请联系管理员"));
                        }
                        params[field] = val.clone();
                        fields.push(field);
                        effect = "set";
                    }
                }
                "temperatureLimit" => {
                    let b = &input.body;
                    let t = if google {
                        &b["generationConfig"]["temperature"]
                    } else {
                        &b["temperature"]
                    };
                    if !t.is_null()
                        && decimal(t, 0., 2.)? > val.as_f64().ok_or_else(Error::internal)?
                    {
                        return Err(denied("温度超过允许范围，请调低 temperature"));
                    }
                }
                "outputLimit" => {
                    if requested(&ep, &input.body, model)
                        > val.as_i64().ok_or_else(Error::internal)?
                    {
                        return Err(denied("请显式设置更小的输出上限"));
                    }
                }
                "messageLimit" => {
                    if messages(&ep, &input.body)
                        > val.as_u64().ok_or_else(Error::internal)? as usize
                    {
                        return Err(denied("单次提交的消息过多，请缩短对话上下文"));
                    }
                }
                "noTools" => {
                    if *inspected_tools.get_or_insert_with(|| {
                        input.required().contains(&"tools") || tool_history(&input.body)
                    }) {
                        return Err(denied("该请求不允许使用工具或工具记录"));
                    }
                }
                "textOnly" => {
                    if *inspected_media.get_or_insert_with(|| {
                        !input.files.is_empty() || structured_media(&input.body)
                    }) {
                        return Err(denied("只允许文本输入，请移除图片、音频和附件"));
                    }
                }
                "stateless" => {
                    if !inspected_history {
                        let stateless = json!({"stateless":true});
                        protect::apply(&stateless, &ep, &mut input.body)?;
                        if let Some(inner) = input.body.get_mut("generateContentRequest") {
                            protect::apply(&stateless, &ep, inner)?;
                        }
                        inspected_history = true;
                    }
                }
                "secrets" => {
                    if !inspected_secrets {
                        protect::apply(&json!({"secrets":"block"}), &ep, &mut input.body)?;
                        inspected_secrets = true;
                    }
                }
                _ => return Err(Error::internal()),
            }
            if details {
                steps.push(json!({"name":row["name"],"kind":kind,"effect":effect}));
            }
        }
    }
    if let Some(out) = failed {
        *out = V::Null;
    }
    let mut out = json!({"version":live["version"],"matched":matched,"fields":fields});
    if inspected_history {
        out["stateless"] = json!(true);
    }
    if details {
        out["steps"] = json!(steps);
        out["skipped"] = json!(skipped);
    }
    Ok(out)
}

pub fn apply(db: &Store, project: &str, request: &mut Input, model: &V) -> Result<V> {
    if !ENDPOINTS.contains(&request.endpoint.as_str()) {
        return Ok(V::Null);
    }
    let live = db.setting(LIVE)?;
    if live.is_null() {
        return Ok(V::Null);
    }
    evaluate(project, request, model, &live, None)
}

fn sample(db: &Store, live: &V, d: &V) -> Result<V> {
    if d.is_null() {
        return Ok(V::Null);
    }
    exact(d, &["project", "model", "endpoint", "body"])?;
    let project = text(d, "project", 96)?;
    if !db.exists("SELECT 1 FROM projects WHERE id=?", [project])? {
        return Err(Error::invalid("预演项目不存在"));
    }
    let alias = text(d, "model", 160)?;
    let mut model = catalog::get(db, alias)?;
    let endpoint = choice(text(d, "endpoint", 32)?, ENDPOINTS)?;
    let body = &d["body"];
    if !body.is_object() || body.to_string().len() > 65536 {
        return Err(Error::invalid("样例须为不超过 64 KiB 的 JSON 对象"));
    }
    if body.get("model").is_some_and(|v| v != alias) {
        return Err(Error::invalid("样例的 model 与所选模型不一致"));
    }
    let rules = access::rules(db, project)?;
    let mut req = Input {
        endpoint: endpoint.into(),
        alias: alias.into(),
        body: body.clone(),
        stream: flag(body, "stream", false)?,
        files: vec![],
        counting: count_endpoint(endpoint),
        input: 0,
        output: 0,
        chain: Chain::default(),
        vector: 0,
    };
    let mut failed = V::Null;
    let mut trial = || -> Result<V> {
        if model["enabled"] != true {
            return Err(Error::invalid("此模型已停用"));
        }
        if !access::includes(&rules["models"], alias) {
            return Err(Error::forbidden());
        }
        let trace = evaluate(project, &mut req, &model, live, Some(&mut failed))?;
        let protected = protect::apply(&rules["protection"], endpoint, &mut req.body)?;
        req.prepare(&mut model)?;
        Ok(json!({"ok":true,"trace":trace,"output":req.output,"redactions":protected}))
    };
    Ok(trial()
        .unwrap_or_else(|e| json!({"ok":false,"code":e.code,"message":e.message,"rule":failed})))
}
pub fn write(db: &Store, actor: &str, path: &str, d: &V) -> Result<V> {
    if path == "extensions/packages/preview" {
        return packs::prepare(db, d);
    }
    if path.starts_with("extensions/channels/") {
        return channel_change(db, actor, path, d);
    }
    if path == "extensions/preview" {
        exact(d, &["version", "rules", "target", "sample"])?;
    } else {
        exact(d, &["version", "rules", "target", "reason", "review"])?;
    }
    let live = current(db)?;
    catalog::revision(&live, d)?;
    let version = live["version"].as_i64().ok_or_else(Error::internal)?;
    let mut old = history(db)?;
    let target = d.get("target");
    let draft = if let Some(n) = target {
        if !n.is_i64() || !d["rules"].is_null() {
            return Err(Error::invalid("请选择历史版本或提供规则，不能同时使用"));
        }
        &old.iter()
            .find(|v| v["version"] == *n)
            .ok_or_else(Error::conflict)?["rules"]
    } else {
        &d["rules"]
    };
    let rules = normalize(db, draft)?;
    let stamp = sha(&json!([version, target, rules]).to_string());
    if path == "extensions/preview" {
        let next = json!({"version":version+1,"rules":rules});
        let trial = sample(db, &next, &d["sample"])?;
        let baseline = if next["rules"] == live["rules"] {
            trial.clone()
        } else {
            sample(db, &live, &d["sample"])?
        };
        return Ok(json!({
            "review":stamp,
            "rules":rules,
            "changed":rules!=live["rules"],
            "sample":trial,
            "baseline":baseline,
            "notices":diagnostics(&rules),
        }));
    }
    if !matches!(path, "extensions/publish" | "extensions/rollback") {
        return Err(Error::missing());
    }
    if (path == "extensions/rollback") != target.is_some()
        || d["review"] != stamp
        || rules == live["rules"]
    {
        return Err(Error::conflict());
    }
    let reason = clean(text(d, "reason", 120)?, 120)?;
    let next = json!({"version":version+1,"rules":rules,"at":now(),"actor":actor,"reason":reason,"from":target});
    old.insert(0, live);
    old.truncate(10);
    db.set(HISTORY, &json!(old))?;
    db.set(LIVE, &next)?;
    let enabled = rules
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .filter(|r| r["enabled"] == true)
        .count();
    db.audit(
        actor,
        if target.is_some() {
            "extensions.rollback"
        } else {
            "extensions.publish"
        },
        "requests",
        json!({"version":version+1,"enabled":enabled,"reason":reason,"from":target}),
    )?;
    Ok(next)
}
#[path = "extensions_channels.rs"]
mod channels;
use channels::channel_change;

/// The single-channel editor reuses the same preview as a maintenance batch.
/// Recalculate before the update, still inside the write transaction.
pub fn confirm_pause(db: &Store, id: &str, d: &V) -> Result<()> {
    let plan = json!({"action":"pause","items":[{"id":id,"version":d["version"]}]});
    let status = channel_change(db, "", "extensions/channels/preview", &plan)?;
    if status["review"] != d["pauseReview"] {
        return Err(Error::conflict());
    }
    if status["impact"]["needsConfirmation"] == true && !flag(d, "confirmImpact", false)? {
        return Err(Error::invalid("此变更影响可用线路，请先确认影响范围"));
    }
    Ok(())
}
