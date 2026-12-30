//! On-demand configuration audit. Read local metadata only. Do not open the
//! credential vault or probe the network. The support file is deliberately
//! assembled from fixed labels, counters and booleans. Navigation targets
//! belong exclusively to the authenticated UI, never to that file.
use crate::{
    adapter::endpoint::Endpoint,
    catalog,
    db::{Store, now},
    error::Result,
    server::App,
};
use serde_json::{Value as V, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

const SAMPLE: usize = 6;
const SCOPE_LIMIT: usize = 2000;
const CATALOG_BYTES: usize = 4 * 1024 * 1024;

type ModelRoutes = BTreeMap<String, Vec<String>>;

#[derive(Default)]
struct Audit {
    counts: BTreeMap<&'static str, usize>,
    targets: BTreeMap<&'static str, Vec<V>>,
}
impl Audit {
    fn hit(&mut self, code: &'static str, id: &str, reason: &'static str) {
        *self.counts.entry(code).or_default() += 1;
        let samples = self.targets.entry(code).or_default();
        if !id.is_empty() && samples.len() < SAMPLE {
            samples.push(json!({"id":id,"reason":reason}));
        }
    }
    fn check(&mut self, bad: bool, code: &'static str) {
        if bad {
            self.hit(code, "", "");
        }
    }
}

fn st<'a>(v: &'a V, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}

#[derive(Default)]
struct Scope {
    models: HashSet<String>,
    channels: HashSet<String>,
}
impl Scope {
    fn covers(&self, name: &str, routes: &ModelRoutes) -> bool {
        (self.models.is_empty() || self.models.contains(name))
            && routes.get(name).is_some_and(|lanes| {
                self.channels.is_empty() || lanes.iter().any(|id| self.channels.contains(id))
            })
    }
    fn ready(&self, routes: &ModelRoutes, linked: &HashSet<&str>) -> bool {
        if self.models.is_empty() {
            self.channels.is_empty() || self.channels.iter().any(|id| linked.contains(id.as_str()))
        } else {
            self.models.iter().any(|name| self.covers(name, routes))
        }
    }
}

fn strings(v: &V) -> impl Iterator<Item = &str> {
    v.as_array().into_iter().flatten().filter_map(V::as_str)
}

// Inspect the intersection of project scopes and *configured* routes. An empty
// allowlist means all. A globally healthy alias can still be unreachable from
// a project that restricts its channels or a key restricted to disabled models.
fn permissions(db: &Store, at: i64, routes: &ModelRoutes, audit: &mut Audit) -> Result<bool> {
    if routes.is_empty() {
        return Ok(false);
    }
    let linked = routes
        .values()
        .flatten()
        .map(String::as_str)
        .collect::<HashSet<_>>();
    let mut scopes = HashMap::new();
    let mut blocked = HashSet::new();
    let projects = db.all(
        "SELECT p.id, coalesce(r.models,'[]') AS 'models:json',
                json_extract(c.value,'$.channels') AS 'channels:json'
           FROM projects p LEFT JOIN project_rules r ON r.project=p.id
           LEFT JOIN config c ON c.key='policy:'||p.id
          WHERE p.enabled AND (r.expires IS NULL OR r.expires>?1)
            AND (json_array_length(r.models)>0 OR json_array_length(c.value,'$.channels')>0)
          ORDER BY p.id LIMIT ?2",
        [at, (SCOPE_LIMIT + 1) as i64],
    )?;
    let limited = projects.len() > SCOPE_LIMIT;
    for row in projects.iter().take(SCOPE_LIMIT) {
        let scope = Scope {
            models: strings(&row["models"]).map(str::to_owned).collect(),
            channels: strings(&row["channels"]).map(str::to_owned).collect(),
        };
        let id = st(row, "id");
        if !scope.ready(routes, &linked) {
            let reason = if scope.models.is_empty()
                || scope.models.iter().any(|name| routes.contains_key(name))
            {
                "channels"
            } else {
                "models"
            };
            audit.hit("projectScope", id, reason);
            blocked.insert(id);
        }
        scopes.insert(id, scope);
    }
    // Avoid classifying a key with an uninspected project as unrestricted.
    if limited {
        return Ok(true);
    }
    let keys = db.all(
        "SELECT k.id,k.project,k.models AS 'models:json'
           FROM keys k JOIN projects p ON k.project=p.id
           LEFT JOIN project_rules r ON r.project=k.project
          WHERE k.enabled AND p.enabled AND k.revoked IS NULL AND json_array_length(k.models)>0
            AND (k.expires IS NULL OR k.expires>?1) AND (r.expires IS NULL OR r.expires>?1)
          ORDER BY k.id LIMIT ?2",
        [at, (SCOPE_LIMIT + 1) as i64],
    )?;
    let unrestricted = Scope::default();
    for k in keys.iter().take(SCOPE_LIMIT) {
        let project = st(k, "project");
        if blocked.contains(project) {
            continue;
        }
        let scope = scopes.get(project).unwrap_or(&unrestricted);
        if !strings(&k["models"]).any(|name| scope.covers(name, routes)) {
            audit.hit("keyScope", st(k, "id"), "");
        }
    }
    Ok(keys.len() > SCOPE_LIMIT)
}

