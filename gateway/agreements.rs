//! One named price agreement per project, independent of the purchase price.
//! The public rate never contains private project membership or pricing terms.
use crate::{
    access, catalog,
    crypto::sha,
    db::{Store, now},
    error::{Error, Result, number, strings, text},
    money::{self, Usage},
};
use rusqlite::params;
use serde_json::{Value as V, json};

fn key(project: &str) -> String {
    format!("agreement:{project}")
}
pub fn read(db: &Store, project: &str) -> Result<V> {
    let doc = db.setting(&key(project))?;
    Ok(if doc.is_null() {
        json!({"version":0,"rule":null,"project":project})
    } else {
        doc
    })
}
fn active(rule: &V, at: i64) -> bool {
    rule.is_object() && rule["expires"].as_i64().is_none_or(|end| at < end)
}
pub fn select(doc: &V, alias: &str, at: i64) -> V {
    let rule = &doc["rule"];
    if !active(rule, at) || !access::includes(&rule["models"], alias) {
        return V::Null;
    }
    json!({"label":rule["label"],"version":doc["version"],"bps":rule["bps"],"expires":rule["expires"]})
}
pub fn apply(rate: &mut V, snapshot: V) {
    if let Some(obj) = rate.as_object_mut() {
        obj.remove("agreement");
        if snapshot.is_object() && obj.get("mode").and_then(V::as_str) != Some("free") {
            obj.insert("agreement".into(), snapshot);
        }
    }
}
pub fn bind(db: &Store, project: &str, alias: &str, at: i64, rate: &mut V) -> Result<()> {
    let snapshot = select(&db.setting(&key(project))?, alias, at);
    apply(rate, snapshot);
    Ok(())
}
pub fn annotate(db: &Store, project: &str, models: &mut [V]) -> Result<()> {
    let agreement = db.setting(&key(project))?;
    if !agreement.is_object() {
        return Ok(());
    }
    let at = now();
    for model in models {
        let alias = text(model, "name", 160)?;
        let terms = select(&agreement, alias, at);
        apply(&mut model["rate"], terms)
    }
    Ok(())
}
pub fn factor(rate: &V) -> i128 {
    i128::from(
        rate["agreement"]["bps"]
            .as_i64()
            .filter(|n| (1..10_000).contains(n))
            .unwrap_or(10_000),
    )
}
pub fn detail(db: &Store, project: &str) -> Result<V> {
    if !db.exists("SELECT 1 FROM projects WHERE id=?", [project])? {
        return Err(Error::missing());
    }
    let mut doc = read(db, project)?;
    doc["active"] = json!(active(&doc["rule"], now()));
    Ok(doc)
}

fn normalize(db: &Store, d: &V, at: i64) -> Result<V> {
    if d.is_null() {
        return Ok(V::Null);
    }
    let bps = number(d, "bps", 0, 1, 9999)?;
    let label = text(d, "label", 36)?;
    let expires = if d["expires"].is_null() {
        None
    } else {
        Some(number(d, "expires", 0, at + 1, 253402300799999)?)
    };
    let mut models = strings(&d["models"], 128)?;
    models.sort();
    models.dedup();
    if models.is_empty() && d["all"] != true {
        return Err(Error::invalid("请选择模型或明确选择全部模型"));
    }
    for name in &models {
        catalog::get(db, name)?;
    }
    Ok(json!({"label":label,"bps":bps,"models":models,"expires":expires,"all":models.is_empty()}))
}

