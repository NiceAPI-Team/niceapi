//! The release journal changes unit prices and schedules. Changing billing type
//! or removing product variants is an explicit model edit instead.
use crate::{
    catalog,
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result, choice, number, text},
    money::{price, units},
    server::Query,
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::{BTreeMap, HashSet};
const INFO: &str = "id,created,actor,reason,status,scheduled,finished,undo,issue,acknowledged AS 'acknowledged:bool'";
const LABELS: [(&str, &str); 5] = [
    ("input", "输入"),
    ("output", "输出"),
    ("read", "缓存读取"),
    ("write", "缓存写入"),
    ("write1h", "一小时缓存写入"),
];

pub fn history(db: &Store, q: &Query) -> Result<V> {
    let page = q
        .get("page")
        .map(|x| {
            x.parse::<i64>()
                .ok()
                .filter(|n| (1..=100000).contains(n))
                .ok_or_else(|| Error::invalid("页码错误"))
        })
        .unwrap_or(Ok(1))?;
    let state = choice(
        q.get("state").map(String::as_str).unwrap_or("all"),
        &["all", "scheduled", "applied", "cancelled", "conflict"],
    )?;
    let total = db.scalar(
        "SELECT count(*) FROM price_releases WHERE ?1='all' OR status=?1",
        [state],
    )?;
    let items=db.all(&format!("SELECT {INFO},json_array_length(items) count FROM price_releases WHERE ?1='all' OR status=?1 ORDER BY created DESC,rowid DESC LIMIT 25 OFFSET ?2"),params![state,(page-1)*25])?;
    Ok(
        json!({"items":items,"page":page,"state":state,"total":total,"pages":((total+24)/25).max(1)}),
    )
}
pub fn detail(db: &Store, id: &str) -> Result<V> {
    let mut row = db.one(
        &format!("SELECT {INFO},items AS 'items:json' FROM price_releases WHERE id=?"),
        [id],
    )?;
    let mut undo = row["status"] == "applied";
    for item in row["items"].as_array_mut().ok_or_else(Error::internal)? {
        if let Ok(m) = catalog::get(db, text(item, "name", 160)?) {
            item["current"] = m["priceId"].clone();
            item["liveVersion"] = m["version"].clone();
            undo &= item["applied"] == m["priceId"];
        } else {
            undo = false
        }
    }
    row["canUndo"] = json!(undo);
    Ok(row)
}
fn cells(rate: &V) -> BTreeMap<String, V> {
    let mut result = BTreeMap::new();
    match rate["mode"].as_str() {
        Some("tokens") => {
            for band in crate::tariff::tiers(rate) {
                let prefix = band["above"]
                    .as_i64()
                    .map(|n| format!("超过 {n} · "))
                    .unwrap_or_default();
                for (key, label) in LABELS {
                    result.insert(format!("{prefix}{label}"), band[key].clone());
                }
                for (key, label) in [
                    ("audioInput", "音频输入"),
                    ("audioRead", "音频命中"),
                    ("audioOutput", "音频输出"),
                    ("imageInput", "图片输入"),
                    ("imageRead", "图片命中"),
                    ("imageOutput", "图片输出"),
                    ("videoInput", "视频输入"),
                    ("videoRead", "视频命中"),
                    ("reasoning", "推理输出"),
                    ("write30m", "30 分钟写入"),
                    ("write12h", "12 小时写入"),
                ] {
                    let v = band["extra"].get(key).unwrap_or(&rate["extra"][key]);
                    if !v.is_null() {
                        result.insert(format!("{prefix}{label}"), v.clone());
                    }
                }
            }
        }
        Some("metered") => {
            result.insert("单位价".into(), rate["each"].clone());
        }
        Some("request") => {
            result.insert("单次请求".into(), rate["each"].clone());
        }
        Some("variants") => {
            if let Some(values) = rate["values"].as_object() {
                result.extend(values.clone())
            }
        }
        _ => {}
    }
    result
}
fn compare_cells(before: &V, after: &V) -> (BTreeMap<String, V>, BTreeMap<String, V>) {
    let both = before["schedule"].is_object() || after["schedule"].is_object();
    let expand = |rate: &V| {
        let mut base = cells(rate);
        if both {
            let peak = if rate["schedule"].is_object() {
                cells(&rate["schedule"]["peak"])
            } else {
                base.clone()
            };
            base = base
                .into_iter()
                .map(|(k, v)| (format!("低峰 · {k}"), v))
                .collect();
            base.extend(peak.into_iter().map(|(k, v)| (format!("高峰 · {k}"), v)));
        }
        base
    };
    (expand(before), expand(after))
}
fn prepare(db: &Store, d: &V) -> Result<(V, String, bool)> {
    let entries = d["entries"]
        .as_array()
        .filter(|a| (1..=200).contains(&a.len()))
        .ok_or_else(|| Error::invalid("请选择 1 至 200 个模型"))?;
    let undo = d["undo"].as_str().filter(|k| !k.is_empty());
    let mut old = BTreeMap::new();
    if let Some(key) = undo {
        let prior = detail(db, key)?;
        if prior["canUndo"] != true {
            return Err(Error::conflict());
        }
        for row in prior["items"].as_array().ok_or_else(Error::internal)? {
            old.insert(text(row, "name", 160)?.to_owned(), row.clone());
        }
        if old.len() != entries.len() {
            return Err(Error::invalid("整批撤回需包含全部原模型"));
        }
    }
    let reason = text(d, "reason", 140)?;
    let t = now();
    let scheduled = if d["scheduled"].is_null() {
        None
    } else {
        Some(number(d, "scheduled", 0, t + 1000, t + 180 * 86400000_i64)?)
    };
    let pending=db.all("SELECT json_extract(i.value,'$.name') AS name FROM price_releases p,json_each(p.items) i WHERE p.status='scheduled'",[])?.into_iter().filter_map(|v|v["name"].as_str().map(str::to_string)).collect::<HashSet<_>>();
    let mut names = HashSet::new();
    let mut items = vec![];
    let mut review = false;
    for entry in entries {
        let name = catalog::model_name(text(entry, "name", 160)?)?;
        if !names.insert(name) {
            return Err(Error::invalid("同一模型不能重复调价"));
        }
        if pending.contains(name) {
            return Err(Error::new(
                409,
                "scheduled_price",
                format!("{name} 已有待生效的价格，请先取消原计划"),
            ));
        }
        let m = catalog::get(db, name)?;
        catalog::revision(&m, entry)?;
        let from = &m["rate"];
        let to = price(&entry["rate"])?;
        let calendar_changed = crate::bands::calendar(from) != crate::bands::calendar(&to);
        let (before, after) = compare_cells(from, &to);
        if from["mode"] == "free"
            || from["mode"] != to["mode"]
            || from["mode"] == "variants" && before.keys().ne(after.keys())
            || from["unit"] != to["unit"]
            || ["step", "minQuantity", "maxQuantity"]
                .iter()
                .any(|k| from[*k] != to[*k])
        {
            return Err(Error::invalid(
                "更换计费方式或在售规格时，请在模型编辑器中操作",
            ));
        }
        if from == &to {
            return Err(Error::invalid(format!("{name} 价格没有变化")));
        }
        if undo.is_some()
            && !old
                .get(name)
                .is_some_and(|r| r["applied"] == m["priceId"] && r["from"] == to)
        {
            return Err(Error::conflict());
        }
        let unit = match to["mode"].as_str() {
            Some("tokens") => "百万 tokens",
            Some("request") => "次",
            _ if to["unit"] == "second" => "秒",
            _ if to["unit"] == "audioSecond" => "分钟",
            _ if to["unit"] == "character" => "百万字符",
            _ => "张",
        };
        let mut changes = vec![];
        let mut labels = before.keys().chain(after.keys()).collect::<Vec<_>>();
        labels.sort();
        labels.dedup();
        for key in labels {
            if before.get(key) != after.get(key) {
                changes.push(json!({"label":key,"unit":unit,"before":before.get(key),"after":after.get(key)}))
            }
        }
        for (k, label) in [
            ("minimum", "最低消费"),
            ("perRequest", "每次请求附加费"),
            ("webSearch", "联网搜索"),
            ("webFetch", "网页抓取"),
        ] {
            if from["fees"][k] != to["fees"][k] {
                changes.push(json!({"label":label,"unit":"次","before":from["fees"][k],"after":to["fees"][k]}))
            }
        }
        for k in ["priority", "fast", "flex", "scale", "batch"] {
            if from["serviceBps"][k] != to["serviceBps"][k] {
                changes.push(json!({"label":format!("服务档位 · {k}"),"unit":"基点","before":from["serviceBps"][k].as_i64().unwrap_or(10000).to_string(),"after":to["serviceBps"][k].as_i64().unwrap_or(10000).to_string()}));
            }
        }
        let mut losses = HashSet::new();
        let mut unknown = 0;
        for lane in m["lanes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|l| l["weight"] != 0)
        {
            let cost = &lane["cost"];
            if cost["mode"] == "free" {
                continue;
            }
            // Static cell comparisons cannot prove profitability across
            // conditional overrides and cumulative quantities. Require an
            // explicit review and use real usage replay for this lane.
            if cost["conditions"].is_array() || to["conditions"].is_array() {
                unknown += 1;
                continue;
            }
            if cost["mode"] != to["mode"]
                || crate::tariff::limits(cost) != crate::tariff::limits(&to)
                || cost["unit"] != to["unit"]
                || ["step", "minQuantity"].iter().any(|k| cost[*k] != to[*k])
            {
                unknown += 1;
                continue;
            }
            if cost["schedule"].is_object()
                && to["schedule"].is_object()
                && crate::bands::calendar(cost) != crate::bands::calendar(&to)
            {
                unknown += 1;
                continue;
            }
            for (k, label) in [
                ("perRequest", "按次附加费"),
                ("minimum", "最低消费"),
                ("webSearch", "联网搜索"),
                ("webFetch", "网页抓取"),
            ] {
                if !cost["fees"][k].is_null()
                    && (to["fees"][k].is_null()
                        || units(&cost["fees"][k])? > units(&to["fees"][k])?)
                {
                    losses.insert(label.to_owned());
                }
            }
            let (wholesale, sale) = compare_cells(cost, &to);
            if wholesale.keys().ne(sale.keys()) {
                unknown += 1;
                continue;
            }
            let bps = to["batch"]["bps"].as_i64().unwrap_or(10000) as i128;
            for (key, value) in &sale {
                if let Some(v) = wholesale.get(key) {
                    let purchase = units(v)?;
                    let sell = units(value)?;
                    if purchase > sell {
                        losses.insert(key.clone());
                    } else if purchase * 10000 > sell * bps {
                        losses.insert(format!("批处理 · {key}"));
                    }
                    for tier in ["priority", "fast", "scale", "flex", "batch"] {
                        if cost["serviceBps"][tier].is_null() && to["serviceBps"][tier].is_null() {
                            continue;
                        }
                        let source = purchase
                            * i128::from(cost["serviceBps"][tier].as_i64().unwrap_or(10000));
                        let target =
                            sell * i128::from(to["serviceBps"][tier].as_i64().unwrap_or(10000));
                        if source > target {
                            losses.insert(format!("{tier} · {key}"));
                        } else if source * 10000 > target * bps {
                            losses.insert(format!("{tier} + 批处理 · {key}"));
                        }
                    }
                } else {
                    unknown += 1;
                    break;
                }
            }
        }
        let mut losses = losses.into_iter().collect::<Vec<_>>();
        losses.sort();
        review |= !losses.is_empty() || unknown > 0 || from["conditions"] != to["conditions"];
        items.push(json!({"name":name,"version":m["version"],"priceId":m["priceId"],"from":from,"to":to,"calendarChanged":calendar_changed,"batchChanged":from["batch"]!=to["batch"],"limitChanged":from["fees"]["toolLimit"]!=to["fees"]["toolLimit"],"changes":changes,"losses":losses,"unknown":unknown}));
    }
    let release = json!({"reason":reason,"scheduled":scheduled,"undo":undo,"items":items});
    let revision = sha(&release.to_string());
    Ok((release, revision, review))
}
fn example(rate: &V, usage: crate::money::Usage, batch: bool) -> Result<V> {
    if !matches!(rate["mode"].as_str(), Some("tokens" | "request")) {
        return Ok(V::Null);
    }
    let mut base = rate.clone();
    base.as_object_mut()
        .ok_or_else(Error::internal)?
        .remove("schedule");
    let calculate = |v: &V| crate::money::invoice(&crate::tariff::select(v, 0, batch)?, usage);
    let standard = calculate(&base)?;
    let mut result = json!({"base":standard.amount,"threshold":standard.threshold,"batch":batch,"lines":standard.lines});
    if rate["schedule"].is_object() {
        let peak = crate::bands::peak_rate(rate);
        let high = calculate(&peak)?;
        result["peak"] = json!(high.amount);
        result["peakLines"] = json!(high.lines);
    }
    if rate["conditions"].is_array() {
        let reserve = |v: &V| -> Result<i64> {
            crate::money::ceiling(
                &crate::tariff::select(v, 0, batch)?,
                usage.total_in(),
                usage.output,
            )
        };
        result["reserve"] = json!(reserve(&base).ok());
        if rate["schedule"].is_object() {
            result["peakReserve"] = json!(reserve(&crate::bands::peak_rate(rate)).ok());
        }
    }
    Ok(result)
}
/// Try an unpublished card without a model, channel, price version or journal entry.
/// The same price normalizer and invoice code run during admission and settlement.
pub fn simulate(d: &V) -> Result<V> {
    let rate = price(&d["rate"])?;
    if rate["mode"] == "metered" || rate["mode"] == "variants" {
        let qty = crate::error::number(
            d,
            "quantity",
            if rate["unit"] == "second" { 5 } else { 1 },
            1,
            1_000_000,
        )?;
        let selected = crate::money::selection(&rate, d["spec"].as_str().unwrap_or(""), qty)?;
        let invoice = crate::money::invoice(&selected, crate::money::Usage::default())?;
        return Ok(json!({"base":invoice.amount,"batch":false,"lines":invoice.lines}));
    }
    if !matches!(rate["mode"].as_str(), Some("tokens" | "request")) {
        return Err(Error::invalid("独立试算支持按用量或按次计费"));
    }
    let usage = crate::money::Usage::parse(&d["sample"])?;
    let batch = crate::error::flag(d, "batch", false)?;
    example(&rate, usage, batch)
}
fn preview(db: &Store, mut release: V, revision: String, review: bool, d: &V) -> Result<V> {
    let usage = if d["sample"].is_null() {
        crate::money::Usage {
            input: 1000,
            output: 300,
            ..Default::default()
        }
    } else {
        crate::money::Usage::parse(&d["sample"])?
    };
    let batch = crate::error::flag(d, "batch", false)?;
    let items = release["items"]
        .as_array_mut()
        .ok_or_else(Error::internal)?;
    let limit = 2000 / items.len() as i64;
    let (mut before, mut after, mut cost, mut compared) = (0_i128, 0_i128, 0_i128, 0_i128);
    let (mut matched, mut skipped, mut known, mut more) = (0_i64, 0_i64, 0_i64, false);
    for row in items {
        row["example"] = example(&row["to"], usage, batch)?;
        let mut h = catalog::replay(db, text(row, "name", 160)?, &row["to"], limit)?;
        let nano = |key: &str| {
            h[key]
                .as_str()
                .and_then(|s| s.parse::<i128>().ok())
                .ok_or_else(Error::internal)
        };
        before += nano("nanoBefore")?;
        after += nano("nanoAfter")?;
        cost += nano("knownCost")?;
        compared += nano("knownSale")?;
        matched += h["matched"].as_i64().unwrap_or(0);
        skipped += h["skipped"].as_i64().unwrap_or(0);
        known += h["withCosts"].as_i64().unwrap_or(0);
        more |= h["more"] == true;
        h["before"] = h["nanoBefore"].clone();
        h["after"] = h["nanoAfter"].clone();
        row["history"] = h;
    }
    release["revision"] = json!(revision);
    release["needsReview"] = json!(review);
    release["impact"] = json!({"before":before.to_string(),"after":after.to_string(),"delta":(after-before).to_string(),"cost":cost.to_string(),"profit":(compared-cost).to_string(),"withCosts":known,"matched":matched,"skipped":skipped,"more":more});
    Ok(release)
}
fn apply(db: &Store, actor: &str, reason: &str, items: &mut V) -> Result<()> {
    let rows = items.as_array_mut().ok_or_else(Error::internal)?;
    let mut models = vec![];
    for item in rows.iter() {
        let mut m = catalog::get(db, text(item, "name", 160)?)?;
        if m["priceId"] != item["priceId"] || m["version"] != item["version"] {
            return Err(Error::conflict());
        }
        m["rate"] = item["to"].clone();
        models.push(m);
    }
    catalog::batch(db, actor, &json!({"models":models,"reason":reason}), false)?;
    for item in rows {
        item["applied"] = catalog::get(db, text(item, "name", 160)?)?["priceId"].clone();
    }
    Ok(())
}
pub fn write(db: &Store, actor: &str, action: &str, d: &V) -> Result<V> {
    let t = now();
    if matches!(action, "cancel" | "ack") {
        let rid = text(d, "id", 128)?;
        let n = if action == "cancel" {
            db.execute("UPDATE price_releases SET status='cancelled',finished=? WHERE id=? AND status='scheduled'",params![t,rid])?
        } else {
            db.execute("UPDATE price_releases SET acknowledged=1 WHERE id=? AND status='conflict' AND acknowledged=0",[rid])?
        };
        if n != 1 {
            return Err(Error::conflict());
        }
        db.audit(actor, &format!("pricing.{action}"), rid, json!({}))?;
        db.next_release.set(0);
        return Ok(json!({"ok":true}));
    }
    let (mut release, revision, review) = prepare(db, d)?;
    if action == "preview" {
        return preview(db, release, revision, review, d);
    }
    if d["revision"] != revision {
        return Err(Error::conflict());
    }
    if review && d["confirmed"] != true {
        return Err(Error::invalid("请先核对缺失或高于售价的采购成本"));
    }
    let rid = id("pr");
    let scheduled = release["scheduled"].as_i64();
    let status = if scheduled.is_some() {
        "scheduled"
    } else {
        "applied"
    };
    let reason = text(d, "reason", 140)?;
    if scheduled.is_none() {
        apply(db, actor, reason, &mut release["items"])?;
    }
    db.execute("INSERT INTO price_releases(id,created,actor,reason,status,scheduled,finished,revision,items,undo) VALUES(?,?,?,?,?,?,?,?,?,?)",params![rid,t,actor,reason,status,scheduled,scheduled.is_none().then_some(t),revision,release["items"].to_string(),release["undo"].as_str()])?;
    db.audit(
        actor,
        &format!("pricing.{status}"),
        &rid,
        json!({"reason":reason,"scheduled":scheduled,"riskReviewed":review,"undo":release["undo"]}),
    )?;
    db.next_release.set(0);
    Ok(json!({"id":rid,"status":status}))
}
// The SQLite actor calls this before accepting work. A timer never races with
// a request holding a price version. Each release commits all rows, or none.
pub fn ensure(db: &Store) -> Result<()> {
    let t = now();
    if db.next_release.get() > t {
        return Ok(());
    }
    let ready=db.all("SELECT id,reason,actor,items AS 'items:json' FROM price_releases WHERE status='scheduled' AND scheduled<=? ORDER BY scheduled,created",[t])?;
    for mut row in ready {
        let key = text(&row, "id", 128)?.to_owned();
        let actor = text(&row, "actor", 128)?.to_owned();
        let reason = text(&row, "reason", 140)?.to_owned();
        let result = db.tx(|db| {
            apply(db, &actor, &reason, &mut row["items"])?;
            db.execute(
                "UPDATE price_releases SET status='applied',finished=?,items=? WHERE id=?",
                params![t, row["items"].to_string(), key],
            )?;
            db.audit(
                &actor,
                "pricing.applied",
                &key,
                json!({"reason":reason,"timed":true}),
            )
        });
        if let Err(e) = result {
            if e.status.is_server_error() {
                return Err(e);
            }
            db.tx(|db| {
                db.execute(
                    "UPDATE price_releases SET status='conflict',finished=?,issue=? WHERE id=?",
                    params![t, "模型、价格或渠道配置已经变化，请重新核对", key],
                )?;
                db.audit("system", "pricing.conflict", &key, json!({"code":e.code}))
            })?;
        }
    }
    db.next_release.set(db.scalar("SELECT coalesce(min(scheduled),9223372036854775807) FROM price_releases WHERE status='scheduled'",[])?);
    Ok(())
}
