//! Only portable account labels and integer balances cross the import boundary.
//! A source id + remote user id is an immutable receipt, independent of file name.
use super::*;
use crate::finance;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
#[path = "identity_members_source.rs"]
mod source;
pub(crate) use source::command;

const LIMIT: usize = 64;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Row {
    id: String,
    name: String,
    quota: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    used_quota: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    requests: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    format: String,
    source: String,
    quota_per_usd: i64,
    members: Vec<Row>,
}
fn source_name(s: &str) -> bool {
    (2..=36).contains(&s.len())
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
}
fn integer(s: &str) -> Result<i64> {
    s.parse::<i64>()
        .ok()
        .filter(|n| *n >= 0 && n.to_string() == s)
        .ok_or_else(|| Error::invalid("编号与额度请使用非负整数字符串，不含前导零"))
}
fn convert(quota: &str, rate: i64) -> Result<(i64, bool)> {
    let scaled = i128::from(integer(quota)?) * 1_000_000_000;
    let divisor = i128::from(rate);
    Ok((
        money::bound((scaled + divisor / 2) / divisor)?,
        scaled % divisor != 0,
    ))
}
fn marker(origin: &str, remote: &str) -> String {
    format!("identity:import:{origin}:{remote}")
}
impl Manifest {
    fn validate(&self) -> Result<()> {
        if self.format != "niceapi.members/v1"
            || !source_name(&self.source)
            || !(1..=1_000_000_000).contains(&self.quota_per_usd)
            || !(1..=LIMIT).contains(&self.members.len())
        {
            return Err(Error::invalid(
                "请使用 1 至 64 名成员的 niceapi.members/v1 清单，核对来源与每美元额度",
            ));
        }
        let mut ids = HashSet::new();
        for r in &self.members {
            if integer(&r.id)? == 0 || !ids.insert(&r.id) {
                return Err(Error::invalid("原站用户 ID 重复或为零"));
            }
            if r.name.trim() != r.name
                || r.name.is_empty()
                || r.name.chars().count() > 48
                || r.name.chars().any(char::is_control)
                || crate::migrate::sensitive(&r.name)
            {
                return Err(Error::invalid(format!(
                    "原站 ID {} 的名称含敏感或异常字符，请先更正",
                    r.id
                )));
            }
            for v in [&r.requests, &r.used_quota].into_iter().flatten() {
                integer(v)?;
            }
            convert(&r.quota, self.quota_per_usd)?;
        }
        Ok(())
    }
}
pub(super) fn process(db: &Store, s: &Session, d: &V, apply: bool) -> Result<V> {
    let file: Manifest = serde_json::from_value(d["manifest"].clone())
        .map_err(|_| Error::invalid("成员清单格式不正确，请勿直接上传原站导出或凭据"))?;
    file.validate()?;
    let pid = text(d, "template", 48)?;
    let rule = policy::ready(db, pid)?;
    let guard = finance::policy(db)?;
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    let (mut fresh, mut conflicts, mut total) = (0, 0, 0i64);
    let rate = file.quota_per_usd;
    for r in &file.members {
        let (amount, rounded) = convert(&r.quota, rate)?;
        let fingerprint = sha(&json!([rate, r]).to_string());
        let existing = db.setting(&marker(&file.source, &r.id))?;
        let name_valid = auth::nickname(&json!({"name":r.name})).is_ok();
        let state = if !existing.is_null() {
            if existing["digest"] == fingerprint {
                "exists"
            } else {
                "changed"
            }
        } else if !name_valid {
            "invalid"
        } else if !seen.insert(r.name.to_ascii_lowercase())
            || db.exists("SELECT 1 FROM users WHERE name=?", [&r.name])?
        {
            "taken"
        } else {
            total += amount;
            fresh += 1;
            "new"
        };
        if !matches!(state, "new" | "exists") {
            conflicts += 1;
        }
        rows.push(json!({"id":r.id,"name":r.name,"amount":money::usd(amount),"rounded":rounded,"state":state,"digest":fingerprint}));
    }
    let pending = guard["threshold"].as_i64().is_some_and(|n| total >= n);
    let digest = sha(&json!([file.source, rule, guard, rows]).to_string());
    let mut out = json!({"source":file.source,"rows":rows,"credit":money::usd(total),"new":fresh,"blocked":conflicts,
        "existing":file.members.len()-fresh-conflicts,"review":digest,"pending":pending,"applied":false});
    if !apply {
        return Ok(out);
    }
    if conflicts > 0 || d["confirmed"] != true || d["review"] != digest || fresh == 0 {
        return Err(Error::new(
            409,
            "import_changed",
            "请处理冲突并重新预览，已迁入的成员不会再次入账",
        ));
    }
    let mut credits = 0;
    for (r, preview) in file.members.iter().zip(rows) {
        if preview["state"] != "new" {
            continue;
        }
        let uid = id("u");
        let title = format!("{} · {}", r.name, &uid[2..10]);
        let project = access::save_project(
            db,
            &s.name,
            None,
            &json!({
                "name":title,"enabled":true,"budget":rule["budget"],"models":rule["models"],"rpm":rule["rpm"],
                "parallel":rule["parallel"],"prepaid":true,"protection":{"secrets":"block"}
            }),
        )?;
        let project_id = text(&project, "id", 96)?;
        // Keep normal login timing. '!' can never equal the URL-safe scrypt output.
        let locked = format!("{}:!import", token());
        db.execute(
            "INSERT INTO users VALUES(?,?,?,'member',?,1,?)",
            params![uid, r.name, locked, project_id, now()],
        )?;
        let key = marker(&file.source, &r.id);
        let mut receipt = json!({"digest":preview["digest"],"user":uid,"project":project_id,"template":pid,"version":rule["version"],
            "amount":preview["amount"],"quotaPerUsd":rate,"quota":r.quota,"requests":r.requests,"usedQuota":r.used_quota,"created":now()});
        if preview["amount"] != "0" {
            let wallet = crate::commerce::wallet(db, project_id)?;
            let adjustment = finance::adjust_with_review(
                db,
                s,
                &json!({"direction":"credit","project":project_id,
              "amount":preview["amount"],"note":format!("迁入 {} · #{}",file.source,r.id),"intent":sha(&key),
              "reference":format!("NICEAPI-IMPORT-{}",sha(&key)),"version":wallet["version"],"policyVersion":guard["version"]}),
                pending,
            )?;
            receipt["adjustment"] = adjustment["id"].clone();
            credits += 1;
        }
        db.set(&key, &receipt)?;
    }
    db.audit(
        &s.name,
        "identity.members.import",
        &file.source,
        json!({"template":pid,"count":fresh,
        "credit":money::usd(total),"credits":credits,"pending":pending,"review":digest}),
    )?;
    out["applied"] = json!(true);
    Ok(out)
}