fn impact(db: &Store, project: &str, doc: &V, at: i64) -> Result<V> {
    let rows=db.all("SELECT model,rate AS 'rate:json',usage AS 'usage:json',coalesce(json_extract(receipt,'$.amount'),charged) before,cost FROM requests WHERE project=?1 AND started>=?2 AND status IN ('ok','partial','confirmed') ORDER BY started DESC LIMIT 1001",
        params![project,at-7*86400000])?;
    let (mut matched, mut skipped, mut losses, mut known) = (0, 0, 0, 0);
    let (mut before, mut after) = (0_i128, 0_i128);
    for row in rows.iter().take(1000) {
        let mut rate = row["rate"].clone();
        let alias = text(row, "model", 160)?;
        apply(&mut rate, select(doc, alias, at));
        let u = if row["usage"].is_null() && rate["mode"] != "tokens" {
            Usage::default()
        } else if let Ok(u) = Usage::parse(&row["usage"]) {
            u
        } else {
            skipped += 1;
            continue;
        };
        let Ok(bill) = crate::media::verify(&rate, u).and_then(|_| money::invoice(&rate, u)) else {
            skipped += 1;
            continue;
        };
        before += i128::from(row["before"].as_i64().unwrap_or_default());
        after += i128::from(bill.amount);
        matched += 1;
        if let Some(cost) = row["cost"].as_i64() {
            known += 1;
            if cost > bill.amount {
                losses += 1
            }
        }
    }
    Ok(
        json!({"matched":matched,"skipped":skipped,"limited":rows.len()>1000,"known":known,"losses":losses,"before":before.to_string(),"after":after.to_string(),"delta":(after-before).to_string()}),
    )
}
pub fn write(db: &Store, actor: &str, d: &V, preview: bool) -> Result<V> {
    let project = text(d, "project", 128)?;
    let at = now();
    let current = detail(db, project)?;
    let version = current["version"].as_i64().ok_or_else(Error::internal)?;
    if d["version"] != version {
        return Err(Error::conflict());
    }
    let rule = normalize(db, d.get("rule").ok_or_else(Error::missing)?, at)?;
    if rule == current["rule"] {
        return Err(Error::invalid("协议价没有变化"));
    }
    let next = json!({"project":project,"version":version+1,"rule":rule,"previous":current["rule"],"updated":at});
    // Bind the preview to the actual old and new terms. Traffic arriving
    // during review should not invalidate a preview, a concurrent edit must.
    let revision = sha(&json!([project, version, current["rule"], rule]).to_string());
    let history = impact(db, project, &next, at)?;
    if preview {
        return Ok(json!({"revision":revision,"next":next,"history":history}));
    }
    if d["revision"] != revision {
        return Err(Error::new(409, "agreement_changed", "请重新预览本次协议价"));
    }
    if d["confirmed"] != true {
        return Err(Error::invalid("请核对协议范围和影响后再发布"));
    }
    if history["losses"].as_i64().unwrap_or_default() > 0 && d["acceptLoss"] != true {
        return Err(Error::new(
            409,
            "below_cost",
            "模拟中存在低于采购成本的账单，请核对后再次确认",
        ));
    }
    db.set(&key(project), &next)?;
    db.audit(actor,"pricing.agreement",project,json!({"version":version+1,"before":current["rule"],"after":rule,"matched":history["matched"],"below":history["losses"]}))?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discount_does_not_reduce_tool_fees_or_minimum() {
        let terms = json!({"version":2,"rule":{"bps":8000,"models":["foo"],"expires":100}});
        assert!(select(&terms, "foo", 100).is_null());
        assert!(select(&terms, "bar", 10).is_null());
        let mut rate=money::price(&json!({"mode":"tokens","input":"1","output":"1","fees":{"perRequest":"0.01","webSearch":"0.001"},"serviceBps":{"priority":15000},"batch":{"bps":5000}})).unwrap();
        rate["batchApplied"] = json!(true);
        apply(&mut rate, select(&terms, "foo", 10));
        let u =
            Usage::parse(&json!({"input":1000,"detail":{"serviceTier":"priority","webSearch":1}}))
                .unwrap();
        assert_eq!(money::invoice(&rate, u).unwrap().amount, 11_600_000);
        assert_eq!(money::ceiling(&rate, 1000, 0).unwrap(), 11_600_000);
        rate["fees"]["minimum"] = json!("0.02");
        assert_eq!(money::invoice(&rate, u).unwrap().amount, 20_000_000);
        let mut one = money::price(&json!({"mode":"request","each":"0.05"})).unwrap();
        apply(&mut one, select(&terms, "foo", 10));
        assert_eq!(money::invoice(&one, u).unwrap().amount, 40_000_000);
        assert_eq!(money::ceiling(&one, 0, 0).unwrap(), 40_000_000);
    }
}
