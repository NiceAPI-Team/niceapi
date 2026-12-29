//! Versioned site publishing. Only a filtered projection leaves the admin API.
//! Delivery is derived from server time and the authenticated account. No jobs,
//! server-side link fetching or markup rendering are needed.
use crate::{
    auth::Session,
    catalog,
    crypto::{id, sha},
    db::{Store, now},
    error::{Error, Result, choice, flag, strings, text},
    status::clean,
};
use serde_json::{Value as V, json};
use std::collections::HashSet;
use url::{Host, Url};

#[path = "reminders.rs"]
mod member_alerts;
pub(crate) use member_alerts::{reminders, save_reminders};

const PAGE: &str = "landingPage";
const PREVIOUS: &str = "site:previous";
const LINKS: &[&str] = &["help", "support", "terms", "privacy"];
const MAX_NEWS: usize = 16;

fn stored(db: &Store) -> Result<V> {
    let v = db.setting(PAGE)?;
    Ok(if v.is_null() {
        json!({"version":0,"published":false,"name":"","intro":"","notice":"","models":[]})
    } else {
        v
    })
}

fn notice_count(site: &V) -> usize {
    site["notices"].as_array().map_or(0, Vec::len)
        + usize::from(site["notice"].as_str().is_some_and(|s| !s.is_empty()))
}

pub(crate) fn settings(db: &Store) -> Result<V> {
    let mut v = stored(db)?;
    let previous = db.setting(PREVIOUS)?;
    if !previous.is_null() {
        v["previous"] = json!({
            "version":previous["version"],"published":previous["published"],
            "updated":previous["updated"],"name":previous["name"],
            "modelCount":previous["models"].as_array().map_or(0,Vec::len),
            "noticeCount":notice_count(&previous)
        });
    }
    Ok(v)
}

fn raw<'a>(d: &'a V, key: &str) -> Result<&'a str> {
    d.get(key).map_or(Ok(""), |v| {
        v.as_str()
            .map(str::trim)
            .ok_or_else(|| Error::invalid("请使用纯文本"))
    })
}

