//! SQLite online backup and v16 restore. A backup never includes master.key.
//! The manifest is a checksum, not a signature. Only restore trusted archives.
use crate::{
    crypto::{Vault, write_private},
    db::{self, now},
    verify,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::Path,
};
use zeroize::Zeroizing;

const FILE: &str = "niceapi.sqlite";
const FORMAT: &str = "niceapi-sqlite-1";

fn digest(path: &Path) -> Result<String> {
    let mut input = File::open(path)?;
    let mut hash = Sha256::new();
    let mut page = vec![0u8; 65536];
    loop {
        let len = input.read(&mut page)?;
        if len == 0 {
            break;
        }
        hash.update(&page[..len]);
    }
    Ok(format!("{:x}", hash.finalize()))
}
fn read(src: &Path) -> Result<Connection> {
    let path = src.join(FILE);
    ensure!(path.is_file(), "未找到数据库，检查不会初始化空目录");
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA busy_timeout=5000; PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    Ok(db)
}

fn create(dest: &Path) -> Result<()> {
    ensure!(!dest.try_exists()?, "为防止覆盖数据，请指定新的目标目录");
    if let Some(parent) = dest.parent().filter(|p| !p.as_os_str().is_empty()) {
        db::make_dir(parent)?
    }
    let mut builder = fs::DirBuilder::new();
    builder.recursive(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dest)?;
    Ok(())
}
fn copy_to(source: &Connection, dest: &Path) -> Result<Connection> {
    let path = dest.join(FILE);
    write_private(&path, &[])?;
    source.backup("main", &path, None)?;
    let copy = Connection::open(&path)?;
    copy.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE;",
    )?;
    Ok(copy)
}
pub fn check(src: &Path, master: Option<&str>) -> Result<V> {
    let db = read(src)?;
    db::validate(&db, &Vault::load(src, master)?)?;
    verify::ledger(&db)
}
pub fn snapshot(src: &Path, dest: &Path, master: Option<&str>) -> Result<V> {
    let source = read(src)?;
    let vault = Vault::load(src, master)?;
    db::validate(&source, &vault)?;
    create(dest)?;
    let clone = copy_to(&source, dest)?;
    drop(source);
    db::validate(&clone, &vault)?;
    let mut stats = verify::ledger(&clone)?;
    drop(clone);
    stats["format"] = json!(FORMAT);
    stats["at"] = json!(chrono::Utc::now().to_rfc3339());
    stats["sha256"] = json!(digest(&dest.join(FILE))?);
    let manifest = serde_json::to_string_pretty(&stats)? + "\n";
    write_private(&dest.join("manifest.json"), manifest.as_bytes())?;
    Ok(stats)
}
fn inspect(src: &Path) -> Result<(Connection, V)> {
    let meta = src.join("manifest.json");
    ensure!(
        fs::metadata(&meta).context("缺少备份清单")?.len() < 65536,
        "备份清单过大"
    );
    let info: V = serde_json::from_slice(&fs::read(meta)?)?;
    ensure!(info["format"] == FORMAT, "无法识别的备份格式");
    for ext in ["-wal", "-journal"] {
        let side = src.join(format!("{FILE}{ext}"));
        ensure!(
            !side.try_exists()? || fs::metadata(side)?.len() == 0,
            "快照包含未合并的变更，请使用原始备份目录"
        );
    }
    ensure!(info["sha256"] == digest(&src.join(FILE))?, "备份摘要不匹配");
    let db = read(src)?;
    let stats = verify::ledger(&db)?;
    for key in ["version", "requests", "charged", "held", "pending"] {
        ensure!(info[key] == stats[key], "备份清单与数据不一致");
    }
    Ok((db, stats))
}
pub fn verify(src: &Path) -> Result<V> {
    Ok(inspect(src)?.1)
}

