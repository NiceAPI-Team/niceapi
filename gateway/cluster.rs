//! Optional SQL persistence for several gateways. The SQL transaction (and
//! its namespace lock) spans only local database work, never an upstream call.
//! No response or request reservation is released before the remote COMMIT.
#[path = "cluster_rows.rs"]
mod rows;
#[path = "cluster_sql.rs"]
mod transport;

use crate::{
    backup,
    config::var,
    crypto::{self, Vault},
    db::{self, Store},
    error, verify,
};
use anyhow::{Context, Result, ensure};
use rows::Layout;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path, time::Duration};
use tokio::{runtime::Handle, time::timeout};
use transport::{Database, Locked};
use zeroize::Zeroizing;

const LEASE: i64 = 45;
const HEARTBEAT: i64 = 8;
const KEEP: i64 = 4096;
const FORMAT: u16 = 1;

#[derive(Serialize, Deserialize)]
struct Manifest {
    format: u16,
    database: String,
    floor: i64,
    count: i64,
    // Boot-specific IDs. A node that lost its lease cannot resurrect it.
    active: BTreeMap<String, Lease>,
}
#[derive(Serialize, Deserialize)]
struct Lease {
    control: bool,
    expires: i64,
}

pub struct Cluster {
    database: Database,
    instance: String,
    id: String,
    pub relay: bool,
    layout: Layout,
    revision: i64,
    runtime: Handle,
}