// Decode one saved directory at a time, with a strict total budget. Absence
// from the catalog is only a clue, not grounds for declaring an outage.
fn catalog_gaps(
    db: &Store,
    expected: &BTreeMap<String, BTreeSet<String>>,
    audit: &mut Audit,
) -> Result<bool> {
    if expected.is_empty() {
        return Ok(false);
    }
    let mut statement = db.prepare_cached(
        "SELECT channel,latest FROM inventory i JOIN channels c ON c.id=i.channel
          WHERE c.enabled AND NOT c.archived AND i.latest IS NOT NULL AND i.error IS NULL
            AND coalesce(json_extract(c.limits,'$.profile'),'') NOT IN ('azure','azure-entra')
          ORDER BY channel",
    )?;
    let mut rows = statement.query([])?;
    let mut size = 0;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let Some(wanted) = expected.get(&id) else {
            continue;
        };
        let raw: String = row.get(1)?;
        size += raw.len();
        if size > CATALOG_BYTES {
            return Ok(true);
        }
        let models: HashSet<String> = serde_json::from_str(&raw).unwrap_or_default();
        if wanted.iter().any(|name| !models.contains(name)) {
            audit.hit("catalogGap", &id, "");
        }
    }
    Ok(false)
}

fn dangling(db: &Store, routes: &ModelRoutes, audit: &mut Audit) -> Result<()> {
    let page = db.setting("statusPage")?;
    if page["enabled"] == true {
        for service in page["services"].as_array().into_iter().flatten() {
            let model = st(service, "model");
            if !routes.contains_key(model) {
                audit.hit("statusPage", model, "");
            }
        }
    }
    let extensions = db.setting("extensions.live")?;
    for rule in extensions["rules"].as_array().into_iter().flatten() {
        if rule["enabled"] != true {
            continue;
        }
        let mut aliases = strings(&rule["models"]).peekable();
        if aliases.peek().is_some() && !aliases.any(|name| routes.contains_key(name)) {
            audit.hit("ruleScope", "", "");
        }
    }
    Ok(())
}

