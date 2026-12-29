//! Admin-only, opt-in upstream balances. Metadata reads never open a key
//! or call a provider. Observations do not change routing or wallet balances.
#[path = "vendor_balance_provider.rs"]
mod provider;

use super::exact;
use crate::{
    auth, catalog,
    db::{Store, now},
    error::{Error, Result, number, text},
    money,
    server::App,
};
use futures_util::{StreamExt, stream};
use provider::{Issue, Vendor};
use serde_json::{Value as V, json};
use std::collections::HashSet;
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

static RUN: Semaphore = Semaphore::const_new(1);
const READ: &str = "SELECT c.id,c.version,c.provider,c.url,c.enabled AS 'enabled:bool',
    json_extract(c.limits,'$.profile') profile,length(c.secret)>0 AS 'configured:bool',
    coalesce(e.value,'0') AS 'epoch:json',b.value AS 'snapshot:json'
    FROM channels c
    LEFT JOIN config e ON e.key='channel_epoch:'||c.id
    LEFT JOIN config b ON b.key='balance:'||c.id
    WHERE c.archived=0";
fn state(row: &V, vendor: Vendor) -> V {
    let v = &row["snapshot"];
    if v["epoch"] == row["epoch"] && v["vendor"] == vendor.label() {
        let mut current = v.clone();
        if row["enabled"] != true || v["manualVersion"] != row["version"] {
            // Do not let a later manual success revive an obsolete plan.
            if v["schedule"].is_object() {
                current["paused"] = json!("changed");
            }
            current["schedule"] = V::Null;
            current["manualVersion"] = V::Null;
        }
        return current;
    }
    json!({"epoch":row["epoch"],"vendor":vendor.label(),"revision":0})
}
fn threshold(last: &V, rule: &V) -> Option<bool> {
    if !rule.is_object() || last["scope"] != rule["scope"] {
        return None;
    }
    let v = last["entries"]
        .as_array()?
        .iter()
        .find(|x| x["currency"] == rule["currency"])?;
    Some(provider::read(&v["remaining"])? <= money::amount(&rule["amount"]).ok()?)
}
fn eligible(row: &V, v: &V) -> bool {
    row["enabled"] == true
        && v["manualVersion"] == row["version"]
        && v["last"]["at"].is_i64()
        && v["issue"].is_null()
}
fn public(row: &V, v: &V) -> V {
    let last = &v["last"];
    let low = threshold(last, &v["threshold"]);
    json!({"version":row["version"], "vendor":v["vendor"], "revision":v["revision"],
        "checked":v["checked"], "last":last,"issue":v["issue"],"failures":v["failures"],
        "threshold":v["threshold"], "low":low,"retryAt":v["retryAt"],
        "canSchedule":eligible(row,v),"paused":v["paused"],"automatic":v["automatic"]==true,
        "schedule":v["schedule"].as_object().map(|p| json!({"minutes":p["minutes"],"nextAt":p["nextAt"]}))})
}
pub(super) fn summary(db: &Store) -> Result<V> {
    let mut all = json!({});
    for row in db.all(READ, [])? {
        if row["configured"] == true
            && let Some(vendor) = Vendor::from_channel(&row)
        {
            let id = text(&row, "id", 128)?;
            all[id] = public(&row, &state(&row, vendor));
        }
    }
    Ok(all)
}
fn lookup(db: &Store, item: &V) -> Result<(V, Vendor, V)> {
    let id = text(item, "id", 128)?;
    let row = db.one(&format!("{READ} AND c.id=?"), [id])?;
    catalog::revision(&row, item)?;
    let vendor = Vendor::from_channel(&row)
        .filter(|_| row["configured"] == true)
        .ok_or_else(|| Error::new(400, "balance_unsupported", "仅支持已配置凭据的官方余额接口"))?;
    let v = state(&row, vendor);
    Ok((row, vendor, v))
}
pub fn configure(db: &Store, actor: &str, d: &V) -> Result<V> {
    exact(d, &["id", "version", "revision", "threshold", "minutes"])?;
    let id = text(d, "id", 128)?;
    let (row, _, mut v) = lookup(db, d)?;
    if d["revision"] != v["revision"] {
        return Err(Error::conflict());
    }
    let revision = number(&v, "revision", 0, 0, i64::MAX - 1)? + 1;
    let (action, detail) = if let Some(interval) = d.get("minutes") {
        if d.get("threshold").is_some() {
            return Err(Error::invalid("请分别保存定时检查和余额提醒"));
        }
        v["schedule"] = if interval.is_null() {
            V::Null
        } else {
            let minutes = number(d, "minutes", 0, 30, 1440)?;
            if !eligible(&row, &v) {
                return Err(Error::invalid("请启用渠道并先手动检查成功，再开启定时检查"));
            }
            json!({"minutes":minutes,"nextAt":now()+minutes*60_000,"generation":revision})
        };
        v["paused"] = V::Null;
        (
            "channel.balance.schedule",
            json!({"vendor":v["vendor"],"minutes":interval}),
        )
    } else {
        let threshold = match d.get("threshold").ok_or_else(Error::missing)? {
            V::Null => V::Null,
            rule => {
                exact(rule, &["currency", "scope", "amount"])?;
                if threshold(&v["last"], rule).is_none() {
                    return Err(Error::invalid(
                        "请使用最近查询到的币种和余额类型，填写有效的非负金额",
                    ));
                }
                json!({"currency":rule["currency"],"scope":rule["scope"],"amount":money::usd(money::amount(&rule["amount"])?)})
            }
        };
        v["threshold"] = threshold;
        (
            "channel.balance.threshold",
            json!({"vendor":v["vendor"],"threshold":v["threshold"]}),
        )
    };
    v["revision"] = json!(revision);
    db.set(&format!("balance:{id}"), &v)?;
    db.audit(actor, action, id, detail)?;
    Ok(public(&row, &v))
}

