//! Versioned bulk actions. The preview is computed again in the same write
//! transaction as the change, including project channel restrictions.
use super::{LABELS, exact};
use crate::{
    access, catalog,
    crypto::sha,
    db::Store,
    error::{Error, Result, choice, flag, number, text},
    status::clean,
};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::collections::HashSet;

fn patch(action: &str, d: &V) -> Result<V> {
    let mut next = json!({});
    match action {
        "pause" | "resume" => next["enabled"] = json!(action == "resume"),
        "label" => {
            let value = d["label"]
                .as_str()
                .ok_or_else(|| Error::invalid("请指定分组名称，留空可清除"))?;
            next["label"] = json!(clean(value, 24)?);
        }
        "limits" => {
            let limits = &d["limits"];
            exact(limits, &["parallel", "timeout", "rpm", "tpm"])?;
            for (k, min, max) in [
                ("parallel", 1, 512),
                ("timeout", 2, 600),
                ("rpm", 0, 1_000_000),
                ("tpm", 0, 1_000_000_000),
            ] {
                if limits.get(k).is_some() {
                    next[k] = json!(number(limits, k, 0, min, max)?);
                }
            }
            if next == json!({}) {
                return Err(Error::invalid("请至少填写一项限额"));
            }
        }
        _ => return Err(Error::invalid("无效的渠道操作")),
    }
    Ok(next)
}
fn impact(db: &Store, changed: &HashSet<String>, action: &str) -> Result<V> {
    let mut models = vec![];
    let mut offline = vec![];
    let mut restricted = vec![];
    let mut restricted_count = 0;
    let (active_monitors, pending) = if action == "label" || changed.is_empty() {
        (0, 0)
    } else {
        // One scan per kind, including for a 100-channel maintenance window.
        let ids = json!(changed).to_string();
        let monitors = db.scalar(
            "SELECT count(*) FROM monitors
             WHERE enabled AND channel IN (SELECT value FROM json_each(?1))",
            [&ids],
        )?;
        let tasks = db.scalar(
            "SELECT count(*) FROM video_tasks j JOIN requests r ON j.request=r.id
             WHERE r.status='pending' AND r.channel IN (SELECT value FROM json_each(?1))",
            [&ids],
        )?;
        (monitors, tasks)
    };
    let pause = action == "pause";
    let active = if pause {
        catalog::live_channels(db)?
    } else {
        std::collections::HashMap::new()
    };
    let restricted_projects = if pause {
        db.all(
            "SELECT p.id, p.name, coalesce(r.models,'[]') AS 'models:json',
                    json_extract(c.value,'$.channels') AS 'channels:json'
               FROM projects p
               JOIN config c ON c.key='policy:'||p.id
               LEFT JOIN project_rules r ON r.project=p.id
              WHERE p.enabled AND json_array_length(c.value,'$.channels')>0 ORDER BY p.id",
            [],
        )?
    } else {
        vec![]
    };
    let affected = db.all(
        "SELECT name,lanes AS 'lanes:json' FROM models
          WHERE enabled AND NOT archived ORDER BY name",
        [],
    )?;
    for model in affected {
        let lanes = model["lanes"]
            .as_array()
            .ok_or_else(Error::internal)?
            .iter()
            .filter(|l| l["weight"] != 0)
            .filter_map(|l| l["channel"].as_str())
            .collect::<Vec<_>>();
        if !lanes.iter().any(|id| changed.contains(*id)) {
            continue;
        }
        let name = model["name"].as_str().ok_or_else(Error::internal)?;
        models.push(name.to_owned());
        if !pause {
            continue;
        }
        let before = lanes
            .iter()
            .copied()
            .filter(|id| active.contains_key(*id))
            .collect::<Vec<_>>();
        let left = before
            .iter()
            .copied()
            .filter(|id| !changed.contains(*id))
            .collect::<Vec<_>>();
        if before.is_empty() {
            continue;
        }
        if left.is_empty() {
            offline.push(name.to_owned());
            continue;
        }
        for p in &restricted_projects {
            if access::includes(&p["models"], name)
                && before.iter().any(|id| access::includes(&p["channels"], id))
                && !left.iter().any(|id| access::includes(&p["channels"], id))
            {
                restricted_count += 1;
                if restricted.len() < 50 {
                    restricted.push(json!({"project":p["name"],"model":name}));
                }
            }
        }
    }
    let needs_confirmation = !offline.is_empty() || restricted_count > 0 || (pending > 0 && pause);
    Ok(
        json!({"models":models,"offline":offline,"restricted":restricted,"restrictedCount":restricted_count,"monitors":active_monitors,"pending":pending,"needsConfirmation":needs_confirmation}),
    )
}

