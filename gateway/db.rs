//! SQLite has a single writer. Keep it on one dedicated thread, away from
//! Tokio's HTTP workers. No network I/O or password hashing in this queue.
use crate::{
    crypto::{Vault, write_private},
    error::{Error, Result},
};
use chrono::{Datelike, Duration, TimeZone, Utc};
use chrono_tz::Tz;
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Params, Transaction, TransactionBehavior, params,
    types::ValueRef,
};
use serde_json::{Value as V, json};
use std::{fs, ops::Deref, path::Path};
use tokio::sync::{mpsc, oneshot};

pub fn now() -> i64 {
    Utc::now().timestamp_millis()
}
pub fn date(ts: i64, zone: Tz) -> String {
    zone.timestamp_millis_opt(ts)
        .single()
        .unwrap_or_else(|| Utc::now().with_timezone(&zone))
        .format("%Y-%m-%d")
        .to_string()
}
pub fn boundary(ts: i64, zone: Tz, period: &str) -> i64 {
    let Some(dt) = zone.timestamp_millis_opt(ts).single() else {
        return 0;
    };
    let day = dt.date_naive();
    let start = match period {
        "day" => day,
        "month" => day.with_day(1).unwrap(),
        "week" => day - Duration::days(day.weekday().num_days_from_monday() as i64),
        "year" => day.with_ordinal(1).unwrap(),
        _ => return 0,
    };
    let midnight = start.and_hms_opt(0, 0, 0).unwrap();
    // Certain IANA zones skip or repeat local midnight.
    (0..=1440)
        .find_map(|min| {
            zone.from_local_datetime(&(midnight + Duration::minutes(min)))
                .earliest()
        })
        .map(|t| t.timestamp_millis())
        .unwrap_or(0)
}
pub fn from_json(s: &str) -> Result<V> {
    serde_json::from_str(s).map_err(|_| Error::internal())
}
pub(crate) fn row_json(row: &rusqlite::Row<'_>) -> rusqlite::Result<V> {
    let mut obj = serde_json::Map::new();
    for (i, name) in row.as_ref().column_names().iter().enumerate() {
        let (name, kind) = name.split_once(':').unwrap_or((name, ""));
        let value = match row.get_ref(i)? {
            ValueRef::Null => V::Null,
            ValueRef::Integer(n) if kind == "bool" => V::Bool(n != 0),
            ValueRef::Integer(n) => n.into(),
            ValueRef::Real(n) => json!(n),
            ValueRef::Text(txt) if kind == "json" => serde_json::from_slice(txt).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    i,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?,
            ValueRef::Text(txt) => V::String(String::from_utf8_lossy(txt).into_owned()),
            ValueRef::Blob(_) => {
                return Err(rusqlite::Error::InvalidColumnType(
                    i,
                    name.to_string(),
                    rusqlite::types::Type::Blob,
                ));
            }
        };
        obj.insert(name.to_owned(), value);
    }
    Ok(V::Object(obj))
}
pub struct Store {
    conn: Connection,
    pub vault: Vault,
    pub zone: Tz,
    pub next_release: std::cell::Cell<i64>,
    _instance: Connection,
    #[cfg(feature = "sql-store")]
    pub(crate) cluster: Option<Box<crate::cluster::Cluster>>,
    #[cfg(feature = "sql-store")]
    pub(crate) database_status: std::cell::RefCell<V>,
}
impl Deref for Store {
    type Target = Connection;
    fn deref(&self) -> &Self::Target {
        &self.conn
    }
}
pub(crate) fn lock(dir: &Path) -> anyhow::Result<Connection> {
    let lock = Connection::open(dir.join("instance.lock"))?;
    lock.execute_batch("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE")
        .map_err(|_| anyhow::anyhow!("此数据目录已由另一实例占用，请先停止旧服务"))?;
    Ok(lock)
}
pub(crate) fn make_dir(dir: &Path) -> std::io::Result<()> {
    let mut opts = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        opts.mode(0o700);
    }
    opts.recursive(true).create(dir)
}
pub(crate) fn validate(db: &Connection, vault: &Vault) -> anyhow::Result<Tz> {
    let version = db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?;
    anyhow::ensure!(
        version == 16,
        "需要 NiceAPI v16 数据库，检测到 v{version}。请先使用匹配版本完成升级。"
    );
    let raw: String = db.query_row("SELECT value FROM config WHERE key='check'", [], |r| {
        r.get(0)
    })?;
    let probe: String = serde_json::from_str(&raw)?;
    anyhow::ensure!(
        vault.open(&probe, "installation").as_deref().ok() == Some("niceapi"),
        "主密钥与数据库不匹配，请恢复原密钥"
    );
    let zone: String = db.query_row("SELECT value FROM config WHERE key='zone'", [], |r| {
        r.get(0)
    })?;
    serde_json::from_str::<String>(&zone)?
        .parse()
        .map_err(|_| anyhow::anyhow!("数据库时区无效"))
}
impl Store {
    pub fn demo(timezone: &str) -> anyhow::Result<Self> {
        Self::initialize(
            Connection::open_in_memory()?,
            Connection::open_in_memory()?,
            Vault::ephemeral(),
            timezone,
            true,
        )
    }
    pub fn open(dir: &Path, master: Option<&str>, timezone: &str) -> anyhow::Result<Self> {
        make_dir(dir)?;
        let _instance = lock(dir)?;
        let vault = Vault::load(dir, master)?;
        let path = dir.join("niceapi.sqlite");
        let new = !path.exists() || fs::metadata(&path)?.len() == 0;
        if !path.exists() {
            write_private(&path, &[])?
        }
        let conn = Connection::open(path)?;
        Self::initialize(conn, _instance, vault, timezone, new)
    }
    #[cfg(feature = "sql-store")]
    pub(crate) fn projection(vault: Vault, timezone: &str) -> anyhow::Result<Self> {
        // Empty filename asks SQLite for a private temporary database. The
        // operating system owns cleanup; never re-open a stale local replica.
        Self::initialize(
            Connection::open("")?,
            Connection::open_in_memory()?,
            vault,
            timezone,
            true,
        )
    }
    fn initialize(
        conn: Connection,
        _instance: Connection,
        vault: Vault,
        timezone: &str,
        new: bool,
    ) -> anyhow::Result<Self> {
        conn.set_prepared_statement_cache_capacity(160);
        conn.execute_batch(
            "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;",
        )?;
        if new {
            let _: Tz = timezone
                .parse()
                .map_err(|_| anyhow::anyhow!("NICEAPI_TIMEZONE 时区无效"))?;
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(include_str!("schema.sql"))?;
            tx.execute(
                "INSERT INTO config VALUES ('check',?),('zone',?)",
                params![
                    json!(vault.seal("niceapi", "installation")?).to_string(),
                    json!(timezone).to_string()
                ],
            )?;
            tx.execute(
                "INSERT INTO projects VALUES ('default','默认项目',NULL,1,1,?)",
                [now()],
            )?;
            tx.commit()?;
        }
        let zone = validate(&conn, &vault)?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")?;
        let store = Store {
            conn,
            vault,
            zone,
            _instance,
            next_release: std::cell::Cell::new(0),
            #[cfg(feature = "sql-store")]
            cluster: None,
            #[cfg(feature = "sql-store")]
            database_status: std::cell::RefCell::new(V::Null),
        };
        store.tx(|db| {
            crate::finance::ensure(db)?;
            crate::capacity::ensure(db)?;
            db.execute("DELETE FROM config WHERE key GLOB 'cluster:pending:*'", [])?;
            db.recover()
        })?;
        Ok(store)
    }
    pub(crate) fn recover(&self) -> Result<()> {
        let db = self;
        let t = now();
        let recovered=db.execute("UPDATE requests SET status='review',ended=?1,elapsed=?1-started,error='restart_unknown' WHERE status='pending' AND NOT EXISTS(SELECT 1 FROM config c WHERE c.key='cluster:pending:'||requests.id) AND NOT EXISTS(SELECT 1 FROM video_tasks j WHERE j.request=requests.id AND j.next IS NOT NULL)",[t])?;
        crate::batch_store::recover(db)?;
        if recovered != 0 {
            db.audit("system", "recover", "requests", json!({"count":recovered}))?;
        }
        db.execute("DELETE FROM sessions WHERE expires<=?", [t])?;
        db.execute("DELETE FROM response_links WHERE expires<=?", [t])?;
        db.execute("DELETE FROM key_grace WHERE expires<=?", [t])?;
        db.execute("DELETE FROM enrollments", [])?;
        db.execute("UPDATE monitors SET enabled=0,due=NULL,version=version+1,reason='interrupted' WHERE EXISTS (SELECT 1 FROM measurements r WHERE r.monitor=monitors.id AND r.ended IS NULL)",[])?;
        db.execute("UPDATE measurements SET ended=?,status='interrupted',error='restart' WHERE ended IS NULL",[t])?;
        db.execute(
            "DELETE FROM measurements WHERE ended IS NOT NULL AND started<?",
            [t - 30 * 86400000_i64],
        )?;
        // Imported paid checks need an explicit preview with this engine.
        db.execute("UPDATE monitors SET enabled=0,due=NULL,version=version+1,reason='reconfirm' WHERE enabled=1 AND coalesce(json_extract(config,'$.engine'),'')!='rust-v1'",[])?;
        Ok(())
    }
    pub fn tx<T>(&self, work: impl FnOnce(&Store) -> Result<T>) -> Result<T> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let output = work(self)?;
        tx.commit()?;
        Ok(output)
    }
    pub fn one(&self, sql: &str, params: impl Params) -> Result<V> {
        Ok(self.prepare_cached(sql)?.query_row(params, row_json)?)
    }
    pub fn find(&self, sql: &str, params: impl Params) -> Result<Option<V>> {
        Ok(self
            .prepare_cached(sql)?
            .query_row(params, row_json)
            .optional()?)
    }
    pub fn all(&self, sql: &str, params: impl Params) -> Result<Vec<V>> {
        let mut st = self.prepare_cached(sql)?;
        Ok(st
            .query_map(params, row_json)?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }
    pub fn scalar(&self, sql: &str, params: impl Params) -> Result<i64> {
        Ok(self
            .prepare_cached(sql)?
            .query_row(params, |row| row.get::<_, Option<i64>>(0))?
            .unwrap_or(0))
    }
    pub fn exists(&self, sql: &str, params: impl Params) -> Result<bool> {
        Ok(self.prepare_cached(sql)?.exists(params)?)
    }
    pub fn setting(&self, key: &str) -> Result<V> {
        let x: Option<String> = self
            .prepare_cached("SELECT value FROM config WHERE key=?")?
            .query_row([key], |r| r.get(0))
            .optional()?;
        x.as_deref().map(from_json).unwrap_or(Ok(V::Null))
    }
    pub fn set(&self, key: &str, v: &V) -> Result<()> {
        self.execute(
            "INSERT INTO config VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![key, v.to_string()],
        )?;
        Ok(())
    }
    pub fn audit(&self, actor: &str, action: &str, subject: &str, detail: V) -> Result<()> {
        self.prepare_cached("INSERT INTO audit(at,actor,action,subject,detail) VALUES(?,?,?,?,?)")?
            .execute(params![now(), actor, action, subject, detail.to_string()])?;
        Ok(())
    }
}

