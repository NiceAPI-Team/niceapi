//! Provider catalog discovery is a read-only GET. It never publishes a model.
use crate::{
    adapter, auth, catalog,
    db::{Store, now},
    error::{Error, Result, flag, number, strings, text},
    server::App,
};
use futures_util::{StreamExt, stream};
use rusqlite::params;
use serde_json::{Value as V, json};
use std::{
    collections::BTreeSet,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

fn state(db: &Store, id: &str) -> Result<V> {
    let row=db.find("SELECT minutes,due,checked,latency,error,failures,confirmed AS 'confirmed:json',latest AS 'latest:json',items,added,removed,history AS 'history:json',revision FROM inventory WHERE channel=?",[id])?;
    Ok(row.unwrap_or_else(
        || json!({"minutes":0,"revision":0,"failures":0,"history":[],"added":0,"removed":0}),
    ))
}
fn names(v: &V) -> BTreeSet<&str> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_str)
        .collect()
}
pub fn detail(db: &Store, id: &str) -> Result<V> {
    let c = db.one(
        "SELECT name,version,json_extract(limits,'$.profile') profile FROM channels WHERE id=? AND archived=0",
        [id],
    )?;
    let row = state(db, id)?;
    let linked=db.all("SELECT DISTINCT json_extract(l.value,'$.upstream') model FROM models m,json_each(m.lanes) l WHERE json_extract(l.value,'$.channel')=? AND m.enabled=1 AND m.archived=0 AND json_extract(l.value,'$.weight')>0",[id])?;
    let latest = names(&row["latest"]);
    let base = names(&row["confirmed"]);
    // Azure lists models, not deployments. A deployment alias missing from
    // this result does not imply that the deployment disappeared.
    let deployments = matches!(c["profile"].as_str(), Some("azure" | "azure-entra"));
    let missing = if deployments || row["latest"].is_null() {
        vec![]
    } else {
        linked
            .iter()
            .filter_map(|i| i["model"].as_str())
            .filter(|s| !latest.contains(s))
            .collect::<Vec<_>>()
    };
    Ok(
        json!({"name":c["name"],"channel":id,"version":c["version"],"checked":row["checked"],"minutes":row["minutes"],"next":row["due"],"latency":row["latency"],"items":row["items"],"error":row["error"],"failures":row["failures"],"history":row["history"],"revision":row["revision"],"models":latest,"missing":missing,"added":latest.difference(&base).collect::<Vec<_>>(),"removed":base.difference(&latest).collect::<Vec<_>>()}),
    )
}
pub fn configure(db: &Store, actor: &str, data: &V) -> Result<V> {
    let id = text(data, "channel", 128)?;
    let ch = db.one(
        "SELECT version,enabled FROM channels WHERE id=? AND archived=0",
        [id],
    )?;
    catalog::revision(&ch, data)?;
    let current = state(db, id)?;
    if data["revision"] != current["revision"] {
        return Err(Error::conflict());
    }
    let minutes = number(data, "minutes", 0, 0, 1440)?;
    if !matches!(minutes, 0 | 10 | 30 | 60 | 360 | 1440) {
        return Err(Error::invalid("请选择受支持的检查间隔"));
    }
    let due = (minutes > 0).then_some(now() + minutes * 60_000);
    let ack = data["confirmed"] == true || data["ack"] == true;
    db.execute("INSERT INTO inventory(channel,minutes,due,revision) VALUES(?1,?2,?3,1) ON CONFLICT(channel) DO UPDATE SET minutes=?2,due=?3,confirmed=CASE WHEN ?4 THEN latest ELSE confirmed END,added=CASE WHEN ?4 THEN 0 ELSE added END,removed=CASE WHEN ?4 THEN 0 ELSE removed END,revision=revision+1",params![id,minutes,due,ack])?;
    db.audit(
        actor,
        "inventory.configure",
        id,
        json!({"minutes":minutes,"accepted":ack}),
    )?;
    detail(db, id)
}
struct Source {
    id: String,
    version: i64,
    provider: String,
    profile: String,
    quota_project: String,
    base: String,
    key: Zeroizing<String>,
}
fn load(db: &Store, id: &str, version: i64) -> Result<Source> {
    let ch = db.one(
        "SELECT version,provider,url,secret,limits AS 'limits:json' FROM channels WHERE id=? AND archived=0",
        [id],
    )?;
    if ch["version"] != version {
        return Err(Error::conflict());
    }
    let key = Zeroizing::new(
        db.vault
            .open(ch["secret"].as_str().ok_or_else(Error::internal)?, id)?,
    );
    Ok(Source {
        id: id.into(),
        version,
        provider: text(&ch, "provider", 32)?.into(),
        profile: ch["limits"]["profile"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        quota_project: ch["limits"]["quotaProject"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        base: text(&ch, "url", 500)?.into(),
        key,
    })
}
async fn fetch(app: &App, src: &Source) -> Result<BTreeSet<String>> {
    crate::adapter::endpoint::check_inventory(&src.profile)?;
    let endpoint = adapter::endpoint::Endpoint::bind(
        &app.net,
        &src.provider,
        &src.base,
        &src.profile,
        &src.quota_project,
    )?;
    let mut list = BTreeSet::new();
    let mut next = String::new();
    let mut seen_pages = BTreeSet::new();
    for _ in 0..6 {
        let mut req = app
            .net
            .client(&src.base)?
            .get(endpoint.catalog_url())
            .timeout(Duration::from_secs(10));
        if src.provider == "gemini" {
            req = req.query(&[("pageSize", "500")]);
            if !next.is_empty() {
                req = req.query(&[("pageToken", &next)])
            }
        }
        if src.provider == "anthropic" {
            req = req.query(&[("limit", "500")]);
            if !next.is_empty() {
                req = req.query(&[("after_id", &next)])
            }
        }
        let res = endpoint
            .authorize(req, &src.key)?
            .send()
            .await
            .map_err(adapter::transport)?;
        if !res.status().is_success() {
            return Err(adapter::status(res.status().as_u16()));
        }
        let v: V = serde_json::from_slice(&adapter::limited(res, 4 * 1024 * 1024).await?)
            .map_err(|_| adapter::invalid())?;
        let items = v["data"]
            .as_array()
            .or_else(|| v["models"].as_array())
            .or_else(|| v.as_array())
            .ok_or_else(adapter::invalid)?;
        for row in items {
            let Some(s) = row
                .as_str()
                .or_else(|| row["id"].as_str())
                .or_else(|| row["name"].as_str())
                .or_else(|| {
                    (src.profile == "ollama")
                        .then(|| row["model"].as_str())
                        .flatten()
                })
            else {
                continue;
            };
            let name = s.strip_prefix("models/").unwrap_or(s);
            if catalog::model_name(name).is_err()
                || (!src.key.is_empty() && s.contains(src.key.as_str()))
                || [
                    "sk-",
                    "nk_",
                    "ghp_",
                    "gho_",
                    "github_pat_",
                    "AIza",
                    "Bearer",
                ]
                .iter()
                .any(|k| name.contains(k) && name.len() >= 15)
            {
                continue;
            }
            list.insert(name.to_owned());
            if list.len() > 5000 {
                return Err(Error::new(502, "catalog_limit", "上游目录超过 5000 个模型"));
            }
        }
        let token = match src.provider.as_str() {
            "gemini" if !v["nextPageToken"].is_null() => {
                v["nextPageToken"].as_str().ok_or_else(adapter::invalid)?
            }
            "anthropic" if v["has_more"] == true => v["last_id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(adapter::invalid)?,
            _ => return Ok(list),
        };
        if token.is_empty() {
            return Ok(list);
        }
        // An incomplete catalog must not be presented as a mass removal.
        if token.len() > 2048 || !seen_pages.insert(token.to_owned()) {
            return Err(adapter::invalid());
        }
        next = token.to_owned()
    }
    Err(Error::new(502, "catalog_limit", "上游分页过多，已停止读取"))
}
fn record(
    db: &Store,
    actor: &str,
    src: &Source,
    result: &Result<BTreeSet<String>>,
    elapsed: i64,
) -> Result<V> {
    let id = &src.id;
    if !db.exists(
        "SELECT 1 FROM channels WHERE id=? AND version=? AND archived=0",
        params![id, src.version],
    )? {
        return Err(Error::conflict());
    }
    let r = state(db, id)?;
    let t = now();
    let minutes = r["minutes"].as_i64().unwrap_or(0);
    let due = (minutes > 0).then_some(t + minutes * 60_000);
    let mut history = r["history"].as_array().cloned().unwrap_or_default();
    let error = result.as_ref().err().map(|e| e.code);
    let latency = result.is_ok().then_some(elapsed);
    let latest = if let Ok(list) = result {
        json!(list)
    } else {
        r["latest"].clone()
    };
    let confirmed = if r["confirmed"].is_null() {
        &latest
    } else {
        &r["confirmed"]
    };
    let base = names(confirmed);
    let current = names(&latest);
    let failures = if result.is_ok() {
        0
    } else {
        r["failures"].as_i64().unwrap_or(0) + 1
    };
    history.push(json!({"at":t,"latency":latency,"error":error,"items":result.as_ref().ok().map(BTreeSet::len)}));
    if history.len() > 30 {
        history.drain(0..history.len() - 30);
    }
    db.execute("INSERT INTO inventory(channel,minutes,due,checked,latency,error,failures,confirmed,latest,items,added,removed,history,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)
     ON CONFLICT(channel) DO UPDATE SET due=excluded.due,checked=excluded.checked,latency=excluded.latency,error=excluded.error,failures=excluded.failures,confirmed=excluded.confirmed,latest=excluded.latest,items=excluded.items,added=excluded.added,removed=excluded.removed,history=excluded.history,revision=revision+1",
     params![id,minutes,due,t,latency,error,failures,confirmed.as_array().map(|_|confirmed.to_string()),latest.as_array().map(|_|latest.to_string()),latest.as_array().map(|v|v.len() as i64),current.difference(&base).count() as i64,base.difference(&current).count() as i64,json!(history).to_string()])?;
    if actor != "system" {
        db.audit(
            actor,
            "channel.discover",
            id,
            json!({"error":error,"latency":latency,"items":current.len()}),
        )?;
    }
    detail(db, id)
}
async fn check(app: &App, actor: String, source: Source) -> Result<V> {
    let t = Instant::now();
    let found = fetch(app, &source).await;
    app.db
        .write(move |db| {
            let v = record(db, &actor, &source, &found, t.elapsed().as_millis() as i64)?;
            Ok(found.map(|_| v))
        })
        .await?
}
pub async fn run(app: &App, hash: String, csrf: String, path: &str, d: V) -> Result<V> {
    let single = path
        .strip_prefix("channels/")
        .and_then(|v| v.strip_suffix("/discover"))
        .map(str::to_owned);
    let batch = single.is_none();
    let compact = batch && flag(&d, "compact", false)?;
    let (actor, sources) = app
        .db
        .call(move |db| {
            let s = auth::require(db, &hash, Some(&csrf))?;
            s.admin()?;
            let mut sources = vec![];
            if let Some(id) = single {
                sources.push(load(db, &id, number(&d, "version", 0, 1, i64::MAX)?)?)
            } else {
                for id in strings(&d["channels"], 12)? {
                    let v = db.scalar(
                        "SELECT version FROM channels WHERE id=? AND archived=0",
                        [&id],
                    )?;
                    if d.get("versions").is_some() && d["versions"][&id] != v {
                        return Err(Error::conflict());
                    }
                    sources.push(load(db, &id, v)?);
                }
                if sources.is_empty() {
                    return Err(Error::invalid("请选择需要拉取目录的渠道"));
                }
            }
            Ok((s.name, sources))
        })
        .await?;
    if !batch {
        let source = sources.into_iter().next().ok_or_else(Error::internal)?;
        return check(app, actor, source).await;
    }
    // Bounded fan-out keeps large provider responses from multiplying memory,
    // preserves selection order, and lets independent slow providers overlap.
    let results = stream::iter(sources)
        .map(|source| {
            let actor = actor.clone();
            async move {
                let id = source.id.clone();
                match check(app, actor, source).await {
                    Ok(v) if compact => {
                        let count = |k: &str| v[k].as_array().map_or(0, Vec::len);
                        json!({"channel":id,"items":count("models"),"addedCount":count("added"),
                              "removedCount":count("removed"),"missingCount":count("missing")})
                    }
                    Ok(v) => v,
                    Err(e) => json!({"channel":id,"error":e.code}),
                }
            }
        })
        .buffered(3)
        .collect::<Vec<_>>()
        .await;
    Ok(json!({"results":results}))
}
pub async fn due(app: &App) -> Result<()> {
    let source=app.db.write(|db|{
        let Some(r)=db.find("SELECT i.channel,c.version FROM inventory i JOIN channels c ON i.channel=c.id WHERE i.minutes>0 AND i.due<=? AND c.enabled AND c.archived=0 ORDER BY i.due LIMIT 1",[now()])?else{return Ok(None)};
        let id=text(&r,"channel",128)?;
        db.execute("UPDATE inventory SET due=?+minutes*60000 WHERE channel=?",params![now(),id])?;
        Ok(Some(load(db,id,r["version"].as_i64().unwrap_or_default())?))
    }).await?;
    if let Some(s) = source {
        let _ = check(app, "system".into(), s).await;
    }
    Ok(())
}
