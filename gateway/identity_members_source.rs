//! Offline conversion. Never select login credentials, email, access tokens or MFA data.
use super::{LIMIT, Manifest, Row, convert, source_name};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value as V;
use std::{fs, path::Path};

fn from_db(file: &Path, after: i64) -> Result<Vec<Row>> {
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=2000; BEGIN",
    )?;
    ensure!(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'")?
            .exists([])?,
        "找不到 users 数据表"
    );
    let mut stmt = db
        .prepare(
            "SELECT id, username, quota, used_quota, request_count FROM users
         WHERE id>? AND role=1 AND status=1 AND deleted_at IS NULL ORDER BY id LIMIT ?",
        )
        .context("请核对 users 表中的角色、状态、删除时间和额度字段")?;
    Ok(stmt
        .query_map([after, LIMIT as i64 + 1], |r| {
            Ok(Row {
                id: r.get::<_, i64>(0)?.to_string(),
                name: r.get(1)?,
                quota: r.get::<_, i64>(2)?.to_string(),
                used_quota: r.get::<_, Option<i64>>(3)?.map(|s| s.to_string()),
                requests: r.get::<_, Option<i64>>(4)?.map(|s| s.to_string()),
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}
fn from_json(file: &Path, after: i64) -> Result<Vec<Row>> {
    ensure!(
        file.metadata()?.len() <= 24 * 1024 * 1024,
        "请将 JSON 按用户 ID 拆分至 24 MiB 以下"
    );
    let buf = fs::read(file)?;
    let data: V = serde_json::from_slice(buf.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&buf))?;
    let raw = [&data, &data["users"], &data["data"]["items"], &data["data"]]
        .into_iter()
        .find_map(V::as_array)
        .context("需要用户数组或 users 列表")?;
    let mut all = Vec::new();
    for item in raw {
        let id = item["id"]
            .as_i64()
            .filter(|v| *v > 0)
            .context("用户 ID 必须是正整数")?;
        if id <= after {
            continue;
        }
        ensure!(
            item["role"].is_i64() && item["status"].is_i64(),
            "用户 {id} 未提供数字类型的角色和状态"
        );
        if item["role"] != 1 || item["status"] != 1 {
            continue;
        }
        ensure!(
            item.get("deleted_at")
                .or_else(|| item.get("DeletedAt"))
                .is_some(),
            "用户 {id} 缺少 deleted_at，请一并导出删除状态"
        );
        if !item["deleted_at"].is_null() || !item["DeletedAt"].is_null() {
            continue;
        }
        all.push((id, item));
    }
    all.sort_by_key(|v| v.0);
    ensure!(all.windows(2).all(|w| w[0].0 != w[1].0), "用户 ID 有重复");
    all.into_iter()
        .take(LIMIT + 1)
        .map(|(id, v)| {
            let n = |k: &str| {
                v[k].as_i64()
                    .map(|q| q.to_string())
                    .with_context(|| format!("用户 {id} 的 {k} 不是整数"))
            };
            Ok(Row {
                id: id.to_string(),
                name: v["username"].as_str().context("缺少 username")?.to_owned(),
                quota: n("quota")?,
                used_quota: (!v["used_quota"].is_null())
                    .then(|| n("used_quota"))
                    .transpose()?,
                requests: (!v["request_count"].is_null())
                    .then(|| n("request_count"))
                    .transpose()?,
            })
        })
        .collect()
}
pub(crate) fn command(args: &[String]) -> Result<()> {
    let file = Path::new(
        args.first()
            .filter(|s| !s.starts_with("--"))
            .context("请指定 New API SQLite 备份或 JSON")?,
    );
    let (mut source, mut rate, mut after, mut output) = (None, None, None, None);
    for arg in &args[1..] {
        match arg.split_once('=') {
            Some(("--source", v)) if source.is_none() && source_name(v) => source = Some(v),
            Some(("--quota-per-usd", v)) if rate.is_none() => rate = Some(v.parse::<i64>()?),
            Some(("--after", v)) if after.is_none() => after = Some(v.parse::<i64>()?),
            Some(("--out", v)) if output.is_none() && v.ends_with(".niceapi.json") => {
                output = Some(v)
            }
            _ => bail!(
                "请使用 --source=site --quota-per-usd=N [--after=ID] [--out=members.niceapi.json]，各项只填一次"
            ),
        }
    }
    let (source, rate, after) = (
        source.context("请用 --source 指定固定的来源标识")?,
        rate.context("请从旧站核对每美元额度并设置 --quota-per-usd")?,
        after.unwrap_or(0),
    );
    ensure!(
        after >= 0 && (1..=1_000_000_000).contains(&rate),
        "分页起点或每美元额度超出范围"
    );
    let mut members = if file
        .extension()
        .is_some_and(|v| v.eq_ignore_ascii_case("json"))
    {
        from_json(file, after)?
    } else {
        from_db(file, after)?
    };
    if members.is_empty() {
        println!("没有待迁入的在用普通成员，本次未写文件。");
        return Ok(());
    }
    let more = members.len() > LIMIT;
    members.truncate(LIMIT);
    let manifest = Manifest {
        format: "niceapi.members/v1".into(),
        source: source.to_owned(),
        quota_per_usd: rate,
        members,
    };
    manifest.validate()?;
    let (mut total, mut rounded) = (0, 0);
    for m in &manifest.members {
        let (value, round) = convert(&m.quota, rate)?;
        total += value;
        rounded += i64::from(round);
    }
    println!(
        "在用普通成员 {} · 本批折算 {} USD · 其中 {} 笔舍入到十亿分之一美元",
        manifest.members.len(),
        crate::money::usd(total),
        rounded
    );
    if more {
        println!(
            "还有成员，下一批使用 --after={}",
            manifest.members.last().unwrap().id
        );
    }
    if let Some(path) = output {
        let bytes = serde_json::to_vec(&manifest)?;
        ensure!(bytes.len() <= 30 * 1024, "清单过大，请拆分源文件");
        crate::crypto::write_private(Path::new(path), &bytes)
            .context("无法写入新文件，请确认文件不存在且目录可写")?;
        println!("清单含成员名和余额，请妥善保管并仅在目标站的账号管理中使用。");
    } else {
        println!("仅预检，未写文件。")
    }
    Ok(())
}