type Task = Box<dyn FnOnce(&Store) + Send>;
type Reply = Box<dyn FnOnce() + Send>;
type Write = Box<dyn FnOnce(&Store) -> (bool, Reply) + Send>;
enum Work {
    Close(oneshot::Sender<Result<()>>),
    Call(Box<dyn FnOnce(&Store) -> Reply + Send>),
    Write(Write),
}
#[derive(Clone)]
pub struct Db(mpsc::Sender<Work>, Option<mpsc::Sender<Task>>);

/// Commit adjacent writes in one FULL-synchronous WAL transaction. A failed
/// request rolls back to its own savepoint. No acknowledgement (and therefore
/// no upstream send) may escape before a successful outer commit. Dropping the
/// replies on any SQLite failure causes waiting callers to receive a 503.
fn collect_group(
    store: &Store,
    first: Write,
    rx: &mut mpsc::Receiver<Work>,
    pending: &mut Option<Work>,
) -> Result<Vec<Reply>> {
    crate::pricing::ensure(store)?;
    let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate)?;
    let mut replies = Vec::with_capacity(8);
    let mut write = first;
    let start = std::time::Instant::now();
    loop {
        tx.execute_batch("SAVEPOINT niceapi_request")?;
        let (ok, reply) = write(store);
        if !ok {
            tx.execute_batch("ROLLBACK TO niceapi_request")?;
        }
        tx.execute_batch("RELEASE niceapi_request")?;
        replies.push(reply);
        // Don't wait for traffic. Bound busy groups to protect tail latency
        // and stop at a read barrier or before a scheduled price transition.
        if replies.len() >= 24
            || start.elapsed().as_millis() >= 3
            || store.next_release.get() <= now()
        {
            break;
        }
        match rx.try_recv() {
            Ok(Work::Write(next)) => write = next,
            Ok(call) => {
                *pending = Some(call);
                break;
            }
            Err(_) => break,
        }
    }
    tx.commit()?;
    Ok(replies)
}

