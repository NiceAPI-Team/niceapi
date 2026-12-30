//! PostgreSQL / MySQL transport. SQL text is fixed, with driver-specific
//! placeholders. Row changes and the new revision share a database lock.
use super::rows::Change;
use crate::crypto::Vault;
use anyhow::{Context, Result, ensure};
use futures_util::TryStreamExt;
use sqlx::{Any, AnyPool, AssertSqlSafe, Row, Transaction, any::AnyPoolOptions};
use std::time::Duration;
use url::Url;
use zeroize::Zeroizing;

pub(super) type Tx = Transaction<'static, Any>;
pub(super) struct Database {
    pool: AnyPool,
    pg: bool,
    scope: String,
}
pub(super) struct Locked {
    pub(super) tx: Tx,
    pub(super) revision: i64,
    pub(super) now: i64,
    pub(super) manifest: String,
}

pub(super) fn options(raw: &str) -> Result<(bool, Zeroizing<String>)> {
    let mut url = Url::parse(raw).map_err(|_| anyhow::anyhow!("外部数据库地址格式错误"))?;
    let pg = match url.scheme() {
        "postgres" | "postgresql" => true,
        "mysql" => false,
        _ => anyhow::bail!("请选择 postgres、postgresql 或 mysql 协议"),
    };
    let host = url.host_str().context("数据库缺少主机")?;
    let local = matches!(host, "127.0.0.1" | "localhost" | "[::1]");
    ensure!(
        !url.username().is_empty()
            && url.password().is_some_and(|v| !v.is_empty())
            && url.fragment().is_none()
            && url.path().len() > 1
            && !url.path()[1..].contains('/'),
        "请指定数据库、账号和密码"
    );
    let mut mode = None;
    let mut certificate = None;
    let required = if pg { "verify-full" } else { "verify_identity" };
    for (k, v) in url.query_pairs() {
        match k.as_ref() {
            "sslmode" | "ssl-mode" => {
                let normalized = v.to_ascii_lowercase().replace('_', "-");
                ensure!(
                    mode.is_none()
                        && (normalized == required.replace('_', "-")
                            || (local && normalized == if pg { "disable" } else { "disabled" })),
                    "外部数据库连接需验证服务端身份，本机可显式禁用 TLS"
                );
                mode = Some(if normalized.starts_with("verify") {
                    required
                } else if pg {
                    "disable"
                } else {
                    "disabled"
                });
            }
            "sslrootcert" if pg && certificate.is_none() && !v.is_empty() => {
                certificate = Some(v.into_owned())
            }
            "ssl-ca" if !pg && certificate.is_none() && !v.is_empty() => {
                certificate = Some(v.into_owned())
            }
            _ => anyhow::bail!("数据库地址只接受 TLS 模式和 CA 证书路径参数"),
        }
    }
    url.set_query(None);
    url.query_pairs_mut()
        .append_pair("sslmode", mode.unwrap_or(required));
    if let Some(ca) = certificate {
        url.query_pairs_mut()
            .append_pair(if pg { "sslrootcert" } else { "ssl-ca" }, &ca);
    }
    Ok((pg, Zeroizing::new(url.to_string())))
}
impl Database {
    pub(super) async fn open(raw: &str, scope: String) -> Result<Self> {
        use sqlx::ConnectOptions;
        let (pg, uri) = options(raw)?;
        sqlx::any::install_default_drivers();
        let opts = uri
            .parse::<sqlx::any::AnyConnectOptions>()
            .map_err(|_| anyhow::anyhow!("数据库连接参数无效"))?
            .disable_statement_logging();
        let pool = AnyPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(6))
            .connect_with(opts)
            .await
            .map_err(|_| anyhow::anyhow!("无法连接外部数据库，请检查权限、证书和地址"))?;
        let db = Self { pg, pool, scope };
        db.ensure().await.map_err(|_| {
            anyhow::anyhow!("无法建立数据库表，请检查 DDL 权限并使用 PostgreSQL 或 MySQL 8 InnoDB")
        })?;
        Ok(db)
    }
    pub(super) fn name(&self) -> &'static str {
        if self.pg { "PostgreSQL" } else { "MySQL" }
    }
    async fn ensure(&self) -> Result<()> {
        let (meta, rows, upsert) = if self.pg {
            (
                "CREATE TABLE IF NOT EXISTS niceapi_v1_meta (scope VARCHAR(48) PRIMARY KEY, revision BIGINT NOT NULL, manifest TEXT NOT NULL)",
                "CREATE TABLE IF NOT EXISTS niceapi_v1_rows (scope VARCHAR(48) NOT NULL, address VARCHAR(64) NOT NULL, revision BIGINT NOT NULL, removed BIGINT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(scope,address))",
                "INSERT INTO niceapi_v1_meta(scope,revision,manifest) VALUES ($1,0,'') ON CONFLICT(scope) DO NOTHING",
            )
        } else {
            (
                "CREATE TABLE IF NOT EXISTS niceapi_v1_meta (scope VARCHAR(48) PRIMARY KEY, revision BIGINT NOT NULL, manifest LONGTEXT NOT NULL) ENGINE=InnoDB",
                "CREATE TABLE IF NOT EXISTS niceapi_v1_rows (scope VARCHAR(48) NOT NULL, address VARCHAR(64) NOT NULL, revision BIGINT NOT NULL, removed BIGINT NOT NULL, payload LONGTEXT NOT NULL, PRIMARY KEY(scope,address), INDEX niceapi_v1_idx(scope,revision)) ENGINE=InnoDB",
                "INSERT INTO niceapi_v1_meta(scope,revision,manifest) VALUES (?,0,'') ON DUPLICATE KEY UPDATE revision=revision",
            )
        };
        sqlx::query(meta).execute(&self.pool).await?;
        sqlx::query(rows).execute(&self.pool).await?;
        if self.pg {
            sqlx::query(
                "CREATE INDEX IF NOT EXISTS niceapi_v1_idx ON niceapi_v1_rows(scope,revision)",
            )
            .execute(&self.pool)
            .await?;
        } else {
            let count:i64=sqlx::query("SELECT CAST(COUNT(*) AS SIGNED) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('niceapi_v1_rows','niceapi_v1_meta') AND ENGINE='InnoDB'").fetch_one(&self.pool).await?.try_get(0)?;
            ensure!(count == 2, "MySQL 需使用 InnoDB");
        }
        sqlx::query(upsert)
            .bind(&self.scope)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
    pub(super) async fn lock(&self) -> Result<Locked> {
        let mut tx = self.pool.begin().await?;
        let query = if self.pg {
            "SELECT revision,manifest,CAST(EXTRACT(EPOCH FROM clock_timestamp()) AS BIGINT) FROM niceapi_v1_meta WHERE scope=$1 FOR UPDATE"
        } else {
            "SELECT revision,manifest,CAST(UNIX_TIMESTAMP() AS SIGNED) FROM niceapi_v1_meta WHERE scope=? FOR UPDATE"
        };
        let row = sqlx::query(query)
            .bind(&self.scope)
            .fetch_one(&mut *tx)
            .await?;
        Ok(Locked {
            tx,
            revision: row.try_get(0)?,
            manifest: row.try_get(1)?,
            now: row.try_get(2)?,
        })
    }
    pub(super) fn label(&self, rev: i64) -> String {
        format!("niceapi-database-v1:{}:{rev}", self.scope)
    }
    pub(super) async fn pull(
        &self,
        locked: &mut Locked,
        after: i64,
        vault: &Vault,
        db_id: &str,
    ) -> Result<Vec<Change>> {
        let query = if self.pg {
            "SELECT address,revision,payload,removed FROM niceapi_v1_rows WHERE scope=$1 AND revision>$2"
        } else {
            "SELECT address,revision,payload,removed FROM niceapi_v1_rows WHERE scope=? AND revision>?"
        };
        let mut rows = sqlx::query(query)
            .bind(&self.scope)
            .bind(after)
            .fetch(&mut *locked.tx);
        let mut changes = Vec::new();
        while let Some(r) = rows.try_next().await? {
            let id: String = r.try_get(0)?;
            let revision: i64 = r.try_get(1)?;
            let payload: String = r.try_get(2)?;
            let removed: i64 = r.try_get(3)?;
            ensure!(
                revision > after && revision <= locked.revision,
                "外部数据库版本不一致"
            );
            let raw = Zeroizing::new(vault.open(&payload, &format!("{db_id}:{revision}:{id}"))?);
            let v: Change = serde_json::from_str(&raw)?;
            ensure!(
                v.digest() == id && i64::from(v.deleted()) == removed,
                "数据库行校验失败"
            );
            changes.push(v);
        }
        Ok(changes)
    }
    pub(super) async fn flush(
        &self,
        locked: &mut Locked,
        changes: &[Change],
        vault: &Vault,
        db_id: &str,
    ) -> Result<()> {
        let mut batch = Vec::with_capacity(128);
        let mut bytes = 0;
        for c in changes {
            let id = c.digest();
            let raw = Zeroizing::new(serde_json::to_string(c)?);
            let payload = vault.seal(&raw, &format!("{db_id}:{}:{id}", locked.revision))?;
            if !batch.is_empty() && (batch.len() == 128 || bytes + payload.len() > 1024 * 1024) {
                self.send(locked, &batch).await?;
                batch.clear();
                bytes = 0;
            }
            bytes += payload.len();
            batch.push((id, payload, i64::from(c.deleted())));
        }
        if !batch.is_empty() {
            self.send(locked, &batch).await?
        }
        Ok(())
    }
    async fn send(&self, locked: &mut Locked, batch: &[(String, String, i64)]) -> Result<()> {
        // Dynamic text is bounded to numbered placeholders. All data,
        // including namespace, ciphertext and hashes, is bound separately.
        let mut query = String::from(
            "INSERT INTO niceapi_v1_rows(scope,address,revision,removed,payload) VALUES ",
        );
        for i in 0..batch.len() {
            if i != 0 {
                query.push(',')
            }
            if self.pg {
                let n = i * 5;
                query.push_str(&format!(
                    "(${},${},${},${},${})",
                    n + 1,
                    n + 2,
                    n + 3,
                    n + 4,
                    n + 5
                ));
            } else {
                query.push_str("(?,?,?,?,?)")
            }
        }
        query.push_str(if self.pg {
            " ON CONFLICT(scope,address) DO UPDATE SET revision=EXCLUDED.revision,removed=EXCLUDED.removed,payload=EXCLUDED.payload"
        }else{
            " ON DUPLICATE KEY UPDATE revision=VALUES(revision),removed=VALUES(removed),payload=VALUES(payload)"
        });
        let mut q = sqlx::query(AssertSqlSafe(query));
        for (k, payload, removed) in batch {
            q = q
                .bind(&self.scope)
                .bind(k)
                .bind(locked.revision)
                .bind(*removed)
                .bind(payload);
        }
        q.execute(&mut *locked.tx).await?;
        Ok(())
    }
    pub(super) async fn publish(&self, locked: &mut Locked, manifest: String) -> Result<()> {
        let q = if self.pg {
            "UPDATE niceapi_v1_meta SET revision=$1,manifest=$2 WHERE scope=$3"
        } else {
            "UPDATE niceapi_v1_meta SET revision=?,manifest=? WHERE scope=?"
        };
        let updated = sqlx::query(q)
            .bind(locked.revision)
            .bind(manifest)
            .bind(&self.scope)
            .execute(&mut *locked.tx)
            .await?
            .rows_affected();
        ensure!(updated == 1, "数据库提交失败");
        Ok(())
    }
    pub(super) async fn prune(&self, locked: &mut Locked, floor: i64) -> Result<()> {
        let q = if self.pg {
            "DELETE FROM niceapi_v1_rows WHERE scope=$1 AND removed=1 AND revision<=$2"
        } else {
            "DELETE FROM niceapi_v1_rows WHERE scope=? AND removed=1 AND revision<=?"
        };
        sqlx::query(q)
            .bind(&self.scope)
            .bind(floor)
            .execute(&mut *locked.tx)
            .await?;
        Ok(())
    }
}