struct Source {
    item: V,
    vendor: Vendor,
    key: Zeroizing<String>,
}
impl Source {
    fn load(db: &Store, item: &V, vendor: Vendor) -> Result<Self> {
        let id = text(item, "id", 128)?;
        let sealed = db.one("SELECT secret FROM channels WHERE id=?", [id])?;
        let key = Zeroizing::new(
            db.vault
                .open(sealed["secret"].as_str().ok_or_else(Error::internal)?, id)?,
        );
        Ok(Self {
            item: item.clone(),
            vendor,
            key,
        })
    }
    async fn check(self, app: &App) -> (V, std::result::Result<V, Issue>) {
        let result = if self.key.is_empty() || !self.key.bytes().all(|b| b.is_ascii_graphic()) {
            Err(Issue::InvalidKey)
        } else {
            self.vendor.check(&app.net, &self.key).await
        };
        (self.item, result)
    }
}
fn prepare(db: &Store, d: &V) -> Result<Vec<Source>> {
    exact(d, &["items"])?;
    let items = d["items"]
        .as_array()
        .filter(|a| (1..=12).contains(&a.len()))
        .ok_or_else(|| Error::invalid("每批请选择 1 至 12 条渠道"))?;
    let mut seen = HashSet::new();
    items
        .iter()
        .map(|item| {
            exact(item, &["id", "version"])?;
            let id = text(item, "id", 128)?;
            if !seen.insert(id) {
                return Err(Error::invalid("不可重复选择渠道"));
            }
            let (_, vendor, state) = lookup(db, item)?;
            if state["retryAt"].as_i64().unwrap_or_default() > now() {
                return Err(Error::new(
                    429,
                    "balance_cooldown",
                    "刚刚检查过余额，请稍后再试",
                ));
            }
            Source::load(db, item, vendor)
        })
        .collect()
}
enum Trigger<'a> {
    Manual(&'a str),
    Scheduled(&'a V),
}
fn record(
    db: &Store,
    trigger: Trigger<'_>,
    item: &V,
    result: std::result::Result<V, Issue>,
) -> Result<V> {
    let id = text(item, "id", 128)?;
    let (row, _, mut v) = lookup(db, item)?;
    let (actor, automatic) = match trigger {
        Trigger::Manual(actor) => (actor, false),
        Trigger::Scheduled(plan) => {
            if v["schedule"] != *plan || !plan.is_object() {
                // A stop or interval change while in flight wins over this run.
                return Err(Error::conflict());
            }
            ("system", true)
        }
    };
    let t = now();
    let mut cooldown = 15_000;
    match result {
        Ok(mut data) => {
            data["at"] = json!(t);
            v["last"] = data;
            v["issue"] = V::Null;
            v["failures"] = json!(0);
            if !automatic {
                v["manualVersion"] = row["version"].clone();
                v["paused"] = V::Null;
            }
        }
        Err(issue) => {
            if issue == Issue::Limited {
                cooldown = 60_000
            }
            v["issue"] = json!(issue.code());
            v["failures"] = json!(v["failures"].as_u64().unwrap_or_default().saturating_add(1));
        }
    }
    if let Some(minutes) = v["schedule"]["minutes"].as_i64() {
        let failures = v["failures"].as_u64().unwrap_or_default();
        if matches!(v["issue"].as_str(), Some("credential" | "denied")) || failures >= 5 {
            v["paused"] = json!("failed");
            v["schedule"] = V::Null;
            v["manualVersion"] = V::Null;
        } else {
            let pause = (minutes * (1_i64 << failures)).min(1440);
            v["schedule"]["nextAt"] = json!(t + pause * 60_000);
        }
    }
    v["automatic"] = json!(automatic);
    v["checked"] = json!(t);
    v["retryAt"] = json!(t + cooldown);
    v["revision"] = json!(number(&v, "revision", 0, 0, i64::MAX - 1)? + 1);
    db.set(&format!("balance:{id}"), &v)?;
    let view = public(&row, &v);
    db.audit(
        actor,
        "channel.balance.check",
        id,
        json!({"vendor":v["vendor"],"issue":v["issue"],"low":view["low"],"automatic":automatic,"paused":v["paused"]}),
    )?;
    Ok(json!({"id":id,"balance":view}))
}
pub async fn run(app: &App, hash: String, csrf: String, d: V) -> Result<V> {
    let demo = app.cfg.demo;
    let (_permit, actor, sources) = app
        .db
        .call(move |db| {
            let s = auth::require(db, &hash, Some(&csrf))?;
            s.admin()?;
            if demo {
                return Err(Error::forbidden());
            }
            let permit = RUN
                .try_acquire()
                .map_err(|_| Error::new(429, "balance_busy", "已有余额检查正在执行"))?;
            Ok((permit, s.name, prepare(db, &d)?))
        })
        .await?;
    let rows = stream::iter(sources)
        .map(|source| {
            let actor = actor.clone();
            async move {
                let (item, result) = source.check(app).await;
                let id = item["id"].clone();
                match app
                    .db
                    .write(move |db| record(db, Trigger::Manual(&actor), &item, result))
                    .await
                {
                    Ok(v) => v,
                    Err(e) => json!({"id":id,"error":e.code}),
                }
            }
        })
        .buffered(4)
        .collect::<Vec<_>>()
        .await;
    Ok(json!({"rows":rows}))
}

// Only consider explicitly opted-in channels. The narrow key range avoids
// scanning unrelated configuration, and an idle tick never opens a key.
fn reserve(db: &Store, at: i64) -> Result<Option<(Source, V)>> {
    let Some(item) = db.find(
        "SELECT c.id,c.version FROM config b JOIN channels c ON c.id=substr(b.key,9)
         WHERE b.key GLOB 'balance:*' AND c.archived=0 AND c.enabled=1
         AND json_extract(b.value,'$.manualVersion')=c.version
         AND json_extract(b.value,'$.schedule.nextAt')<=?1
         AND json_extract(b.value,'$.schedule.minutes') BETWEEN 30 AND 1440
         AND coalesce(json_extract(b.value,'$.retryAt'),0)<=?1
         ORDER BY json_extract(b.value,'$.schedule.nextAt'),c.id LIMIT 1",
        [at],
    )?
    else {
        return Ok(None);
    };
    let (row, vendor, mut v) = lookup(db, &item)?;
    if row["enabled"] != true || v["manualVersion"] != row["version"] || !v["last"]["at"].is_i64() {
        return Ok(None);
    }
    let id = text(&item, "id", 128)?;
    let minutes = number(&v["schedule"], "minutes", 0, 30, 1440)?;
    // Reserve the slot before network I/O. A restart cannot cause a burst of
    // retries. Never hold a DB handle or transaction over the network.
    v["schedule"]["nextAt"] = json!(at + minutes * 60_000);
    db.set(&format!("balance:{id}"), &v)?;
    let plan = v["schedule"].take();
    match Source::load(db, &item, vendor) {
        Ok(source) => Ok(Some((source, plan))),
        Err(_) => {
            record(db, Trigger::Scheduled(&plan), &item, Err(Issue::InvalidKey))?;
            Ok(None)
        }
    }
}

/// Called from the existing monitor loop. One due channel per tick and no
/// parallel manual batch, even after a long period of downtime.
pub async fn due(app: &App) -> Result<()> {
    if app.cfg.demo {
        return Ok(());
    }
    let Ok(_permit) = RUN.try_acquire() else {
        return Ok(());
    };
    let Some((source, plan)) = app.db.write(|db| reserve(db, now())).await? else {
        return Ok(());
    };
    let (item, result) = source.check(app).await;
    app.db
        .write(
            move |db| match record(db, Trigger::Scheduled(&plan), &item, result) {
                Ok(_) => Ok(()),
                Err(e) if e.status.is_client_error() => Ok(()),
                Err(e) => Err(e),
            },
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::network::Network;

    #[test]
    fn provider_failure_preserves_original_success_and_rotation_discards_it() {
        let db = Store::demo("UTC").unwrap();
        let net = Network::new("", false).unwrap();
        let mut d = json!({"name":"Kimi test","provider":"openai","url":"https://api.moonshot.cn/v1","apiKey":"private-credential"});
        let created = catalog::save_channel(&db, &net, "test", None, &d).unwrap();
        let id = created["id"].as_str().unwrap();
        let batch = json!({"items":[created]});
        let source = prepare(&db, &batch).unwrap();
        assert_eq!(source[0].vendor, Vendor::KimiCn);
        assert_eq!(*source[0].key, "private-credential");
        let snapshot = json!({"scope":"account","entries":[{"currency":"CNY","remaining":"10"}]});
        let saved = record(&db, Trigger::Manual("test"), &created, Ok(snapshot)).unwrap();
        let mut form = json!({"id":id,"version":1,"revision":1,"threshold":{"scope":"account","currency":"USD","amount":"10"}});
        assert!(configure(&db, "test", &form).is_err());
        form["threshold"]["currency"] = json!("CNY");
        form["threshold"]["scope"] = json!("key");
        assert!(configure(&db, "test", &form).is_err());
        form["threshold"]["scope"] = json!("account");
        assert_eq!(configure(&db, "test", &form).unwrap()["low"], true);
        assert!(configure(&db, "test", &form).is_err());
        let fail = record(
            &db,
            Trigger::Manual("test"),
            &created,
            Err(Issue::Transport),
        )
        .unwrap();
        assert_eq!(fail["balance"]["last"], saved["balance"]["last"]);
        assert_eq!(fail["balance"]["issue"], "network");
        assert_eq!(fail["balance"]["failures"], 1);
        assert!(prepare(&db, &batch).is_err());
        assert!(
            !summary(&db)
                .unwrap()
                .to_string()
                .contains("private-credential")
        );
        d["version"] = json!(1);
        d["apiKey"] = json!("other-credential");
        catalog::save_channel(&db, &net, "test", Some(id), &d).unwrap();
        let new = summary(&db).unwrap();
        assert!(new[id]["last"].is_null() && new[id]["threshold"].is_null());
        assert!(record(&db, Trigger::Manual("test"), &created, Err(Issue::Limited)).is_err());
        assert!(prepare(&db, &batch).is_err());
        assert_eq!(new[id]["revision"], 0);
    }

    #[test]
    fn automatic_checks_require_manual_success_back_off_and_stop() {
        let db = Store::demo("UTC").unwrap();
        let net = Network::new("", false).unwrap();
        let channel = json!({"name":"DS","provider":"openai","url":"https://api.deepseek.com/v1","apiKey":"offline-key"});
        let item = catalog::save_channel(&db, &net, "test", None, &channel).unwrap();
        let id = item["id"].as_str().unwrap();
        let success = json!({"scope":"account","entries":[{"currency":"CNY","remaining":"10"}]});
        let schedule = |minutes: V| {
            let v = &summary(&db).unwrap()[id];
            configure(
                &db,
                "test",
                &json!({"id":id, "version":v["version"],"revision":v["revision"],"minutes":minutes}),
            )
        };
        assert!(schedule(json!(30)).is_err());
        let manual = record(&db, Trigger::Manual("test"), &item, Ok(success.clone())).unwrap();
        assert_eq!(manual["balance"]["canSchedule"], true);
        assert!(reserve(&db, now() + 86_400_000).unwrap().is_none());
        for bad in [json!(0), json!(29), json!(1441), json!(30.1), json!("30")] {
            assert!(schedule(bad).is_err());
        }
        let mut view = schedule(json!(30)).unwrap();
        for n in 1..=5 {
            let at = view["schedule"]["nextAt"].as_i64().unwrap();
            assert!(reserve(&db, at - 1).unwrap().is_none());
            let (source, plan) = reserve(&db, at).unwrap().unwrap();
            assert_eq!(source.vendor, Vendor::DeepSeek);
            assert_eq!(source.item, item);
            assert!(reserve(&db, at).unwrap().is_none());
            let r = record(&db, Trigger::Scheduled(&plan), &item, Err(Issue::Transport)).unwrap();
            view = r["balance"].clone();
            assert_eq!(view["failures"], n);
            assert_eq!(view["automatic"], true);
            assert_eq!(view["last"], manual["balance"]["last"]);
            if n < 5 {
                assert_eq!(
                    view["schedule"]["nextAt"].as_i64().unwrap()
                        - view["checked"].as_i64().unwrap(),
                    (1_i64 << n) * 1_800_000
                );
            }
        }
        assert_eq!(view["paused"], "failed");
        assert!(view["schedule"].is_null());
        assert!(schedule(json!(30)).is_err());
        assert!(reserve(&db, now() + 86_400_000).unwrap().is_none());
        record(&db, Trigger::Manual("test"), &item, Ok(success)).unwrap();
        let v = schedule(json!(1440)).unwrap();
        let (_, plan) = reserve(&db, v["schedule"]["nextAt"].as_i64().unwrap())
            .unwrap()
            .unwrap();
        let denied = record(&db, Trigger::Scheduled(&plan), &item, Err(Issue::Denied)).unwrap();
        assert!(denied["balance"]["schedule"].is_null());
        assert_eq!(denied["balance"]["failures"], 1);
        assert!(schedule(json!(30)).is_err());
    }

    #[test]
    fn stop_or_change_wins_over_inflight_and_rotation_never_inherits_consent() {
        let db = Store::demo("UTC").unwrap();
        let net = Network::new("", false).unwrap();
        let mut d = json!({"name":"Kimi","provider":"openai","url":"https://api.moonshot.cn/v1","apiKey":"offline-only"});
        let item = catalog::save_channel(&db, &net, "test", None, &d).unwrap();
        let id = item["id"].as_str().unwrap();
        let success = json!({"scope":"account","entries":[{"currency":"CNY","remaining":"3.14"}]});
        record(&db, Trigger::Manual("test"), &item, Ok(success.clone())).unwrap();
        let mut form = json!({"id":id,"version":1,"revision":1,"minutes":60});
        let v = configure(&db, "test", &form).unwrap();
        let at = v["schedule"]["nextAt"].as_i64().unwrap();
        let (_, plan) = reserve(&db, at).unwrap().unwrap();
        form["minutes"] = V::Null;
        form["revision"] = json!(2);
        let off = configure(&db, "test", &form).unwrap();
        assert!(off["schedule"].is_null());
        assert!(record(&db, Trigger::Scheduled(&plan), &item, Err(Issue::Denied)).is_err());
        assert!(reserve(&db, at + 86_400_000).unwrap().is_none());
        form["minutes"] = json!(60);
        form["revision"] = json!(3);
        let v = configure(&db, "test", &form).unwrap();
        let (_, plan) = reserve(&db, v["schedule"]["nextAt"].as_i64().unwrap())
            .unwrap()
            .unwrap();
        let r = record(&db, Trigger::Scheduled(&plan), &item, Ok(success.clone())).unwrap();
        assert_eq!(r["balance"]["automatic"], true);
        assert_eq!(r["balance"]["schedule"]["minutes"], 60);
        assert_eq!(r["balance"]["last"]["entries"], success["entries"]);
        d["version"] = json!(1);
        d["apiKey"] = json!("rotated-offline-key");
        catalog::save_channel(&db, &net, "test", Some(id), &d).unwrap();
        assert!(reserve(&db, at + 86_400_000).unwrap().is_none());
        let fresh = summary(&db).unwrap();
        assert_eq!(fresh[id]["canSchedule"], false);
        assert!(fresh[id]["schedule"].is_null());
        assert!(fresh[id]["last"].is_null());
        assert!(record(&db, Trigger::Scheduled(&plan), &item, Ok(success)).is_err());
        assert!(
            !db.all("SELECT detail FROM audit", [])
                .unwrap()
                .iter()
                .any(|v| v.to_string().contains("offline-key"))
        );
    }
}