fn plain(s: &str, limit: usize) -> Result<&str> {
    if s.contains(['<', '>'])
        || s.chars()
            .any(|c| matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
    {
        return Err(Error::invalid("请使用纯文本，不支持标签或方向控制符"));
    }
    clean(s, limit)
}

fn checked_link(raw: &str) -> Result<String> {
    let invalid =
        || Error::invalid("请填写公开的 HTTPS 网页地址，使用域名且不含登录信息、端口或查询参数");
    let s = plain(raw, 480)?;
    if !s.to_ascii_lowercase().starts_with("https://")
        || s.contains(['?', '\\', '@'])
        || s.chars().any(char::is_whitespace)
    {
        return Err(invalid());
    }
    let url = Url::parse(s).map_err(|_| invalid())?;
    let Some(Host::Domain(domain)) = url.host() else {
        return Err(invalid());
    };
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.as_str().len() > 480
        || domain.len() > 253
        || !domain.contains('.')
        || [".localhost", ".local", ".internal", ".home.arpa", ".lan"]
            .iter()
            .any(|x| domain.ends_with(x))
        || domain.split('.').any(|part| {
            part.is_empty()
                || part.len() > 63
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err(invalid());
    }
    Ok(url.to_string())
}

fn checked_links(links: &V) -> Result<V> {
    let mut out = json!({});
    if links.is_null() {
        return Ok(out);
    }
    let Some(obj) = links.as_object() else {
        return Err(Error::invalid("请检查帮助链接格式"));
    };
    for key in obj.keys() {
        choice(key, LINKS)?;
        let url = raw(links, key)?;
        if !url.is_empty() {
            out[key] = json!(checked_link(url)?)
        }
    }
    Ok(out)
}

fn timestamp(n: &V) -> Result<Option<i64>> {
    if n.is_null() {
        return Ok(None);
    }
    n.as_i64()
        .filter(|v| (1..=253_402_300_799_999).contains(v))
        .map(Some)
        .ok_or_else(|| Error::invalid("请检查公告生效或到期时间"))
}

fn checked_notices(db: &Store, old: &V, list: &V, links: &V, t: i64) -> Result<Vec<V>> {
    if list.is_null() {
        return Ok(Vec::new());
    }
    let rows = list
        .as_array()
        .filter(|a| a.len() <= MAX_NEWS)
        .ok_or_else(|| Error::invalid("最多保存 16 条公告，请清理已到期的内容"))?;
    let mut ids = HashSet::new();
    let mut out = Vec::new();
    for row in rows {
        let existing = raw(row, "id")?;
        let prev = if existing.is_empty() {
            None
        } else {
            if !ids.insert(existing) {
                return Err(Error::invalid("公告重复，请核对后保存"));
            }
            Some(
                old.as_array()
                    .and_then(|items| items.iter().find(|it| it["id"] == existing))
                    .ok_or_else(Error::conflict)?,
            )
        };
        let title = plain(text(row, "title", 56)?, 56)?;
        let message = raw(row, "text")?.replace("\r\n", "\n");
        if message.is_empty() || message.lines().count() > 20 {
            return Err(Error::invalid("请填写公告正文，最多 20 行"));
        }
        plain(&message.replace('\n', " "), 720)?;
        let action = raw(row, "action")?;
        if !action.is_empty() && (!LINKS.contains(&action) || !links[action].is_string()) {
            return Err(Error::invalid("请先设置公告使用的帮助或服务链接"));
        }
        let scope = choice(
            text(row, "scope", 12)?,
            &["all", "public", "signed", "admin", "project"],
        )?;
        let project = if scope == "project" {
            let pid = text(row, "project", 96)?;
            if !db.exists("SELECT 1 FROM projects WHERE id=?", [pid])? {
                return Err(Error::invalid("公告的目标项目不存在，请重新选择"));
            }
            pid
        } else {
            ""
        };
        let start = timestamp(&row["start"])?;
        let end = timestamp(&row["end"])?;
        if let Some((a, b)) = start.zip(end)
            && a >= b
        {
            return Err(Error::invalid("公告到期时间应晚于生效时间"));
        }
        let mut entry = json!({
            "id":prev.map_or_else(||id("news"),|p|p["id"].as_str().unwrap_or_default().to_owned()),
            "title":title,"text":message,"scope":scope,"project":project,
            "pinned":flag(row,"pinned",false)?,"enabled":flag(row,"enabled",true)?,
            "action":action,"start":start,"end":end
        });
        // Preserve the acknowledgement across unrelated changes to the site.
        // Never trust a client-supplied revision to mark an edited story read.
        if let Some(p) = prev
            && entry
                .as_object()
                .is_some_and(|o| o.iter().all(|(k, v)| p[k] == *v))
        {
            out.push(p.clone());
        } else {
            entry["revision"] = json!(id("note"));
            entry["changed"] = json!(t);
            out.push(entry)
        }
    }
    Ok(out)
}

pub(crate) fn save(db: &Store, s: &Session, d: &V) -> Result<V> {
    s.admin()?;
    let old = stored(db)?;
    catalog::revision(&old, d)?;
    let restore = choice(raw(d, "operation")?, &["", "restore"])? == "restore";
    let previous;
    let (input, base) = if restore {
        previous = db.setting(PREVIOUS)?;
        if previous.is_null() || d["restoreVersion"] != previous["version"] {
            return Err(Error::conflict());
        }
        (&previous, &previous)
    } else {
        (d, &old)
    };
    let published = flag(input, "published", base["published"] == true)?;
    let models = strings(input.get("models").unwrap_or(&base["models"]), 36)?;
    if published {
        for model in &models {
            if !db.exists(
                "SELECT 1 FROM models WHERE name=? AND enabled AND NOT archived",
                [model],
            )? {
                return Err(Error::invalid("仅允许展示已启用的模型，请核对后重新发布"));
            }
        }
    }
    let version = old["version"].as_i64().unwrap_or(0) + 1;
    let t = now();
    let links = checked_links(input.get("links").unwrap_or(&base["links"]))?;
    let notices = checked_notices(
        db,
        &base["notices"],
        input.get("notices").unwrap_or(&base["notices"]),
        &links,
        t,
    )?;
    let mut next = json!({"published":published,"version":version,"models":models,"updated":t,
        "links":links,"notices":notices});
    for (key, len) in [
        ("name", 36),
        ("intro", 140),
        ("notice", 260),
        ("description", 140),
    ] {
        let value = raw(
            if input.get(key).is_some() {
                input
            } else {
                base
            },
            key,
        )?;
        // Keep compatible legacy plain text that already passed the old filter.
        next[key] = json!(if base[key] == value {
            clean(value, len)?
        } else {
            plain(value, len)?
        });
    }
    db.set(PREVIOUS, &old)?;
    db.set(PAGE, &next)?;
    db.audit(
        &s.name,
        if restore {
            "site.restore"
        } else {
            "site.update"
        },
        "home",
        json!({"version":version,"published":published,"noticeCount":notice_count(&next),
            "modelCount":models.len(),"restored":if restore{base["version"].clone()}else{V::Null}}),
    )?;
    settings(db)
}

fn matches_audience(entry: &V, s: Option<&Session>) -> bool {
    match entry["scope"].as_str() {
        Some("all") => true,
        Some("public") => s.is_none(),
        Some("signed") => s.is_some(),
        Some("admin") => s.is_some_and(Session::is_admin),
        Some("project") => s.is_some_and(|actor| {
            !actor.is_admin() && actor.project.as_deref() == entry["project"].as_str()
        }),
        _ => false,
    }
}

fn mark_key(s: &Session) -> String {
    format!("site:read:{}", s.id)
}

fn feed(site: &V, s: Option<&Session>, marks: &V, t: i64) -> V {
    let mut items = vec![];
    let mut next = None::<i64>;
    if site["published"] != true {
        return json!({"items":[],"clock":t,"next":null,"links":{},"description":""});
    }
    for row in site["notices"].as_array().into_iter().flatten() {
        if row["enabled"] != true || !matches_audience(row, s) {
            continue;
        }
        let start = row["start"].as_i64();
        let end = row["end"].as_i64();
        if end.is_some_and(|until| until <= t) {
            continue;
        }
        if let Some(due) = start.filter(|at| *at > t).or(end) {
            next = Some(next.map_or(due, |n| n.min(due)));
        }
        if start.is_some_and(|at| at > t) {
            continue;
        }
        let Some(revision) = row["revision"].as_str() else {
            continue;
        };
        // No scopes, target project names, draft bodies or read state of
        // other users leave this projection.
        items.push(json!({
            "id":revision,"title":row["title"],"text":row["text"],
            "pinned":row["pinned"],"action":row["action"],
            "at":start.or_else(||row["changed"].as_i64()),"end":end,
            "seen":marks[revision].is_string(),"closed":marks[revision]=="closed"
        }));
    }
    items.sort_by_key(|v| std::cmp::Reverse((v["pinned"] == true, v["at"].as_i64())));
    if let Some(legacy) = site["notice"].as_str().filter(|s| !s.is_empty()) {
        // Older stations displayed their single announcement on the homepage
        // and the member dashboard. Keep both placements after the upgrade.
        let key = format!("legacy_{}", &sha(legacy)[..20]);
        items.push(json!({
            "id":key,"title":"站点公告","text":legacy,
            "pinned":s.is_some(),"action":"","at":site["updated"],"end":null,
            "seen":marks[&key].is_string(),"closed":marks[&key]=="closed"
        }));
    }
    json!({
        "items":items,"clock":t,"next":next,
        "links":site["links"].as_object().cloned().unwrap_or_default(),
        "description":site["description"].as_str().unwrap_or_default()
    })
}

pub(crate) fn inbox(db: &Store, s: &Session) -> Result<V> {
    let site = stored(db)?;
    let marks = if site["published"] == true
        && (site["notices"].as_array().is_some_and(|a| !a.is_empty())
            || site["notice"].as_str().is_some_and(|v| !v.is_empty()))
    {
        db.setting(&mark_key(s))?
    } else {
        V::Null
    };
    Ok(feed(&site, Some(s), &marks, now()))
}

pub(crate) fn acknowledge(db: &Store, s: &Session, d: &V) -> Result<V> {
    let action = choice(text(d, "action", 12)?, &["read", "dismiss", "restore"])?;
    let ids = strings(&d["ids"], MAX_NEWS + 1)?;
    if ids.is_empty() {
        return Err(Error::invalid("请选择一条公告"));
    }
    let site = stored(db)?;
    let key = mark_key(s);
    let old = db.setting(&key)?;
    let t = now();
    let current = feed(&site, Some(s), &old, t);
    let rows = current["items"].as_array().ok_or_else(Error::internal)?;
    if ids
        .iter()
        .any(|id| !rows.iter().any(|r| r["id"] == id.as_str()))
    {
        return Err(Error::conflict());
    }
    // Keep one bounded row per account. A late read from another tab must
    // not reopen a dismissed item. Editing an announcement gives it a new ID.
    let mut marks = json!({});
    for row in rows {
        let id = text(row, "id", 96)?;
        if ids.iter().any(|s| s == id) {
            marks[id] = json!(match action {
                "dismiss" => "closed",
                "read" if old[id] == "closed" => "closed",
                _ => "seen",
            });
        } else if old[id].is_string() {
            marks[id] = old[id].clone()
        }
    }
    if marks != old {
        db.set(&key, &marks)?
    }
    Ok(feed(&site, Some(s), &marks, t))
}

pub(crate) fn public(db: &Store) -> Result<V> {
    let site = stored(db)?;
    if site["published"] != true {
        return Ok(json!({"name":"","intro":"","notice":"","models":[]}));
    }
    let live = catalog::live_channels(db)?;
    let mut models = Vec::new();
    for name in strings(&site["models"], 36)? {
        if let Ok(m) = catalog::get(db, &name)
            && m["enabled"] == true
        {
            let mut v = catalog::public_model(&m, &live, &V::Null);
            crate::market::attach(db, &mut v)?;
            v["price"] = m["rate"].clone();
            models.push(v)
        }
    }
    let t = now();
    Ok(
        json!({"name":site["name"],"notice":site["notice"],"intro":site["intro"],
        "models":models,"clock":t,"bulletins":feed(&site,None,&V::Null,t)}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visible_at_start_and_hidden_at_end_without_disclosing_other_schedules() {
        let site = json!({
            "published":true,"notices":[
                {"scope":"signed","title":"private","revision":"private","enabled":true,"start":60},
                {"scope":"all","title":"launch","revision":"launch","enabled":true,"start":100,"end":200},
                {"scope":"all","title":"paused","revision":"paused","enabled":false,"start":75}
            ]
        });
        let at = |t| feed(&site, None, &V::Null, t);
        assert_eq!(at(50)["next"], 100);
        assert_eq!(at(99)["items"], json!([]));
        assert_eq!(at(100)["items"][0]["title"], "launch");
        assert_eq!(at(100)["next"], 200);
        assert_eq!(at(199)["items"].as_array().unwrap().len(), 1);
        assert_eq!(at(200)["items"], json!([]));
        assert!(at(200)["next"].is_null());
    }
}