pub(super) fn channel_change(db: &Store, actor: &str, path: &str, d: &V) -> Result<V> {
    exact(
        d,
        &["action", "items", "label", "limits", "review", "confirm"],
    )?;
    let action = choice(
        text(d, "action", 16)?,
        &["pause", "resume", "limits", "label"],
    )?;
    let apply = match path {
        "extensions/channels/preview" => false,
        "extensions/channels/apply" => true,
        _ => return Err(Error::missing()),
    };
    if (action != "limits" && d.get("limits").is_some())
        || (action != "label" && d.get("label").is_some())
    {
        return Err(Error::invalid("一次只支持一种渠道操作"));
    }
    let patch = patch(action, d)?;
    let items = d["items"]
        .as_array()
        .filter(|items| (1..=100).contains(&items.len()))
        .ok_or_else(|| Error::invalid("请选择 1 至 100 条渠道"))?;
    let mut labels = db.setting(LABELS)?;
    if labels.is_null() {
        labels = json!({});
    }
    let mut ids = HashSet::new();
    let mut changed = HashSet::new();
    let mut changes = vec![];
    for item in items {
        exact(item, &["id", "version"])?;
        let id = text(item, "id", 128)?;
        if !ids.insert(id) {
            return Err(Error::invalid("渠道不可重复"));
        }
        let mut row = db
            .find(
                "SELECT name,enabled AS 'enabled:bool',version,timeout,parallel,
                    length(secret)>0 AS 'configured:bool',
                    coalesce(json_extract(limits,'$.profile'),'') profile,
                    coalesce(json_extract(limits,'$.rpm'),0) rpm,
                    coalesce(json_extract(limits,'$.tpm'),0) tpm
               FROM channels WHERE id=? AND NOT archived",
                [id],
            )?
            .ok_or_else(Error::conflict)?;
        catalog::revision(&row, item)?;
        if patch["tpm"].as_i64().unwrap_or(0) > 0
            && crate::adapter::endpoint::app(row["profile"].as_str().unwrap_or_default())
        {
            return Err(Error::invalid(
                "应用渠道不支持按分钟限制 tokens，请取消勾选这些渠道或改用请求数限制",
            ));
        }
        if action == "resume" && row["configured"] != true {
            return Err(Error::invalid("请先为渠道配置凭据或明确选择无需认证"));
        }
        row["label"] = json!(labels[id].as_str().unwrap_or_default());
        let mut after = row.clone();
        for (k, v) in patch.as_object().ok_or_else(Error::internal)? {
            after[k] = v.clone();
        }
        if row != after {
            changed.insert(id.to_owned());
            changes.push(json!({"id":id,"before":row,"after":after}));
        }
    }
    let effect = impact(db, &changed, action)?;
    let signature = sha(&json!([items, action, changes, effect]).to_string());
    if !apply {
        return Ok(json!({"review":signature,"changes":changes,"impact":effect}));
    }
    if changes.is_empty() || d["review"] != signature {
        return Err(Error::conflict());
    }
    if effect["needsConfirmation"] == true && !flag(d, "confirm", false)? {
        return Err(Error::invalid("此变更影响可用线路，请先确认影响范围"));
    }
    for change in &changes {
        let id = change["id"].as_str().ok_or_else(Error::internal)?;
        let a = &change["after"];
        if action == "label" {
            if a["label"] == "" {
                labels
                    .as_object_mut()
                    .ok_or_else(Error::internal)?
                    .remove(id);
            } else {
                labels[id] = a["label"].clone();
            }
        } else {
            let n = db.execute(
                "UPDATE channels SET enabled=?,timeout=?,parallel=?,
                    limits=json_set(limits,'$.rpm',?,'$.tpm',?),version=version+1
                    WHERE id=? AND version=? AND NOT archived",
                params![
                    a["enabled"].as_bool(),
                    a["timeout"].as_i64(),
                    a["parallel"].as_i64(),
                    a["rpm"].as_i64(),
                    a["tpm"].as_i64(),
                    id,
                    a["version"].as_i64()
                ],
            )?;
            if n != 1 {
                return Err(Error::conflict());
            }
        }
        db.audit(
            actor,
            "channel.bulk",
            id,
            json!({
                "action":action,"changes":patch,"review":signature,"version":a["version"],
                "offline":effect["offline"].as_array().map_or(0,Vec::len),
                "restricted":effect["restrictedCount"]
            }),
        )?;
    }
    if action == "label" {
        db.set(LABELS, &labels)?;
    }
    Ok(json!({"updated":changes.len()}))
}
