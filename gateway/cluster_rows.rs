//! The external store owns the committed rows. SQLite is a private, temporary
//! query engine for existing constraints, triggers and billing calculations.
//! Dirty keys live INSIDE the same savepoints as the business operation.
use crate::db::Store;
use anyhow::{Context, Result, ensure};
use rusqlite::{
    Connection,
    config::DbConfig,
    params_from_iter,
    types::{Value as SqlValue, ValueRef},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct Change {
    entity: String,
    key: Vec<Value>,
    row: Option<Vec<Value>>,
}
impl Change {
    pub(super) fn digest(&self) -> String {
        crate::crypto::sha(&format!(
            "{}:{}",
            self.entity,
            Value::Array(self.key.clone())
        ))
    }
    pub(super) fn deleted(&self) -> bool {
        self.row.is_none()
    }
}
struct Table {
    select: String,
    lookup: String,
    delete: String,
    insert: String,
    key: Vec<usize>,
    width: usize,
}
pub(super) struct Layout(BTreeMap<String, Table>);

fn quote(s: &str) -> Result<String> {
    ensure!(
        !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
        "无效的内部表名或列名"
    );
    Ok(format!("\"{s}\""))
}
fn decode(v: &Value) -> Result<SqlValue> {
    match v {
        Value::Null => Ok(SqlValue::Null),
        Value::Number(n) => match n.as_i64() {
            Some(i) => Ok(SqlValue::Integer(i)),
            None if n.is_f64() => Ok(SqlValue::Real(n.as_f64().context("不支持的浮点数")?)),
            _ => anyhow::bail!("数值超出存储范围"),
        },
        Value::String(s) => Ok(SqlValue::Text(s.clone())),
        _ => anyhow::bail!("不支持的数据库字段类型"),
    }
}
fn values(row: &rusqlite::Row<'_>, width: usize) -> Result<Vec<Value>> {
    (0..width)
        .map(|i| {
            Ok(match row.get_ref(i)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(v) => Value::from(v),
                ValueRef::Real(v) if v.is_finite() => Value::from(v),
                ValueRef::Text(v) => Value::from(std::str::from_utf8(v)?),
                _ => anyhow::bail!("不支持的存储类型"),
            })
        })
        .collect()
}
impl Table {
    fn identity(&self, row: &[Value]) -> Vec<Value> {
        self.key.iter().map(|&i| row[i].clone()).collect()
    }
}
impl Layout {
    pub(super) fn observe(db: &Connection) -> Result<Self> {
        db.execute_batch(
            "PRAGMA recursive_triggers = ON;
            CREATE TEMP TABLE nice_dirty(entity TEXT NOT NULL, k TEXT NOT NULL);
            CREATE TEMP TABLE nice_sync(flag INTEGER);
            CREATE TEMP TABLE nice_count(delta INTEGER NOT NULL);
            INSERT INTO nice_count VALUES(0);",
        )?;
        let mut tables = BTreeMap::new();
        let mut list = db.prepare("SELECT name,wr FROM pragma_table_list WHERE schema='main' AND type='table' AND substr(name,1,7)!='sqlite_' ORDER BY name")?;
        let entries = list
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (name, without_id) in entries {
            let table = quote(&name)?;
            let mut columns = Vec::new();
            let mut pk = BTreeMap::new();
            let mut integer_primary = false;
            let mut info = db.prepare(&format!("PRAGMA main.table_info({table})"))?;
            let mut rows = info.query([])?;
            while let Some(r) = rows.next()? {
                let col = r.get::<_, String>(1)?;
                let identity: i64 = r.get(5)?;
                if identity > 0 {
                    pk.insert(identity, columns.len());
                    integer_primary = r.get::<_, String>(2)?.eq_ignore_ascii_case("INTEGER");
                }
                columns.push(quote(&col)?);
            }
            ensure!(!columns.is_empty(), "缺少表定义");
            let key = if without_id || (pk.len() == 1 && integer_primary) {
                pk.into_values().collect::<Vec<_>>()
            } else {
                // Preserve implicit rowids as well. Some paginated API cursors
                // intentionally depend on the original insertion order.
                columns.insert(0, "_rowid_".into());
                vec![0]
            };
            ensure!(!key.is_empty(), "数据库表缺少标识");
            let keys = key.iter().map(|&i| columns[i].clone()).collect::<Vec<_>>();
            let qualifier = |side: &str| {
                keys.iter()
                    .map(|s| format!("{side}.{s}"))
                    .collect::<Vec<_>>()
                    .join(",")
            };
            let statement = |side: &str| {
                format!(
                    "INSERT INTO nice_dirty(entity,k) VALUES('{name}',json_array({}));",
                    qualifier(side)
                )
            };
            let old = statement("OLD");
            let new = statement("NEW");
            for (operation, body) in [
                (
                    "INSERT",
                    format!("{new}UPDATE nice_count SET delta=delta+1;"),
                ),
                ("UPDATE", format!("{old}{new}")),
                (
                    "DELETE",
                    format!("{old}UPDATE nice_count SET delta=delta-1;"),
                ),
            ] {
                db.execute_batch(&format!("CREATE TEMP TRIGGER \"nice_track_{name}_{operation}\" AFTER {operation} ON main.{table}
                    WHEN NOT EXISTS (SELECT 1 FROM nice_sync) BEGIN {body} END;"))?;
            }
            let where_key = keys
                .iter()
                .map(|s| format!("{s}=?"))
                .collect::<Vec<_>>()
                .join(" AND ");
            let fields = columns.join(",");
            let select = format!("SELECT {fields} FROM {table}");
            let placeholders = vec!["?"; columns.len()].join(",");
            tables.insert(
                name,
                Table {
                    lookup: format!("{select} WHERE {where_key}"),
                    delete: format!("DELETE FROM {table} WHERE {where_key}"),
                    insert: format!("INSERT INTO {table}({fields}) VALUES({placeholders})"),
                    select,
                    key,
                    width: columns.len(),
                },
            );
        }
        Ok(Self(tables))
    }
    pub(super) fn snapshot(&self, from: &Connection) -> Result<Vec<Change>> {
        let mut out = Vec::new();
        for (entity, t) in &self.0 {
            let mut stmt = from.prepare(&t.select)?;
            let mut q = stmt.query([])?;
            while let Some(r) = q.next()? {
                let row = values(r, t.width)?;
                out.push(Change {
                    entity: entity.to_owned(),
                    key: t.identity(&row),
                    row: Some(row),
                });
            }
        }
        Ok(out)
    }
    pub(super) fn changes(&self, db: &Connection) -> Result<Vec<Change>> {
        let mut stmt =
            db.prepare_cached("SELECT DISTINCT entity,k FROM nice_dirty ORDER BY entity,k")?;
        let mut q = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(dirty) = q.next()? {
            let entity: String = dirty.get(0)?;
            let t = self.0.get(&entity).context("未知的表")?;
            let key: Vec<Value> = serde_json::from_str(dirty.get_ref(1)?.as_str()?)?;
            let params = key.iter().map(decode).collect::<Result<Vec<_>>>()?;
            let mut lookup = db.prepare_cached(&t.lookup)?;
            let mut found = lookup.query(params_from_iter(params))?;
            let row = found.next()?.map(|r| values(r, t.width)).transpose()?;
            out.push(Change { entity, key, row });
        }
        Ok(out)
    }
    pub(super) fn clear(&self, db: &Connection) -> Result<()> {
        db.execute("DELETE FROM nice_dirty", [])?;
        db.execute("UPDATE nice_count SET delta=0", [])?;
        Ok(())
    }
    pub(super) fn apply(&self, db: &Store, changes: &[Change], full: bool) -> Result<()> {
        if !full && changes.is_empty() {
            return Ok(());
        }
        // Restore the *effects* of the primary's transaction, including its
        // rollups. Never re-execute source SQL or fire billing triggers twice.
        db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false)?;
        let out = (|| -> Result<()> {
            db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, false)?;
            let tx = db.unchecked_transaction()?;
            tx.execute("INSERT INTO nice_sync VALUES(1)", [])?;
            if full {
                for n in self.0.keys() {
                    tx.execute(&format!("DELETE FROM {}", quote(n)?), [])?;
                }
            }
            let mut seen = BTreeSet::new();
            for ch in changes {
                let t = self
                    .0
                    .get(&ch.entity)
                    .context("外部数据库含未知表，请确认版本")?;
                ensure!(
                    ch.key.len() == t.key.len() && seen.insert(ch.digest()),
                    "行标识重复或不匹配"
                );
                if !full {
                    let keys = ch.key.iter().map(decode).collect::<Result<Vec<_>>>()?;
                    tx.prepare_cached(&t.delete)?
                        .execute(params_from_iter(keys))?;
                }
            }
            // Delete all changed rows first so a unique value can move from
            // one row to another regardless of delivery order.
            for ch in changes {
                if let Some(row) = &ch.row {
                    let t = &self.0[&ch.entity];
                    ensure!(
                        row.len() == t.width && t.identity(row) == ch.key,
                        "外部数据库字段不匹配"
                    );
                    let payload = row.iter().map(decode).collect::<Result<Vec<_>>>()?;
                    tx.prepare_cached(&t.insert)?
                        .execute(params_from_iter(payload))?;
                }
            }
            if full {
                ensure!(
                    !tx.prepare("PRAGMA foreign_key_check")?.exists([])?,
                    "外键不一致"
                );
                crate::db::validate(&tx, &db.vault)?;
            }
            tx.execute("DELETE FROM nice_sync", [])?;
            self.clear(&tx)?;
            tx.commit()?;
            db.next_release.set(0);
            Ok(())
        })();
        let fk = db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_FKEY, true);
        let triggers = db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, true);
        ensure!(fk? && triggers?, "无法恢复数据库约束");
        out
    }
}
