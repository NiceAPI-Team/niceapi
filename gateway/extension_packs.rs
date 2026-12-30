//! Portable configuration only. A pack cannot inject code, set a destination,
//! read credentials, name a project, or write to the live revision.
use super::*;

pub(super) fn metadata(v: &V) -> Result<V> {
    exact(v, &["id", "name", "version"])?;
    let id = text(v, "id", 40)?;
    let name = clean(text(v, "name", 28)?, 28)?;
    let version = number(v, "version", 0, 1, 999999)?;
    if version == 0
        || !id.starts_with(|c: char| c.is_ascii_lowercase())
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(Error::invalid("请使用小写英文规则包 ID 和正整数版本号"));
    }
    Ok(json!({"id":id,"name":name,"version":version}))
}

pub(super) fn prepare(db: &Store, d: &V) -> Result<V> {
    exact(d, &["version", "rules", "project", "package"])?;
    let live = current(db)?;
    catalog::revision(&live, d)?;
    let project = text(d, "project", 96)?;
    let manifest = &d["package"];
    exact(manifest, &["format", "info", "rules"])?;
    if manifest["format"] != "niceapi.rules/v1" || manifest.to_string().len() > 16384 {
        return Err(Error::invalid(
            "请选择不超过 16 KiB 的 niceapi.rules/v1 规则包",
        ));
    }
    let info = metadata(&manifest["info"])?;
    let items = manifest["rules"]
        .as_array()
        .filter(|v| (1..=16).contains(&v.len()))
        .ok_or_else(|| Error::invalid("一个规则包可包含 1 至 16 项"))?;
    let old = normalize(db, &d["rules"])?;
    let mut rows = vec![];
    let mut replaced = vec![];
    let mut offset = None;
    let mut names = HashSet::new();
    for rule in old.as_array().ok_or_else(Error::internal)? {
        if rule["package"]["id"] == info["id"] && rule["projects"] == json!([project]) {
            if rule["package"]["version"].as_i64() > info["version"].as_i64() {
                return Err(Error::new(
                    409,
                    "package_downgrade",
                    "已安装更高版本。如需回退请使用版本历史",
                ));
            }
            offset.get_or_insert(rows.len());
            replaced.push(rule.clone());
        } else {
            names.insert(text(rule, "name", 36)?.to_owned());
            rows.push(rule.clone())
        }
    }
    let mut added = vec![];
    let mut incoming = HashSet::new();
    for item in items {
        exact(item, &["name", "kind", "value", "enabled", "endpoints"])?;
        let label = clean(text(item, "name", 28)?, 28)?;
        if !incoming.insert(label.to_owned()) {
            return Err(Error::invalid("规则包内存在重名规则"));
        }
        let mut name = label.to_owned();
        for n in 2..=LIMIT + 2 {
            if names.insert(name.clone()) {
                break;
            }
            let suffix = format!(" {n}");
            name = label.chars().take(28 - suffix.len()).collect::<String>() + &suffix;
        }
        added.push(json!({"name":name,"kind":item["kind"],"value":item["value"],"enabled":flag(item,"enabled",true)?,
            "projects":[project],"models":[],"endpoints":item.get("endpoints").cloned().unwrap_or(json!([])),"package":info}));
    }
    let point = offset.unwrap_or(rows.len());
    rows.splice(point..point, added);
    let rules = normalize(db, &json!(rows))?;
    Ok(
        json!({"rules":rules,"previous":replaced,"offset":point,"length":items.len(),"notices":diagnostics(&rules),"info":info,
        "changed":rules!=old}),
    )
}