/// Revoke transient privileges, stop work with possible external effects, and
/// preserve reservations for reconciliation. A scheduled price might already
/// have gone live in the original installation.
fn isolate(copy: &Connection, restore: bool) -> Result<()> {
    let tx = copy.unchecked_transaction()?;
    let t = now();
    tx.execute_batch("DELETE FROM sessions; DELETE FROM enrollments;
        UPDATE incident_events SET delivery='skipped',due=NULL WHERE delivery='waiting';
        UPDATE batches SET restored=1,status='cancelling',cancelling=coalesce(cancelling,created),grant=NULL WHERE ended IS NULL;
        UPDATE inventory SET due=NULL,minutes=0 WHERE minutes>0;
        UPDATE monitors SET enabled=0,due=NULL,version=version+1,reason='reconfirm' WHERE enabled=1;
        UPDATE video_tasks SET phase='review',detail='restored',origin='',next=NULL WHERE next IS NOT NULL;")?;
    let pending=tx.execute("UPDATE requests SET status='review',ended=?1,elapsed=max(0,?1-started),error='restored' WHERE status='pending'",[t])?;
    let schedules=tx.execute("UPDATE price_releases SET status='conflict',finished=?,issue='数据复制后已暂停原调价计划，请核对后重新排期' WHERE status='scheduled'",[t])?;
    let payments=tx.execute("UPDATE config SET value=json_set(value,'$.checkout',json('false'),'$.provider',NULL,'$.version',coalesce(value->>'version',0)+1)
        WHERE key GLOB 'commerce:*' AND value->>'checkout'=1",[])?;
    if restore {
        tx.execute(
            "UPDATE invitations SET revoked=? WHERE revoked IS NULL AND used IS NULL",
            [t],
        )?;
        tx.execute_batch("DELETE FROM referral_links;
            UPDATE config SET value=json_set(value,'$.enabled',json('false'),'$.version',coalesce(value->>'version',0)+1)
              WHERE key='statusPage' AND value->>'enabled'=1;
            UPDATE config SET value=json_set(value,'$.published',json('false'),'$.version',coalesce(value->>'version',0)+1)
              WHERE key='landingPage' AND value->>'published'=1;
            UPDATE config SET value=json_set(value,'$.referrals',json('false'),'$.daily',0,'$.version',coalesce(value->>'version',0)+1)
              WHERE key='rewardRules';")?;
    }
    tx.execute(
        "INSERT INTO audit(at,actor,action,subject,detail) VALUES(?,'system',?,'database',?)",
        params![
            t,
            if restore {
                "backup.restore"
            } else {
                "database.clone"
            },
            json!({"pending":pending,"schedules":schedules,"payments":payments}).to_string()
        ],
    )?;
    tx.commit()?;
    Ok(())
}
fn install(
    source: &Connection,
    dest: &Path,
    key_path: Option<&Path>,
    master: Option<&str>,
    restore: bool,
) -> Result<()> {
    ensure!(
        master.is_none() || key_path.is_none(),
        "请只指定一种主密钥来源"
    );
    let raw = key_path
        .map(|file| -> Result<_> {
            ensure!(
                fs::metadata(file)?.len() == 32,
                "请指定原安装目录的 master.key"
            );
            Ok(Zeroizing::new(fs::read(file)?))
        })
        .transpose()?;
    let encoded = raw
        .as_ref()
        .map(|data| Zeroizing::new(URL_SAFE_NO_PAD.encode(data.as_slice())));
    let key = master
        .or_else(|| encoded.as_ref().map(|s| s.as_str()))
        .context("需要原 master.key 文件或 NICEAPI_MASTER_KEY 环境变量")?;
    let vault = Vault::load(dest, Some(key))?;
    db::validate(source, &vault)?;
    create(dest)?;
    let _guard = db::lock(dest)?;
    let copy = copy_to(source, dest)?;
    db::validate(&copy, &vault)?;
    verify::ledger(&copy)?;
    isolate(&copy, restore)?;
    verify::ledger(&copy)?;
    if let Some(key) = raw {
        write_private(&dest.join("master.key"), key.as_slice())?
    }
    Ok(())
}
pub fn restore(
    src: &Path,
    dest: &Path,
    key_file: Option<&Path>,
    master: Option<&str>,
) -> Result<()> {
    let (source, _) = inspect(src)?;
    install(&source, dest, key_file, master, true)
}
pub fn clone_offline(src: &Path, dest: &Path, master: Option<&str>) -> Result<()> {
    ensure!(src.join(FILE).is_file(), "未找到源数据库");
    ensure!(
        !src.join("manifest.json").exists(),
        "这是备份目录，请改用 --restore"
    );
    let _guard = db::lock(src)?;
    let from = read(src)?;
    let file = src.join("master.key");
    install(
        &from,
        dest,
        master.is_none().then_some(file.as_path()),
        master,
        false,
    )
}
