use crate::{
    crypto::id,
    db::{Store, now},
    error::{Error, Result, choice, flag, number, text},
    money::{self, Usage, invoice, price, selection},
    network::Network,
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::{HashMap, HashSet};

const MODEL_SELECT: &str = "SELECT m.name,m.kind,m.policy,m.attempts,m.maxOutput,m.lanes AS 'lanes:json',m.enabled AS 'enabled:bool',m.version,m.created,m.tuning AS 'tuning:json',p.id AS priceId,p.rate AS 'rate:json' FROM models m JOIN prices p ON p.id=(SELECT id FROM prices WHERE model=m.name ORDER BY id DESC LIMIT 1) WHERE m.archived=0";
pub const POLICIES: [&str; 8] = [
    "adaptive",
    "latency",
    "throughput",
    "economy",
    "balanced",
    "weighted",
    "cost",
    "sticky",
];
pub fn revision(old: &V, d: &V) -> Result<()> {
    let expected = old["version"].as_i64().unwrap_or(0);
    if number(d, "version", 0, 0, i64::MAX)? != expected {
        return Err(Error::conflict());
    }
    Ok(())
}
/// Decode exactly one path segment including an encoded namespace. Unlike
/// query parameters, a literal plus in a model path denotes a plus.
pub fn path_model(raw: &str) -> Result<String> {
    if raw.contains('&') || raw.len() > 480 {
        return Err(Error::invalid("模型地址无效"));
    }
    let encoded = raw.replace('+', "%2B");
    let pair = format!("name={encoded}");
    let name = url::form_urlencoded::parse(pair.as_bytes())
        .next()
        .ok_or_else(Error::missing)?
        .1
        .into_owned();
    model_name(&name)?;
    Ok(name)
}
pub fn model_name(s: &str) -> Result<&str> {
    if s.is_empty()
        || s.len() > 160
        || s.starts_with('/')
        || s.contains("..")
        || s.contains("//")
        || !s
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-:/+@".contains(&c))
    {
        return Err(Error::invalid("模型标识请使用英文、数字或常用分隔符"));
    }
    Ok(s)
}
pub fn get(db: &Store, name: &str) -> Result<V> {
    db.find(&format!("{MODEL_SELECT} AND m.name=?"), [name])?
        .ok_or_else(|| Error::new(404, "model_not_found", "模型不可用"))
}
pub fn models(db: &Store) -> Result<Vec<V>> {
    db.all(&format!("{MODEL_SELECT} ORDER BY name"), [])
}
pub fn preferences(m: &V) -> Vec<&'static str> {
    if m["tuning"]["allowPreference"] != true
        || !POLICIES[..4].contains(&m["policy"].as_str().unwrap_or(""))
    {
        return vec![];
    }
    let has_cost = m["lanes"]
        .as_array()
        .is_some_and(|a| a.iter().all(|l| l["weight"] == 0 || !l["cost"].is_null()));
    POLICIES[..if has_cost { 4 } else { 3 }]
        .iter()
        .copied()
        .filter(|p| m["kind"] != "realtime" || *p != "throughput")
        .collect()
}
pub fn live_channels(db: &Store) -> Result<HashMap<String, String>> {
    Ok(db
        .all(
            "SELECT id,provider FROM channels WHERE enabled AND archived=0 AND length(secret)>0",
            [],
        )?
        .into_iter()
        .filter_map(|v| {
            Some((
                v["id"].as_str()?.to_owned(),
                v["provider"].as_str()?.to_owned(),
            ))
        })
        .collect())
}
/// A public summary must never contain upstream names, costs or channel IDs.
pub fn public_model(m: &V, live: &HashMap<String, String>, allowed: &V) -> V {
    let lanes = m["lanes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|l| {
            let id = l["channel"].as_str().unwrap_or_default();
            l["weight"] != 0 && live.contains_key(id) && crate::access::includes(allowed, id)
        })
        .collect::<Vec<_>>();
    let has = |provider: &str| {
        lanes.iter().any(|l| {
            live.get(l["channel"].as_str().unwrap_or_default())
                .is_some_and(|p| p == provider)
        })
    };
    let mut endpoints = vec![];
    if !lanes.is_empty() {
        let kind = m["kind"].as_str().unwrap_or_default();
        endpoints.push(kind);
        let count = m["tuning"]["allowCount"] == true;
        match kind {
            "chat" => {
                if has("openai") {
                    endpoints.push("responses")
                }
                if has("anthropic")
                    || lanes
                        .iter()
                        .any(|l| l["constraints"]["messagesViaChat"] == true)
                {
                    endpoints.push("messages")
                }
                if has("gemini") {
                    endpoints.push("generate")
                }
                if count && has("anthropic") {
                    endpoints.push("countMessages")
                }
                if count && has("gemini") {
                    endpoints.push("countGenerate")
                }
            }
            "embedding" if has("gemini") => {
                endpoints.extend(["embedContent", "batchEmbedContents"])
            }
            _ => {}
        }
        if matches!(kind, "chat" | "responses")
            && lanes.iter().any(|l| {
                live.get(l["channel"].as_str().unwrap_or_default())
                    .is_some_and(|p| p == "openai")
                    && l["dialect"] != "chat"
            })
        {
            if count {
                endpoints.push("countResponses")
            }
            if m["tuning"]["allowCompact"] == true {
                endpoints.push("compactResponses")
            }
        }
    }
    let context = lanes
        .iter()
        .map(|l| l["constraints"]["context"].as_i64().unwrap_or(0))
        .collect::<Vec<_>>();
    let max_context = context.iter().max().filter(|_| !context.contains(&0));
    let prefs = if lanes.len() > 1 {
        preferences(m)
    } else {
        vec![]
    };
    let output = m["maxOutput"].as_i64().unwrap_or(0);
    let max_output = lanes
        .iter()
        .map(|l| {
            l["constraints"]["output"]
                .as_i64()
                .filter(|v| *v > 0)
                .unwrap_or(output)
        })
        .max()
        .unwrap_or(output)
        .min(output);
    // A flag is blocked if every active route available in this scope excludes it.
    // Absence of an exclusion is not proof of upstream support.
    let blocked = ["stream", "vision", "tools", "structured", "audio"]
        .into_iter()
        .filter(|cap| {
            lanes.iter().all(|lane| {
                lane["constraints"]["exclude"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|k| k == cap))
            })
        })
        .collect::<Vec<_>>();
    json!({"endpoints":endpoints,"blocked":blocked,"name":m["name"],"kind":m["kind"],"enabled":m["enabled"],"available":!lanes.is_empty(),"rate":m["rate"],"priceId":m["priceId"],"maxOutput":max_output,"contextLimit":max_context,"routingPreferences":prefs,"nativeCount":m["tuning"]["allowCount"]==true})
}
pub fn channels(db: &Store) -> Result<Vec<V>> {
    db.all("SELECT id,name,provider,url,enabled AS 'enabled:bool',timeout,parallel,version,created,limits AS 'limits:json',length(secret)>0 AS 'configured:bool' FROM channels WHERE archived=0 ORDER BY created DESC",[])
}
pub fn save_channel(
    db: &Store,
    net: &Network,
    actor: &str,
    cid: Option<&str>,
    data: &V,
) -> Result<V> {
    let old = match cid {
        Some(i) => db.one(
            "SELECT *,limits AS 'limits:json' FROM channels WHERE id=? AND archived=0",
            [i],
        )?,
        None => V::Null,
    };
    revision(&old, data)?;
    let channel = cid.map(str::to_owned).unwrap_or_else(|| id("ch"));
    let name = text(data, "name", 96)?;
    let url = net.normalize(text(data, "url", 500)?)?;
    let provider = choice(
        text(data, "provider", 20)?,
        &["openai", "anthropic", "gemini"],
    )?;
    let timeout = number(data, "timeout", 90, 2, 600)?;
    let parallel = number(data, "parallel", 32, 1, 512)?;
    let enabled = flag(data, "enabled", true)?;
    if cid.is_some() && !enabled && data.get("pauseReview").is_some() {
        crate::extensions::confirm_pause(db, &channel, data)?;
    }
    let cap = data.get("limits").unwrap_or(&old["limits"]);
    let mut limits =
        json!({"rpm":number(cap,"rpm",0,0,1_000_000)?,"tpm":number(cap,"tpm",0,0,1_000_000_000)?});
    // The transport is separate from the wire protocol. Existing channels
    // have an empty profile and keep their original authentication behavior.
    let old_profile = old["limits"]["profile"].as_str().unwrap_or_default();
    let profile = match cap.get("profile") {
        None => old_profile,
        Some(v) => v
            .as_str()
            .ok_or_else(|| Error::invalid("渠道接入方式无效"))?,
    };
    let old_project = old["limits"]["quotaProject"].as_str().unwrap_or_default();
    let quota_project = match cap.get("quotaProject") {
        None if old_profile == profile => old_project,
        None => "",
        Some(v) => v
            .as_str()
            .ok_or_else(|| Error::invalid("上游配额项目无效"))?,
    };
    crate::adapter::endpoint::Endpoint::bind(net, provider, &url, profile, quota_project)?;
    if crate::adapter::endpoint::app(profile) && limits["tpm"].as_i64().unwrap_or(0) > 0 {
        return Err(Error::invalid(
            "应用渠道的用量由应用控制，请使用并发或每分钟请求数限制",
        ));
    }
    if !profile.is_empty() {
        limits["profile"] = json!(profile);
    }
    if !quota_project.is_empty() {
        limits["quotaProject"] = json!(quota_project);
    }
    let changed_profile = old_profile != profile;
    let same_auth_family = matches!(old_profile, "azure" | "azure-entra")
        && matches!(profile, "azure" | "azure-entra")
        || crate::adapter::endpoint::vertex(old_profile)
            && crate::adapter::endpoint::vertex(profile);
    if cid.is_some()
        && (old["provider"] != provider || changed_profile && !same_auth_family)
        && linked(db, &channel)?
    {
        return Err(Error::invalid("请先移除关联线路，再更改上游协议或接入方式"));
    }
    let no_key = flag(data, "noKey", false)?;
    if cid.is_some() && (no_key || !crate::search_tools::official(&url) || !profile.is_empty() || !quota_project.is_empty())
        && db.exists("SELECT 1 FROM models m,json_each(m.lanes) j WHERE m.archived=0 AND m.kind IN ('toolsSearch','toolsFetch') AND json_extract(j.value,'$.channel')=?", [&channel])? {
        return Err(Error::invalid("请先移除独立工具线路，再关闭认证或更换官方地址"));
    }
    if cid.is_some() && (no_key || limits["tpm"].as_i64().unwrap_or_default()>0)
        && db.exists("SELECT 1 FROM models m,json_each(m.lanes) j WHERE m.archived=0 AND m.kind='realtime' AND json_extract(j.value,'$.channel')=?", [&channel])? {
        return Err(Error::invalid("实时会话需要带密钥、未设置 TPM 的专用渠道"));
    }
    let supplied = data["apiKey"].as_str().is_some_and(|v| !v.is_empty());
    let reuse = old["url"] == url
        && old["provider"] == provider
        && !changed_profile
        && old_project == quota_project;
    if profile == "ollama" {
        if supplied || (!no_key && !reuse) {
            return Err(Error::invalid(
                "本地 Ollama 需要明确选择无需认证，且不得填写上游凭据",
            ));
        }
    } else if !profile.is_empty() && no_key {
        return Err(Error::invalid("此接入方式不能关闭认证"));
    }
    let secret = if no_key || data["apiKey"].as_str().is_some_and(|k| !k.is_empty()) {
        let raw = if no_key {
            ""
        } else if profile == "vertex-sa" {
            data["apiKey"].as_str().unwrap_or_default().trim()
        } else {
            text(data, "apiKey", 8192)?
        };
        crate::adapter::endpoint::validate_key(profile, raw)?;
        db.vault.seal(raw, &channel)?
    } else if reuse && old["secret"].as_str().is_some_and(|s| !s.is_empty()) {
        old["secret"].as_str().unwrap().to_owned()
    } else {
        return Err(Error::new(
            400,
            "credential_required",
            "新建或更改地址时请填写密钥，或选择无需认证",
        ));
    };
    db.execute("INSERT INTO channels(id,name,provider,url,secret,enabled,timeout,parallel,version,created,limits) VALUES(?,?,?,?,?,?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,provider=excluded.provider,url=excluded.url,secret=excluded.secret,enabled=excluded.enabled,timeout=excluded.timeout,parallel=excluded.parallel,version=channels.version+1,limits=excluded.limits",
        params![channel,name,provider,url,secret,enabled,timeout,parallel,now(),limits.to_string()])?;
    if cid.is_some() && (old["secret"] != secret || !reuse) {
        db.execute("DELETE FROM inventory WHERE channel=?", [&channel])?;
        db.set(
            &format!("channel_epoch:{channel}"),
            &json!(old["version"].as_i64().unwrap_or(0) + 1),
        )?;
        db.execute("DELETE FROM response_links WHERE channel=?", [&channel])?;
    }
    db.audit(
        actor,
        if cid.is_some() {
            "channel.update"
        } else {
            "channel.create"
        },
        &channel,
        json!({"name":name,"provider":provider,"profile":profile,"enabled":enabled}),
    )?;
    Ok(json!({"id":channel,"version":old["version"].as_i64().unwrap_or(0)+1}))
}
fn linked(db: &Store, cid: &str) -> Result<bool> {
    db.exists("SELECT 1 FROM models m,json_each(m.lanes) j WHERE m.archived=0 AND json_extract(j.value,'$.channel')=?",[cid])
}
pub fn archive_channel(db: &Store, actor: &str, cid: &str, d: &V) -> Result<V> {
    let old = db.one(
        "SELECT version FROM channels WHERE id=? AND archived=0",
        [cid],
    )?;
    revision(&old, d)?;
    if linked(db, cid)? {
        return Err(Error::invalid("该渠道仍被模型引用，请先移除相关线路"));
    }
    db.execute(
        "UPDATE channels SET archived=1,enabled=0,secret='',version=version+1 WHERE id=?",
        [cid],
    )?;
    db.audit(actor, "channel.archive", cid, json!({}))?;
    Ok(json!({"ok":true}))
}
pub fn tuning(v: &V) -> Result<V> {
    let mut out = if v.is_object() { v.clone() } else { json!({}) };
    for (k, min, max) in [
        ("maxLatency", 0, 600000),
        ("minSpeed", 0, 1000000),
        ("maxError", 0, 100),
        ("minSamples", 1, 40),
        ("continuationHours", 0, 720),
        ("context", 0, 100_000_000),
        ("vectorSize", 0, 131072),
        ("firstContentMs", 0, 120000),
        ("window", 60, 86400),
        ("explore", 0, 25),
        ("sessionMinutes", 0, 120),
        ("sessionSlack", 0, 50),
    ] {
        if out.get(k).is_some() && !out[k].is_null() {
            number(&out, k, 0, min, max)?;
        }
    }
    if let Some(fallback) = out.get("fallback") {
        choice(fallback.as_str().unwrap_or_default(), &["strict", "best"])?;
    }
    if let Some(v) = out.get("emptyReply") {
        choice(v.as_str().unwrap_or_default(), &["stop", "retry"])?;
    }
    flag(&out, "allowCount", false)?;
    flag(&out, "allowCompact", false)?;
    flag(&out, "learnOutput", false)?;
    if out.to_string().len() > 4096 {
        return Err(Error::invalid("模型配置过长"));
    }
    out["allowPreference"] = json!(flag(&out, "allowPreference", false)?);
    Ok(out)
}
fn constraints(lane: &V) -> Result<V> {
    let limits = &lane["constraints"];
    if limits.is_null() {
        return Ok(json!({}));
    }
    if !limits.is_object() {
        return Err(Error::invalid("无效的线路能力配置"));
    }
    let mut clean = limits.clone();
    for k in ["context", "output"] {
        if !limits[k].is_null() {
            clean[k] = json!(number(limits, k, 0, 0, 100_000_000)?)
        }
    }
    let exclude = crate::error::strings(&limits["exclude"], 12)?;
    for cap in &exclude {
        choice(cap, &["stream", "tools", "structured", "vision", "audio"])?;
    }
    if !exclude.is_empty() {
        clean["exclude"] = json!(exclude)
    }
    if clean.to_string().len() > 1024 {
        return Err(Error::invalid("线路能力配置过长"));
    }
    Ok(clean)
}
fn normalize(db: &Store, raw: &V, old: &V) -> Result<V> {
    let name = model_name(text(raw, "name", 160)?)?;
    let kind = choice(
        raw["kind"].as_str().unwrap_or("chat"),
        &[
            "chat",
            "responses",
            "embedding",
            "completion",
            "image",
            "imageEdit",
            "moderation",
            "speech",
            "rerank",
            "transcription",
            "translation",
            "video",
            "mj",
            "realtime",
            "toolsSearch",
            "toolsFetch",
        ],
    )?;
    let policy = choice(raw["policy"].as_str().unwrap_or("adaptive"), &POLICIES)?;
    if kind == "realtime" && policy == "throughput" {
        return Err(Error::invalid("实时会话不支持按文本生成速率选路"));
    }
    let enabled = flag(raw, "enabled", true)?;
    let rate = price(&raw["rate"])?;
    crate::search_tools::validate_model(kind, name, &rate)?;
    crate::media::validate(&rate, kind)?;
    if kind == "realtime"
        && (!rate["batch"].is_null()
            || !rate["serviceBps"].is_null()
            || !rate["fees"]["toolLimit"].is_null())
    {
        return Err(Error::invalid("实时会话不能设置批处理、服务档或工具价格"));
    }
    let flat = !matches!(kind, "chat" | "responses" | "embedding" | "completion");
    if flat && rate["mode"] == "tokens" {
        return Err(Error::invalid("该协议请使用按次或按规格计价"));
    }
    if rate["mode"] == "variants"
        && !(rate["unit"] == "image" && matches!(kind, "image" | "imageEdit")
            || rate["unit"] == "second" && kind == "video")
    {
        return Err(Error::invalid("规格和模型类型不匹配"));
    }
    let mut lanes = Vec::new();
    let mut seen = HashSet::new();
    for lane in raw["lanes"]
        .as_array()
        .filter(|x| x.len() <= 32)
        .ok_or_else(|| Error::invalid("单个模型最多 32 条线路"))?
    {
        let ch = text(lane, "channel", 128)?;
        if !seen.insert(ch) {
            return Err(Error::invalid("同一模型请勿重复添加渠道"));
        }
        let (provider,profile):(String,String) = db.query_row(
            "SELECT provider,coalesce(json_extract(limits,'$.profile'),'') FROM channels WHERE id=? AND archived=0",
            [ch],
            |r| Ok((r.get(0)?,r.get(1)?)),
        )?;
        let upstream = model_name(text(lane, "upstream", 160)?)?;
        crate::adapter::endpoint::validate_lane(&profile, kind, upstream)?;
        if kind == "realtime" {
            let (token, tpm): (String, i64) = db.query_row(
                "SELECT secret,coalesce(json_extract(limits,'$.tpm'),0) FROM channels WHERE id=?",
                [ch],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let no_credential =
                token.is_empty() || zeroize::Zeroizing::new(db.vault.open(&token, ch)?).is_empty();
            if provider != "openai"
                || !profile.is_empty()
                || tpm > 0
                || no_credential
                || lane["constraints"]["exclude"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v == "audio" || v == "stream"))
                || ["output", "context"]
                    .iter()
                    .any(|f| lane["constraints"][*f].as_i64().is_some_and(|n| n > 0))
            {
                return Err(Error::invalid(
                    "实时会话需带密钥的标准 OpenAI 兼容渠道，允许音频和流式，不能设 TPM 或单轮 Token 限制",
                ));
            }
        }
        if provider == "gemini" && upstream.contains(['/', ':']) {
            return Err(Error::invalid("Gemini 上游只填模型名"));
        }
        if kind != "chat" && provider != "openai" && !(kind == "embedding" && provider == "gemini")
        {
            return Err(Error::invalid("渠道协议与模型类型不匹配"));
        }
        let weight = number(lane, "weight", 100, 0, 10000)?;
        let cost = if lane["cost"].is_null() {
            V::Null
        } else {
            let price = price(&lane["cost"])?;
            if !price["batch"].is_null() {
                return Err(Error::invalid(
                    "本地批次按普通请求转发，采购价不能套用销售批处理折扣",
                ));
            }
            price
        };
        if weight > 0 && matches!(policy, "economy" | "cost") && cost.is_null() {
            return Err(Error::invalid("成本路由需要各条线路的采购价"));
        }
        if flat && cost["mode"] == "tokens" {
            return Err(Error::invalid("该模型不支持按 Token 采购"));
        }
        crate::media::validate(&cost, kind)?;
        crate::search_tools::validate_lane(db, kind, ch, upstream, &cost)?;
        if cost["mode"] == "metered" && rate["unit"] != cost["unit"]
            || !cost["unit"].is_null()
                && cost["maxQuantity"].as_i64().unwrap_or(1)
                    < rate["maxQuantity"].as_i64().unwrap_or(1)
        {
            return Err(Error::invalid(
                "采购价的计量单位和单次上限须覆盖全部在售数量",
            ));
        }
        if cost["mode"] == "variants"
            && (cost["unit"] != rate["unit"]
                || rate["values"]
                    .as_object()
                    .is_none_or(|m| m.keys().any(|s| cost["values"][s].is_null())))
        {
            return Err(Error::invalid("部分规格缺少采购价"));
        }
        let dialect = choice(
            lane["dialect"].as_str().unwrap_or("native"),
            &["native", "chat", "responses"],
        )?;
        crate::adapter::endpoint::validate_billing(&profile, &rate, &cost, dialect)?;
        let dialect = if crate::adapter::endpoint::via_chat(&profile) {
            "chat"
        } else {
            dialect
        };
        if flag(&lane["constraints"], "messagesViaChat", false)?
            && (provider != "openai" || kind != "chat" || dialect == "responses")
        {
            return Err(Error::invalid(
                "Messages 接入需要支持 Chat Completions 的对话线路",
            ));
        }
        if dialect != "native" && (provider != "openai" || kind != "chat") {
            return Err(Error::invalid("对话协议转换仅支持 OpenAI 兼容渠道"));
        }
        let mut item = json!({"channel":ch,"upstream":upstream,"priority":number(lane,"priority",1,1,1000)?,"weight":weight,"cost":cost,"constraints":constraints(lane)?});
        if dialect != "native" {
            item["dialect"] = json!(dialect)
        }
        lanes.push(item)
    }
    if enabled && !lanes.iter().any(|v| v["weight"] != 0) {
        return Err(Error::invalid("发布前请启用至少一条线路"));
    }
    Ok(
        json!({"name":name,"kind":kind,"policy":policy,"rate":rate,"enabled":enabled,"lanes":lanes,
        "tuning":tuning(raw.get("tuning").unwrap_or(&old["tuning"]))?,
        "attempts":number(raw,"attempts",2,1,8)?,"maxOutput":number(raw,"maxOutput",4096,1,1_000_000)?}),
    )
}
pub(crate) fn replay(db: &Store, name: &str, rate: &V, limit: i64) -> Result<V> {
    let mut requests=db.all("SELECT started,charged,cost,coalesce(json_extract(receipt,'$.emptyResult'),0) AS 'emptyTool:bool',usage AS 'usage:json',rate AS 'rate:json' FROM requests WHERE model=? AND started>=? AND status IN ('ok','partial') ORDER BY started DESC LIMIT ?",params![name,now()-7*86400000_i64,limit+1])?;
    let more = requests.len() as i64 > limit;
    requests.truncate(limit as usize);
    let mut before = 0_i128;
    let mut after = 0_i128;
    let mut skipped = 0;
    let mut known_sale = 0_i128;
    let mut known_cost = 0_i128;
    let mut with_costs = 0;
    for r in &requests {
        if r["emptyTool"] == true {
            if r["cost"].is_i64() {
                with_costs += 1;
            }
            continue;
        }
        let p = selection(
            rate,
            r["rate"]["spec"].as_str().unwrap_or(""),
            r["rate"]["quantity"].as_i64().unwrap_or(1),
        );
        if let Ok(p) = p
            && (!r["usage"].is_null() || p["mode"] != "tokens")
        {
            let u = if r["usage"].is_null() {
                Usage::default()
            } else {
                Usage::parse(&r["usage"])?
            };
            if crate::media::verify(&p, u).is_err() {
                skipped += 1;
                continue;
            }
            let at = r["rate"]["pricedAt"]
                .as_i64()
                .or_else(|| r["started"].as_i64())
                .ok_or_else(Error::internal)?;
            let mut simulated = crate::tariff::select(&p, at, r["rate"]["batchApplied"] == true)?;
            crate::agreements::apply(&mut simulated, r["rate"]["agreement"].clone());
            let Ok(calculated) = invoice(&simulated, u) else {
                skipped += 1;
                continue;
            };
            let amount = calculated.amount as i128;
            before += r["charged"].as_i64().unwrap_or(0) as i128;
            after += amount;
            if let Some(cost) = r["cost"].as_i64() {
                known_cost += cost as i128;
                known_sale += amount;
                with_costs += 1;
            }
        } else {
            skipped += 1
        }
    }
    let dollars = |n: i128| i64::try_from(n).ok().map(money::usd);
    let matched = requests.len() - skipped;
    Ok(
        json!({"count":matched,"matched":matched,"skipped":skipped,"more":more,"before":dollars(before),"after":dollars(after),"delta":dollars(after-before),"days":7,"nanoBefore":before.to_string(),"nanoAfter":after.to_string(),"knownCost":known_cost.to_string(),"knownSale":known_sale.to_string(),"withCosts":with_costs}),
    )
}
pub fn batch(db: &Store, actor: &str, d: &V, preview: bool) -> Result<V> {
    let list = d["models"]
        .as_array()
        .filter(|rows| (1..=200).contains(&rows.len()))
        .ok_or_else(|| Error::invalid("请选择 1 至 200 个模型"))?;
    let reason = d["reason"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.chars().count() <= 140)
        .unwrap_or("更新模型");
    let sample = if d["sample"].is_null() {
        Usage {
            input: 1000,
            output: 300,
            ..Usage::default()
        }
    } else {
        Usage::parse(&d["sample"])?
    };
    let mut changes = vec![];
    let mut names = HashSet::new();
    for row in list {
        let name = model_name(text(row, "name", 160)?)?;
        if !names.insert(name)
            || db.exists("SELECT 1 FROM models WHERE name=? AND archived=1", [name])?
        {
            return Err(Error::conflict());
        }
        let old = db
            .find(&format!("{MODEL_SELECT} AND m.name=?"), [name])?
            .unwrap_or(V::Null);
        revision(&old, row)?;
        if old.is_null() {
            let draft = db.find("SELECT at FROM model_drafts WHERE name=?", [name])?;
            if draft.as_ref().map(|x| &x["at"]) != row.get("draftAt") {
                return Err(Error::new(
                    409,
                    "draft_changed",
                    "同名草稿已变更，请在迁入清单中重新打开",
                ));
            }
            if !preview && draft.is_some() {
                db.execute("DELETE FROM model_drafts WHERE name=?", [name])?;
            }
        }
        let m = normalize(db, row, &old)?;
        let version = old["version"].as_i64().unwrap_or(0);
        let changed = m["rate"] != old["rate"];
        let history = if preview && changed && !old.is_null() {
            replay(db, name, &m["rate"], 2000 / (list.len() as i64))?
        } else {
            V::Null
        };
        let spec = d["sample"]["spec"]
            .as_str()
            .or_else(|| {
                m["rate"]["values"]
                    .as_object()?
                    .keys()
                    .next()
                    .map(String::as_str)
            })
            .unwrap_or("");
        let qty = if m["rate"]["unit"] == "second" {
            d["sample"]["quantity"].as_i64().unwrap_or(5)
        } else if m["rate"]["mode"] == "metered" || m["rate"]["unit"] == "image" {
            d["sample"]["quantity"].as_i64().unwrap_or(1)
        } else {
            1
        };
        let price_time = now();
        let rate = selection(&m["rate"], spec, qty)?;
        let selected = crate::bands::at(&rate, price_time)?;
        let after = invoice(&selected, sample)?;
        let windows = if rate["schedule"].is_object() {
            let mut base = rate.clone();
            base.as_object_mut()
                .ok_or_else(Error::internal)?
                .remove("schedule");
            let peak = crate::bands::peak_rate(&rate);
            json!({"peak":invoice(&peak,sample)?.amount,"off_peak":invoice(&base,sample)?.amount,"current":selected["priceWindow"]})
        } else {
            V::Null
        };
        let before = selection(&old["rate"], spec, qty)
            .and_then(|p| invoice(&crate::bands::at(&p, price_time)?, sample))
            .ok()
            .map(|q| q.amount);
        let mut warnings = vec![];
        if !m["rate"]["conditions"].is_null()
            || m["lanes"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|l| l["weight"] != 0 && l["cost"]["conditions"].is_array())
        {
            warnings.push("含条件计费，请试算各分支与阈值两侧的费用，样本不能覆盖全部毛利风险")
        }
        if old["enabled"] == true && m["enabled"] == false {
            warnings.push("将暂停新请求")
        }
        if m["lanes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|l| l["weight"] != 0)
            .any(|l| {
                selection(&l["cost"], spec, qty)
                    .and_then(|p| invoice(&crate::bands::at(&p, price_time)?, sample))
                    .is_ok_and(|v| v.amount > after.amount)
            })
        {
            warnings.push("有线路的采购成本高于售价")
        }
        if m["lanes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|l| l["weight"] != 0 && !l["cost"].is_null() && l["cost"]["mode"] != "free")
            .any(|l| crate::bands::calendar(&l["cost"]) != crate::bands::calendar(&m["rate"]))
        {
            warnings.push("采购与销售时段不同，请核对各时段的毛利")
        }
        if !preview {
            let ts = now();
            db.execute("INSERT INTO models(name,kind,policy,attempts,maxOutput,lanes,enabled,version,created,tuning) VALUES(?,?,?,?,?,?,?,1,?,?) ON CONFLICT(name) DO UPDATE SET kind=excluded.kind,policy=excluded.policy,attempts=excluded.attempts,maxOutput=excluded.maxOutput,lanes=excluded.lanes,enabled=excluded.enabled,version=models.version+1,tuning=excluded.tuning",
                params![name,m["kind"].as_str(),m["policy"].as_str(),m["attempts"].as_i64(),m["maxOutput"].as_i64(),m["lanes"].to_string(),m["enabled"].as_bool(),ts,m["tuning"].to_string()])?;
            if changed {
                db.execute(
                    "INSERT INTO prices(model,rate,at,actor,reason) VALUES(?,?,?,?,?)",
                    params![name, m["rate"].to_string(), ts, actor, reason],
                )?;
            }
            db.execute(
                "INSERT INTO model_versions VALUES(?,?,?,?,?,?)",
                params![name, version + 1, m.to_string(), ts, actor, reason],
            )?;
            db.audit(
                actor,
                if old.is_null() {
                    "model.create"
                } else {
                    "model.update"
                },
                name,
                json!({"priceChanged":changed,"reason":reason,"version":version+1}),
            )?;
        }
        changes.push(json!({"name":name,"version":version,"priceChanged":changed,"history":history,"warnings":warnings,"before":before,"after":after.amount,"windows":windows,"delta":before.map(|n|after.amount-n),"lines":after.lines,"tier":after.tier}))
    }
    Ok(json!({"changes":changes,"preview":preview}))
}
pub fn restore(db: &Store, actor: &str, d: &V) -> Result<V> {
    let name = text(d, "name", 160)?;
    let mut current = get(db, name)?;
    revision(&current, d)?;
    let version = current["version"].clone();
    if let Some(revision) = d["revision"].as_i64() {
        current = db.one(
            "SELECT spec AS 'spec:json' FROM model_versions WHERE model=? AND revision=?",
            params![name, revision],
        )?["spec"]
            .take();
    } else {
        current["rate"] = db.one(
            "SELECT rate AS 'rate:json' FROM prices WHERE model=? AND id=?",
            params![name, number(d, "priceId", 0, 1, i64::MAX)?],
        )?["rate"]
            .take();
    }
    current["version"] = version;
    batch(
        db,
        actor,
        &json!({"models":[current],"reason":"恢复历史版本"}),
        false,
    )
}
pub fn archive(db: &Store, actor: &str, d: &V) -> Result<V> {
    let name = text(d, "name", 160)?;
    revision(&get(db, name)?, d)?;
    db.execute(
        "UPDATE models SET enabled=0,archived=1,version=version+1 WHERE name=?",
        [name],
    )?;
    db.audit(actor, "model.archive", name, json!({}))?;
    Ok(json!({"ok":true}))
}