pub fn report(db: &Store, app: &App) -> Result<V> {
    let at = now();
    let mut audit = Audit::default();
    let channels = catalog::channels(db)?;
    let mut usable = HashSet::new();
    let mut reasons = HashMap::new();
    for channel in &channels {
        let id = st(channel, "id");
        let on = channel["enabled"] == true;
        let configured = channel["configured"] == true;
        if !configured {
            audit.hit("credentials", id, if on { "enabled" } else { "disabled" });
        }
        let base = st(channel, "url");
        let valid = app.net.normalize(base).is_ok()
            && Endpoint::bind(
                &app.net,
                st(channel, "provider"),
                base,
                st(&channel["limits"], "profile"),
                st(&channel["limits"], "quotaProject"),
            )
            .is_ok();
        if !valid {
            audit.hit("origin", id, "");
        }
        if on && configured && valid {
            usable.insert(id);
        } else {
            reasons.insert(
                id,
                if !configured {
                    "credentials"
                } else if !valid {
                    "origin"
                } else {
                    "disabled"
                },
            );
        }
    }
    audit.check(usable.is_empty(), "noChannels");
    let models=db.all(
        "SELECT name,lanes AS 'lanes:json',EXISTS(SELECT 1 FROM prices WHERE model=m.name) AS priced
           FROM models m WHERE enabled AND NOT archived ORDER BY name",[],
    )?;
    audit.check(models.is_empty(), "noModels");
    let mut routes = ModelRoutes::new();
    let mut expected = BTreeMap::<String, BTreeSet<String>>::new();
    for model in &models {
        let name = st(model, "name");
        if model["priced"] != 1 {
            audit.hit("noPrice", name, "");
            continue;
        }
        let mut lanes = vec![];
        let mut unavailable = "weight";
        let mut missing_cost = false;
        for lane in model["lanes"].as_array().into_iter().flatten() {
            if lane["weight"] == 0 {
                continue;
            }
            let id = st(lane, "channel");
            if !usable.contains(id) {
                unavailable = reasons.get(id).copied().unwrap_or("missing");
                continue;
            }
            missing_cost |= lane["cost"].is_null();
            lanes.push(id.to_owned());
            expected
                .entry(id.to_owned())
                .or_default()
                .insert(st(lane, "upstream").to_owned());
        }
        if lanes.is_empty() {
            audit.hit("noRoute", name, unavailable);
        } else {
            routes.insert(name.to_owned(), lanes);
            if missing_cost {
                audit.hit("noCost", name, "");
            }
        }
    }
    let partial_scope = permissions(db, at, &routes, &mut audit)?;
    let partial_inventory = catalog_gaps(db, &expected, &mut audit)?;
    dangling(db, &routes, &mut audit)?;
    let drafts = db.scalar("SELECT count(*) FROM model_drafts", [])?;
    audit.check(drafts > 0, "drafts");
    let mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
    #[cfg(feature = "sql-store")]
    let shared = !db.database_status.borrow().is_null();
    #[cfg(not(feature = "sql-store"))]
    let shared = false;
    let journal = match mode.as_str() {
        _ if shared => "shared",
        "wal" => "wal",
        "memory" => "memory",
        _ => "other",
    };
    let foreign_keys = db.scalar("PRAGMA foreign_keys", [])? == 1;
    let schema = db.scalar("PRAGMA user_version", [])?;
    let logical_bytes = db
        .scalar("PRAGMA page_count", [])?
        .saturating_mul(db.scalar("PRAGMA page_size", [])?);
    audit.check(
        !foreign_keys || (!app.cfg.demo && !shared && journal != "wal"),
        "storage",
    );
    let alerts = app.alerts.healthy();
    audit.check(!alerts, "worker");
    let recent = db.one(
        "SELECT count(*) total, count(*) FILTER(WHERE outcome='ok') ok,
                count(*) FILTER(WHERE outcome IN ('failed','partial')) failed,
                count(*) FILTER(WHERE status='pending') pending
           FROM requests WHERE started>=?1",
        [at - 300_000],
    )?;
    let incidents = db.scalar(
        "SELECT count(*) FROM incidents WHERE resolved IS NULL AND owner IS NULL AND muted IS NULL",
        [],
    )?;
    let snapshot = json!({
        "format":"niceapi-support-1","at":at,"release":env!("CARGO_PKG_VERSION"),
        "instance":{"demo":app.cfg.demo,"https":app.cfg.origin.as_deref().is_some_and(|s|s.starts_with("https://")),
            "maxBody":app.cfg.limit,"metrics":app.cfg.metrics.is_some(),"webhook":app.destination.is_some(),
            "proxy":!app.cfg.trusted.is_empty(),"alerts":alerts},
        "database":{"journal":journal,"schema":schema,"foreignKeys":foreign_keys,"logicalBytes":logical_bytes},
        "totals":{"channels":channels.len(),"readyChannels":usable.len(),"enabledModels":models.len(),
            "readyModels":routes.len(),"drafts":drafts,"openIncidents":incidents},
        "lastFiveMinutes":recent,
        "partial":{"permissions":partial_scope,"inventory":partial_inventory},
        "issues":audit.counts,
    });
    Ok(json!({"snapshot":snapshot,"targets":audit.targets}))
}
