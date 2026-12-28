//! Offline, read-only New API snapshot converter. Keep the SQL projection
//! explicit. The source channel credentials and user/token tables are never
//! selected, and the output is only an inactive, operator-reviewed draft.
use crate::{catalog::model_name, crypto::write_private, db::row_json, money};
use anyhow::{Context, bail, ensure};
use regex::Regex;
use rusqlite::{Connection, OpenFlags, params_from_iter};
use serde_json::{Value as V, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs,
    path::Path,
    sync::LazyLock,
};
const FIELDS: [&str; 11] = [
    "id",
    "type",
    "name",
    "status",
    "group",
    "base_url",
    "priority",
    "weight",
    "models",
    "model_mapping",
    "channel_info",
];
const OPTIONS: [&str; 11] = [
    "ModelPrice",
    "ModelRatio",
    "CompletionRatio",
    "CacheRatio",
    "CreateCacheRatio",
    "GroupRatio",
    "GroupGroupRatio",
    "QuotaPerUnit",
    "billing_setting.billing_mode",
    "billing_setting.billing_expr",
    "billing_setting.plugin_billing_expr",
];
pub fn sensitive(s: &str) -> bool {
    static RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:sk|nk|ghp|github_pat|AIza)[_-]?[a-z0-9_-]{15,}|(?:token|password|api[_-]?key)\s*[=:]").unwrap()
    });
    RE.is_match(s)
}
fn source(file: &Path) -> anyhow::Result<(Vec<V>, V)> {
    let mut opts = json!({});
    if file
        .extension()
        .is_some_and(|v| v.eq_ignore_ascii_case("json"))
    {
        ensure!(
            file.metadata()?.len() <= 24 * 1024 * 1024,
            "只接受 24 MiB 以内的 JSON，请按分组拆分"
        );
        let bytes = fs::read(file)?;
        let mut data: V =
            serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))
                .context("JSON 解析失败")?;
        if let Some(entries) = data["options"].as_array() {
            for e in entries {
                if let Some(k) = e["key"].as_str().filter(|k| OPTIONS.contains(k)) {
                    opts[k] = e["value"].clone()
                }
            }
        } else {
            for k in OPTIONS {
                if !data["options"][k].is_null() {
                    opts[k] = data["options"][k].clone()
                }
            }
        }
        let rows = if data.is_array() {
            data
        } else if data["channels"].is_array() {
            data["channels"].take()
        } else if data["data"]["items"].is_array() {
            data["data"]["items"].take()
        } else if data["data"].is_array() {
            data["data"].take()
        } else {
            data["items"].take()
        };
        let V::Array(mut list) = rows else {
            bail!("JSON 中未找到渠道数组")
        };
        for row in &mut list {
            if let Some(m) = row.as_object_mut() {
                m.retain(|k, _| FIELDS.contains(&k.as_str()))
            }
        }
        return Ok((list, opts));
    }
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=2000; BEGIN",
    )?;
    let table = |k: &str| {
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")?
            .exists([k])
    };
    ensure!(
        table("channels")?,
        "没有识别到 channels 表，请使用可信的 New API 离线备份"
    );
    let names = db
        .prepare("PRAGMA table_info(channels)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    ensure!(
        ["id", "type", "models"].iter().all(|&k| names.contains(k)),
        "源表缺少渠道编号、类型或模型"
    );
    let projection = FIELDS
        .iter()
        .filter(|&&k| names.contains(k))
        .map(|k| match *k {
            "model_mapping" | "channel_info" | "models" => {
                format!("CAST(\"{k}\" AS TEXT) AS \"{k}\"")
            }
            _ => format!("\"{k}\""),
        })
        .collect::<Vec<_>>()
        .join(",");
    let rows = db
        .prepare(&format!(
            "SELECT {projection} FROM channels ORDER BY id LIMIT 5001"
        ))?
        .query_map([], row_json)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if table("options")? {
        let marks = vec!["?"; OPTIONS.len()].join(",");
        let mut stmt = db.prepare(&format!(
            "SELECT \"key\",CAST(value AS TEXT) FROM options WHERE \"key\" IN ({marks})"
        ))?;
        for entry in stmt.query_map(params_from_iter(OPTIONS), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })? {
            let (k, v) = entry?;
            opts[k] = json!(v);
        }
    }
    Ok((rows, opts))
}
fn dict(v: &V) -> V {
    match v {
        V::Object(_) => v.clone(),
        V::String(raw) => serde_json::from_str::<V>(raw)
            .ok()
            .filter(V::is_object)
            .unwrap_or_else(|| json!({})),
        _ => json!({}),
    }
}
fn family(kind: i64) -> Option<(&'static str, &'static str)> {
    Some(match kind {
        1 => ("openai", "https://api.openai.com/v1"),
        4 => ("openai", "http://127.0.0.1:11434/v1"),
        14 => ("anthropic", "https://api.anthropic.com/v1"),
        20 => ("openai", "https://openrouter.ai/api/v1"),
        24 => ("gemini", "https://generativelanguage.googleapis.com/v1beta"),
        25 => ("openai", "https://api.moonshot.cn/v1"),
        40 => ("openai", "https://api.siliconflow.cn/v1"),
        43 => ("openai", "https://api.deepseek.com/v1"),
        62 | 63 => ("openai", ""),
        _ => return None,
    })
}
fn endpoint(c: &V, provider: &str, base: &str) -> Option<String> {
    let raw = c["base_url"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(base);
    if sensitive(raw) || raw.contains(['?', '#', '\\']) || raw.chars().any(char::is_control) {
        return None;
    }
    let url = url::Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
        || url.path().len() > 160
    {
        return None;
    }
    if url.path().split('/').any(|s| {
        s.len() > 32
            || !s
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    }) {
        return None;
    }
    let root = url.as_str().trim_end_matches('/');
    let suffix = if provider == "gemini" {
        "/v1beta"
    } else {
        "/v1"
    };
    Some(if root.ends_with(suffix) {
        root.to_owned()
    } else {
        format!("{root}{suffix}")
    })
}
fn alias<'a>(name: &'a str, map: &'a V) -> Option<&'a str> {
    let mut target = name;
    let mut seen = HashSet::new();
    loop {
        if seen.len() > 24
            || !seen.insert(target)
            || sensitive(target)
            || model_name(target).is_err()
        {
            return None;
        }
        match &map[target] {
            V::Null => return Some(target),
            V::String(next) if next == target || next.is_empty() => return Some(target),
            V::String(next) => target = next,
            _ => return None,
        }
    }
}
fn guess(id: &str) -> &'static str {
    let s = id.to_ascii_lowercase();
    if s.contains("embed") || s.contains("bge-") {
        "embedding"
    } else if s.contains("rerank") {
        "rerank"
    } else if s.contains("tts") || s.contains("speech") {
        "speech"
    } else if ["dall-e", "image", "flux-"].iter().any(|k| s.contains(k)) {
        "image"
    } else {
        "chat"
    }
}
fn number(v: &V) -> Option<i64> {
    v.as_i64().or_else(|| v.as_str()?.parse().ok())
}
// Suggestions only. Round to the six decimal places of the gateway's rate
// cards, then validate through the same fixed-point parser as manual pricing.
fn suggest(opts: &V, group: &str, name: &str) -> Option<V> {
    let valid = |v: &V| v.as_f64().filter(|v| (0.0..=1_000_000.0).contains(v));
    let format = |v: f64| format!("{v:.6}");
    let q = match &opts["QuotaPerUnit"] {
        V::Null => 500000.0,
        V::String(raw) => raw.parse().ok()?,
        v => v.as_f64()?,
    };
    let ratio = match &opts["GroupRatio"][group] {
        V::Null => 1.0,
        v => valid(v)?,
    };
    if !q.is_finite()
        || q <= 0.0
        || ratio <= 0.0
        || OPTIONS
            .iter()
            .skip(8)
            .any(|&key| !opts[key][name].is_null())
    {
        return None;
    }
    if !opts["ModelPrice"][name].is_null() {
        let fixed = valid(&opts["ModelPrice"][name])?;
        return money::price(&json!({"mode":"request","each":format(fixed*ratio)})).ok();
    }
    let input = valid(&opts["ModelRatio"][name])? * ratio * 1_000_000.0 / q;
    if input < 0.0000005 {
        return None;
    }
    let output = valid(&opts["CompletionRatio"][name])?;
    let get = |k: &str, default: f64| {
        if opts[k][name].is_null() {
            Some(default)
        } else {
            valid(&opts[k][name])
        }
    };
    let read = get("CacheRatio", 1.0)?;
    let write = get("CreateCacheRatio", 1.25)?;
    money::price(&json!({"mode":"tokens","input":format(input),"output":format(input*output),"read":format(input*read),"write":format(input*write),"write1h":format(input*write*1.6)})).ok()
}
fn convert(file: &Path, group: &str) -> anyhow::Result<V> {
    ensure!(
        !group.is_empty()
            && group.chars().count() <= 64
            && !group.chars().any(char::is_control)
            && !sensitive(group),
        "请使用不含凭据的有效分组名"
    );
    let (rows, mut opts) = source(file)?;
    ensure!(rows.len() <= 5000, "渠道超过 5000 条，请拆分来源");
    let group_ratio = !opts["GroupRatio"].is_null();
    let mut prices_ok = true;
    for key in OPTIONS {
        if key != "QuotaPerUnit" {
            let raw = opts[key].take();
            opts[key] = dict(&raw);
            if !raw.is_null()
                && raw != ""
                && raw != "{}"
                && !raw.is_object()
                && raw.as_str().is_none_or(|s| {
                    serde_json::from_str::<V>(s)
                        .ok()
                        .is_none_or(|v| !v.is_object())
                })
            {
                prices_ok = false
            }
        }
    }
    let mut warnings = vec![];
    let mut channels = vec![];
    let mut models = BTreeMap::<String, V>::new();
    let mut ranks = BTreeSet::new();
    let mut names = HashSet::new();
    let mut ids = HashSet::new();
    let (mut filtered, mut skipped) = (0, 0);
    if !prices_ok {
        warnings.push("源价格配置无法完整解析，所有价格需手动核对".to_owned())
    }
    for c in rows {
        let Some(source) = number(&c["id"]).filter(|v| *v > 0) else {
            warnings.push("缺失渠道编号，已跳过".into());
            skipped += 1;
            continue;
        };
        if !c["group"]
            .as_str()
            .filter(|g| !g.is_empty())
            .unwrap_or("default")
            .split(',')
            .any(|g| g.trim() == group)
        {
            filtered += 1;
            continue;
        }
        let warn = |s: &str| format!("渠道 {source} · {s}");
        let Some((family, base)) = family(number(&c["type"]).unwrap_or_default()) else {
            skipped += 1;
            warnings.push(warn("协议不支持，已跳过"));
            continue;
        };
        let Some(url) = endpoint(&c, family, base) else {
            skipped += 1;
            warnings.push(warn("地址缺失或可能含凭据，已跳过"));
            continue;
        };
        ensure!(ids.insert(source), "来源中有重复渠道编号");
        let mut display = c["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !sensitive(s))
            .unwrap_or_default()
            .chars()
            .filter(|v| !v.is_control())
            .take(62)
            .collect::<String>();
        if display.is_empty() {
            display = format!("迁入渠道 {source}")
        }
        if !names.insert(display.to_lowercase()) {
            display.push_str(&format!(" #{source}"));
            ensure!(
                names.insert(display.to_lowercase()),
                "存在重复渠道名称，请调整"
            )
        }
        let weight = c["weight"]
            .as_i64()
            .filter(|w| (0..=10000).contains(w))
            .unwrap_or(0);
        let on = c["status"] == 1;
        let priority = c["priority"].as_i64().unwrap_or_default();
        let multi = dict(&c["channel_info"])["is_multi_key"] == true;
        if weight == 0 {
            warnings.push(warn("零或缺失权重将暂停该线路"))
        }
        if multi {
            warnings.push(warn("检测到多份凭据，请在目标端重新配置"))
        }
        channels.push(json!({"ref":source.to_string(),"provider":family,"name":display,"url":url,"wasEnabled":on,"multi":multi}));
        ranks.insert(priority);
        let mapping = dict(&c["model_mapping"]);
        if !c["model_mapping"].is_null()
            && c["model_mapping"] != ""
            && c["model_mapping"] != "{}"
            && mapping == json!({})
        {
            warnings.push(warn("映射结构为空或不完整，请核对模型名"))
        }
        let children = match &c["models"] {
            V::Array(items) => items.iter().filter_map(V::as_str).collect::<Vec<_>>(),
            x => x.as_str().unwrap_or_default().split(',').collect(),
        };
        let mut seen = HashSet::new();
        for name in children
            .into_iter()
            .map(str::trim)
            .filter(|s| !s.is_empty() && seen.insert(*s))
        {
            let Some(upstream) = alias(name, &mapping) else {
                warnings.push(warn("无效名称或循环映射，已跳过相关线路"));
                continue;
            };
            let m = models.entry(name.to_owned()).or_insert_with(|| {
                let rate = if prices_ok {
                    suggest(&opts, group, name)
                } else {
                    None
                };
                let warning = if rate.is_some() {
                    "按显式配置试算，请确认类型、倍率与缓存价格"
                } else {
                    "缺少明确价格或使用特殊计费表达式，需手动定价"
                };
                json!({"name":name,"kind":guess(name),"rate":rate,"warning":warning,"lanes":[]})
            });
            let lines = m["lanes"].as_array_mut().context("无效线路")?;
            ensure!(lines.len() < 32, "单个模型最多 32 条线路，请按分组拆分");
            lines.push(json!({"ref":source.to_string(),"upstream":upstream,"priority":priority,"weight":if on{weight}else{0}}));
            ensure!(models.len() <= 500, "模型超过 500 个，请按分组拆分");
        }
        ensure!(channels.len() <= 200, "渠道超过 200 个，请按分组拆分");
    }
    let rank = ranks
        .into_iter()
        .enumerate()
        .map(|(i, r)| (r, i + 1))
        .collect::<BTreeMap<_, _>>();
    for m in models.values_mut() {
        for l in m["lanes"].as_array_mut().context("无效线路")? {
            l["priority"] = json!(rank[&l["priority"].as_i64().unwrap_or_default()]);
        }
    }
    if opts["GroupGroupRatio"]
        .as_object()
        .is_some_and(|m| !m.is_empty())
    {
        warnings.push("用户分组特殊倍率未计入试算".into())
    }
    if group_ratio && opts["GroupRatio"][group].is_null() {
        warnings.push("分组倍率缺失，暂按 1 试算".into())
    }
    Ok(
        json!({"format":"niceapi-draft-1","group":group,"channels":channels,"models":models.into_values().collect::<Vec<_>>(),"warnings":warnings,"filtered":filtered,"skipped":skipped}),
    )
}
pub fn command(args: &[String]) -> anyhow::Result<()> {
    let path = args
        .first()
        .filter(|s| !s.starts_with("--"))
        .context("请指定旧站 SQLite 备份或 JSON")?;
    let mut group = "default";
    let mut output = None;
    for arg in args.iter().skip(1) {
        if let Some(g) = arg.strip_prefix("--group=") {
            group = g.trim()
        } else if let Some(o) = arg.strip_prefix("--out=") {
            output = Some(o)
        } else {
            bail!("仅支持 --group=<分组> 与 --out=<新文件.niceapi.json>")
        }
    }
    let d = convert(Path::new(path), group)?;
    println!(
        "待迁入渠道 {} · 待核对模型 {} · 其他分组 {} · 跳过 {}",
        d["channels"].as_array().map_or(0, Vec::len),
        d["models"].as_array().map_or(0, Vec::len),
        d["filtered"],
        d["skipped"]
    );
    if let Some(w) = d["warnings"].as_array() {
        for item in w.iter().take(40) {
            println!("{}", item.as_str().unwrap_or_default())
        }
    }
    if let Some(out) = output {
        ensure!(
            out.ends_with(".niceapi.json"),
            "目标文件需要以 .niceapi.json 结尾"
        );
        let mut payload = serde_json::to_vec_pretty(&d)?;
        payload.push(b'\n');
        ensure!(
            payload.len() <= 2 * 1024 * 1024,
            "清单超过 2 MiB，请按分组拆分"
        );
        write_private(Path::new(out), &payload)
            .context("无法写入新文件，请确认目标不存在且目录可写")?;
        println!("已生成离线清单。请核对域名、别名与价格，妥善保管内部配置。")
    } else {
        println!("预检结束，没有写入文件。")
    }
    Ok(())
}