fn report_reader(store: &Store) -> anyhow::Result<Option<mpsc::Sender<Task>>> {
    let Some(path) = store.conn.path().filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.execute_batch(
        "PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=4000;",
    )?;
    conn.set_prepared_statement_cache_capacity(32);
    // Read-only reports never need the installation's encryption key.
    let reader = Store {
        conn,
        zone: store.zone,
        vault: Vault::ephemeral(),
        _instance: Connection::open_in_memory()?,
        next_release: std::cell::Cell::new(0),
        #[cfg(feature = "sql-store")]
        cluster: None,
        #[cfg(feature = "sql-store")]
        database_status: std::cell::RefCell::new(V::Null),
    };
    let (tx, mut rx) = mpsc::channel::<Task>(12);
    std::thread::Builder::new()
        .name("niceapi-reports".into())
        .spawn(move || {
            while let Some(work) = rx.blocking_recv() {
                work(&reader)
            }
        })?;
    Ok(Some(tx))
}
impl Db {
    pub fn start(store: Store) -> anyhow::Result<Self> {
        #[cfg(feature = "sql-store")]
        let (store, mut cluster) = {
            let mut state = store;
            let c = state.cluster.take();
            (state, c)
        };
        #[cfg(feature = "sql-store")]
        let reports = if cluster.is_some() {
            None
        } else {
            report_reader(&store)?
        };
        #[cfg(not(feature = "sql-store"))]
        let reports = report_reader(&store)?;
        let (tx, mut rx) = mpsc::channel::<Work>(1024);
        std::thread::Builder::new()
            .name("niceapi-sqlite".into())
            .spawn(move || {
                let mut pending = None;
                while let Some(work) = pending.take().or_else(|| rx.blocking_recv()) {
                    if let Work::Close(done) = work {
                        #[cfg(feature = "sql-store")]
                        let result = cluster.as_mut().map_or(Ok(()), |c| c.release(&store));
                        #[cfg(not(feature = "sql-store"))]
                        let result = Ok(());
                        let _ = done.send(result);
                        break;
                    }
                    let run = || match work {
                        Work::Close(_) => unreachable!(),
                        Work::Call(call) => Ok(vec![call(&store)]),
                        Work::Write(first) => collect_group(&store, first, &mut rx, &mut pending),
                    };
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        #[cfg(feature = "sql-store")]
                        if let Some(c) = cluster.as_mut() {
                            return c.dispatch(&store, run);
                        }
                        run()
                    }));
                    if let Ok(Ok(replies)) = result {
                        for reply in replies {
                            reply()
                        }
                    } else {
                        store.next_release.set(0);
                        #[cfg(feature = "sql-store")]
                        if let Some(c) = cluster.as_mut() {
                            c.invalidate();
                        }
                        eprintln!("Database operation failed. No pending write acknowledged.");
                    }
                }
            })?;
        Ok(Self(tx, reports))
    }
    pub async fn close(&self) -> Result<()> {
        let (tx, rx) = oneshot::channel();
        self.0
            .send(Work::Close(tx))
            .await
            .map_err(|_| Error::busy())?;
        rx.await.map_err(|_| Error::busy())?
    }
    /// A bounded read-only worker keeps aggregation and CSV exports off the
    /// settlement queue. Session scope and results use the same WAL snapshot.
    pub async fn report<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Store) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let Some(reader) = &self.1 else {
            return self.call(f).await;
        };
        let (tx, rx) = oneshot::channel();
        reader
            .try_send(Box::new(move |s| {
                if tx.is_closed() {
                    return;
                }
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let tx = s.unchecked_transaction()?;
                    let value = f(s)?;
                    tx.commit()?;
                    Ok(value)
                }))
                .unwrap_or_else(|_| Err(Error::internal()));
                let _ = tx.send(result);
            }))
            .map_err(|_| Error::new(503, "reports_busy", "正在生成其他报表，请稍后再试"))?;
        rx.await.map_err(|_| Error::busy())?
    }
    pub async fn call<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Store) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (tx, rx) = oneshot::channel();
        self.0
            .send(Work::Call(Box::new(move |s| {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    crate::pricing::ensure(s)?;
                    f(s)
                }))
                .unwrap_or_else(|_| Err(Error::internal()));
                Box::new(move || {
                    let _ = tx.send(result);
                })
            })))
            .await
            .map_err(|_| Error::busy())?;
        rx.await.map_err(|_| Error::busy())?
    }
    pub async fn write<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Store) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (tx, rx) = oneshot::channel();
        self.0
            .send(Work::Write(Box::new(move |s| {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(s)))
                    .unwrap_or_else(|_| Err(Error::internal()));
                (
                    result.is_ok(),
                    Box::new(move || {
                        let _ = tx.send(result);
                    }),
                )
            })))
            .await
            .map_err(|_| Error::busy())?;
        rx.await.map_err(|_| Error::busy())?
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn commit_group(
        store: &Store,
        first: Write,
        rx: &mut mpsc::Receiver<Work>,
        pending: &mut Option<Work>,
    ) -> Result<()> {
        for reply in collect_group(store, first, rx, pending)? {
            reply()
        }
        Ok(())
    }
    #[test]
    fn grouped_writes_preserve_order_and_rollback() {
        use std::sync::{Arc, Mutex};
        let store = Store::demo("UTC").unwrap();
        let (tx, mut rx) = mpsc::channel(10);
        let replies = Arc::new(Mutex::new(vec![]));
        let write = |n: i64, ok: bool| -> Write {
            let replies = replies.clone();
            Box::new(move |s| {
                let old = s.setting("counter").unwrap().as_i64().unwrap_or(0);
                s.set("counter", &json!(n)).unwrap();
                assert!(!s.is_autocommit());
                (
                    ok,
                    Box::new(move || replies.lock().unwrap().push((old, n, ok))),
                )
            })
        };
        tx.try_send(Work::Write(write(2, false))).unwrap();
        tx.try_send(Work::Write(write(3, true))).unwrap();
        tx.try_send(Work::Call(Box::new(|_| Box::new(|| {}))))
            .unwrap();
        let mut pending = None;
        commit_group(&store, write(1, true), &mut rx, &mut pending).unwrap();
        // Slow CI runners can hit the elapsed-time guard before the read.
        while pending.is_none() {
            match rx.try_recv().unwrap() {
                Work::Close(_) => unreachable!(),
                Work::Call(f) => {
                    pending = Some(Work::Call(f));
                }
                Work::Write(f) => commit_group(&store, f, &mut rx, &mut pending).unwrap(),
            }
        }
        assert_eq!(store.setting("counter").unwrap(), json!(3));
        assert_eq!(
            *replies.lock().unwrap(),
            vec![(0, 1, true), (1, 2, false), (1, 3, true)]
        );
    }
    #[test]
    fn failed_commit_does_not_acknowledge_or_partially_write() {
        let store = Store::demo("UTC").unwrap();
        let (_tx, mut rx) = mpsc::channel(1);
        let write: Write = Box::new(|s| {
            s.execute_batch("PRAGMA defer_foreign_keys=ON; INSERT INTO wallets (project,balance,held,version) VALUES ('absent',0,0,1)").unwrap();
            s.set("counter", &json!(9)).unwrap();
            (true, Box::new(|| panic!("failed commit was acknowledged")))
        });
        assert!(commit_group(&store, write, &mut rx, &mut None).is_err());
        assert_eq!(store.setting("counter").unwrap(), V::Null);
    }
    #[test]
    fn clone_lock_rollback_and_key() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("primary");
        let store = Store::open(&dir, None, "Asia/Shanghai").unwrap();
        assert!(Store::open(&dir, None, "Asia/Shanghai").is_err());
        let err = store.tx(|s| {
            s.set("example", &json!(1))?;
            Err::<(), _>(Error::invalid("abort"))
        });
        assert!(err.is_err());
        assert_eq!(store.setting("example").unwrap(), V::Null);
        store.set("example", &json!(2)).unwrap();
        drop(store);
        let copy = root.path().join("copy");
        crate::backup::clone_offline(&dir, &copy, None).unwrap();
        assert!(crate::backup::clone_offline(&dir, &copy, None).is_err());
        let db = Store::open(&copy, None, "UTC").unwrap();
        assert_eq!(db.setting("example").unwrap(), json!(2));
        assert_eq!(db.zone.name(), "Asia/Shanghai");
        drop(db);
        assert!(Store::open(&copy, Some(&crate::crypto::token()), "UTC").is_err());
    }
}