fn settings() -> Result<(Zeroizing<String>, String)> {
    let url = Zeroizing::new(var("NICEAPI_DATABASE_URL").context("需指定 NICEAPI_DATABASE_URL")?);
    let scope = var("NICEAPI_DATABASE_SCOPE").unwrap_or_else(|| "niceapi".into());
    ensure!(
        scope.len() <= 48
            && scope
                .bytes()
                .all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || matches!(x, b'_' | b'-')),
        "数据库空间请使用 1–48 个小写字母、数字、下划线或短横线"
    );
    Ok((url, scope))
}
fn new_projection(master: Option<&str>, zone: &str) -> Result<Store> {
    let key = master.context("外部数据库必须设置 NICEAPI_MASTER_KEY，所有实例使用同一把主密钥")?;
    Store::projection(Vault::load(Path::new(""), Some(key))?, zone)
}
fn read_manifest(sql: &Database, l: &Locked, db: &Store) -> Result<Manifest> {
    ensure!(
        l.revision > 0 && !l.manifest.is_empty(),
        "外部数据库未初始化"
    );
    let payload = Zeroizing::new(
        db.vault
            .open(&l.manifest, &sql.label(l.revision))
            .context("无法验证外部数据，请检查密钥和数据库空间")?,
    );
    let m: Manifest = serde_json::from_str(&payload)?;
    ensure!(
        m.format == FORMAT && m.count >= 1 && m.floor >= 0 && m.floor <= l.revision,
        "外部数据库版本不匹配"
    );
    Ok(m)
}
async fn save_manifest(sql: &Database, l: &mut Locked, db: &Store, m: &Manifest) -> Result<()> {
    let cipher = db
        .vault
        .seal(&serde_json::to_string(m)?, &sql.label(l.revision))?;
    sql.publish(l, cipher).await
}
async fn seed(sql: &Database, l: &mut Locked, db: &Store, layout: &Layout) -> Result<Manifest> {
    ensure!(
        l.revision == 0 && l.manifest.is_empty(),
        "目标空间已有数据，已停止写入"
    );
    let rows = layout.snapshot(db)?;
    let m = Manifest {
        format: FORMAT,
        database: crypto::id("cluster"),
        floor: 0,
        count: rows.len() as i64,
        active: BTreeMap::new(),
    };
    l.revision = 1;
    sql.flush(l, &rows, &db.vault, &m.database).await?;
    save_manifest(sql, l, db, &m).await?;
    layout.clear(db)?;
    Ok(m)
}
fn install_owners(db: &Store, boot: &str) -> Result<()> {
    ensure!(
        boot.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
        "实例标识错误"
    );
    db.execute_batch(&format!("CREATE TEMP TRIGGER nice_claim AFTER INSERT ON main.requests
        WHEN NEW.status='pending' AND NOT EXISTS(SELECT 1 FROM nice_sync)
        BEGIN INSERT INTO config(key,value) VALUES('cluster:pending:'||NEW.id,json_quote('{boot}')); END;
        CREATE TEMP TRIGGER nice_done AFTER UPDATE OF status ON main.requests
        WHEN OLD.status='pending' AND NEW.status!='pending' AND NOT EXISTS(SELECT 1 FROM nice_sync)
        BEGIN DELETE FROM config WHERE key='cluster:pending:'||NEW.id; END;"))?;
    Ok(())
}
fn recover(db: &Store, manifest: &Manifest, takeover: bool) -> Result<()> {
    let live = serde_json::to_string(&manifest.active.keys().collect::<Vec<_>>())?;
    db.tx(|db|{
        db.execute("DELETE FROM config WHERE key GLOB 'cluster:pending:*' AND json_extract(value,'$') NOT IN (SELECT value FROM json_each(?))",[live])?;
        if takeover {
            db.recover()?;
        }else{
            // The active control worker still owns batches and measurements.
            let n=db.execute("UPDATE requests SET status='review',ended=?1,elapsed=max(0,?1-started),error='node_expired'
                WHERE status='pending' AND NOT EXISTS(SELECT 1 FROM config c WHERE c.key='cluster:pending:'||requests.id)
                  AND NOT EXISTS(SELECT 1 FROM video_tasks j WHERE j.request=requests.id AND j.next IS NOT NULL)",[db::now()])?;
            if n!=0 {db.audit("system","cluster.review","requests",json!({"count":n}))?;}
        }
        Ok(())
    })?;
    Ok(())
}
async fn receive(
    sql: &Database,
    l: &mut Locked,
    db: &Store,
    layout: &Layout,
    m: &Manifest,
    since: i64,
) -> Result<()> {
    ensure!(l.revision >= since, "外部数据库发生回退，需重新核对实例");
    if l.revision == since {
        return Ok(());
    }
    let full = since == 0 || since < m.floor;
    let changes = sql
        .pull(l, if full { 0 } else { since }, &db.vault, &m.database)
        .await?;
    if full {
        ensure!(
            changes.iter().filter(|c| !c.deleted()).count() as i64 == m.count,
            "数据库快照不完整"
        );
    }
    layout.apply(db, &changes, full)?;
    Ok(())
}
impl Cluster {
    pub async fn open(master: Option<&str>, zone: &str) -> Result<Store> {
        let (url, scope) = settings()?;
        let mut db = new_projection(master, zone)?;
        let sql = Database::open(&url, scope).await?;
        let role = var("NICEAPI_NODE_ROLE").unwrap_or_else(|| "control".to_owned());
        ensure!(
            matches!(role.as_str(), "control" | "relay" | "standby"),
            "节点角色应为 control、relay 或 standby"
        );
        let relay = role == "relay";
        let layout = Layout::observe(&db)?;
        let id = crypto::id("node");
        install_owners(&db, &id)?;
        let mut l;
        let mut m;
        loop {
            l = timeout(Duration::from_secs(30), sql.lock()).await??;
            if l.revision == 0 {
                ensure!(role == "control", "请先启动控制节点初始化数据库");
                m = seed(&sql, &mut l, &db, &layout).await?;
            } else {
                m = read_manifest(&sql, &l, &db)?;
            }
            if !relay && m.active.values().any(|n| n.control && n.expires > l.now) {
                l.tx.rollback().await?;
                ensure!(
                    role == "standby",
                    "此空间已有在线控制节点。请使用 relay 扩容或 standby 候选节点"
                );
                tokio::time::sleep(Duration::from_secs(4)).await;
                continue;
            }
            break;
        }
        ensure!(
            !relay || m.active.values().any(|n| n.control && n.expires > l.now),
            "请先启动控制节点"
        );
        receive(&sql, &mut l, &db, &layout, &m, 0).await?;
        db.zone = db::validate(&db, &db.vault)?;
        verify::ledger(&db)?;
        let mut c = Self {
            database: sql,
            instance: m.database.clone(),
            id,
            relay,
            layout,
            revision: l.revision,
            runtime: Handle::current(),
        };
        m.active.retain(|_, n| n.expires > l.now);
        ensure!(m.active.len() < 128, "此数据库空间的节点数已达上限");
        m.active.insert(
            c.id.clone(),
            Lease {
                control: !relay,
                expires: l.now + LEASE,
            },
        );
        recover(&db, &m, !relay)?;
        c.finish(&db, l, m, true).await?;
        eprintln!(
            "{} · {} · v1",
            c.database.name(),
            if relay { "relay" } else { "control" }
        );
        db.cluster = Some(Box::new(c));
        Ok(db)
    }
    // Called by the serialized database worker after the HTTP drain. A process
    // crash takes the bounded expiry path instead of granting a second lease.
    pub fn release(&mut self, db: &Store) -> error::Result<()> {
        let rt = self.runtime.clone();
        let result = rt.block_on(timeout_release(self, db));
        result.map_err(|_| error::Error::busy())
    }
    pub fn invalidate(&mut self) {
        self.revision = 0;
    }
    pub fn dispatch<T>(
        &mut self,
        db: &Store,
        work: impl FnOnce() -> error::Result<T>,
    ) -> error::Result<T> {
        let rt = self.runtime.clone();
        match rt.block_on(async { timeout(Duration::from_secs(25), self.process(db, work)).await })
        {
            Ok(Ok(v)) => Ok(v),
            // Fail closed. A failed COMMIT is ambiguous and must not be replayed.
            // The next operation discards the local projection before any read.
            _ => Err(error::Error::busy()),
        }
    }
    async fn process<T>(
        &mut self,
        db: &Store,
        work: impl FnOnce() -> error::Result<T>,
    ) -> Result<T> {
        let mut l = self.database.lock().await?;
        let mut m = read_manifest(&self.database, &l, db)?;
        ensure!(m.database == self.instance, "外部数据库已更换");
        let before = m.active.len();
        m.active.retain(|_, node| node.expires > l.now);
        let expired = before != m.active.len();
        let lease = m
            .active
            .get_mut(&self.id)
            .context("租约已失效，需重启本节点")?;
        ensure!(lease.control != self.relay, "节点角色不匹配");
        let renew = l.now + LEASE - HEARTBEAT >= lease.expires;
        if renew {
            lease.expires = l.now + LEASE
        }
        receive(&self.database, &mut l, db, &self.layout, &m, self.revision).await?;
        if expired {
            recover(db, &m, false)?;
        }
        *db.database_status.borrow_mut() = json!({
            "engine":self.database.name(),"revision":l.revision,
            "relays":m.active.values().filter(|node|!node.control).count(),
            "control":m.active.values().any(|node|node.control),
            "leaseSeconds":LEASE,
        });
        let response = work()?;
        self.finish(db, l, m, renew || expired).await?;
        Ok(response)
    }
    async fn finish(
        &mut self,
        db: &Store,
        mut l: Locked,
        mut m: Manifest,
        meta_changed: bool,
    ) -> Result<()> {
        let dirty = self.layout.changes(db)?;
        if !dirty.is_empty() {
            l.revision = l.revision.checked_add(1).context("数据库版本超限")?;
            let delta = db.scalar("SELECT delta FROM nice_count", [])?;
            m.count = m.count.checked_add(delta).context("数据库记录数超限")?;
            ensure!(m.count > 0, "外部数据库不可为空");
            self.database
                .flush(&mut l, &dirty, &db.vault, &m.database)
                .await?;
            if l.revision > KEEP && l.revision % 512 == 0 {
                m.floor = l.revision - KEEP;
                self.database.prune(&mut l, m.floor).await?;
            }
        }
        if meta_changed || !dirty.is_empty() {
            save_manifest(&self.database, &mut l, db, &m).await?;
        }
        l.tx.commit().await?;
        self.layout.clear(db)?;
        self.revision = l.revision;
        Ok(())
    }
}
async fn timeout_release(c: &mut Cluster, db: &Store) -> Result<()> {
    timeout(Duration::from_secs(8), async {
        let mut l = c.database.lock().await?;
        let mut m = read_manifest(&c.database, &l, db)?;
        ensure!(m.database == c.instance, "数据库已更换");
        if m.active.remove(&c.id).is_some() {
            receive(&c.database, &mut l, db, &c.layout, &m, c.revision).await?;
            recover(db, &m, false)?;
            c.finish(db, l, m, true).await?;
        } else {
            l.tx.rollback().await?;
        }
        Ok::<_, anyhow::Error>(())
    })
    .await?
}
pub async fn inspect(master: Option<&str>, dest: Option<&Path>) -> Result<Value> {
    let (url, scope) = settings()?;
    let db = new_projection(master, "UTC")?;
    let sql = Database::open(&url, scope).await?;
    let layout = Layout::observe(&db)?;
    let mut l = sql.lock().await?;
    let m = read_manifest(&sql, &l, &db)?;
    receive(&sql, &mut l, &db, &layout, &m, 0).await?;
    l.tx.rollback().await?;
    match dest {
        Some(path) => backup::snapshot_connection(&db, path, &db.vault),
        None => verify::ledger(&db),
    }
}
pub async fn import(master: Option<&str>, src: &Path) -> Result<()> {
    let (url, scope) = settings()?;
    ensure!(
        !src.join("manifest.json").exists(),
        "备份包请先通过 --restore 恢复到新目录"
    );
    ensure!(src.join("niceapi.sqlite").is_file(), "找不到要迁入的数据库");
    let _guard = db::lock(src)?;
    let from = backup::read(src)?;
    let db = new_projection(master, "UTC")?;
    db::validate(&from, &db.vault)?;
    verify::ledger(&from)?;
    let layout = Layout::observe(&db)?;
    let snapshot = layout.snapshot(&from)?;
    layout.apply(&db, &snapshot, true)?;
    backup::isolate(&db, false)?;
    verify::ledger(&db)?;
    let sql = Database::open(&url, scope).await?;
    let mut l = sql.lock().await?;
    let _ = seed(&sql, &mut l, &db, &layout).await?;
    l.tx.commit().await?;
    println!("已迁入新数据库空间，原目录保留。启动前请复核登录、未结算请求和定时任务。");
    Ok(())
}

#[cfg(test)]
#[path = "cluster_tests.rs"]
mod tests;
