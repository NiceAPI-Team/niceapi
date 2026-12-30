use super::*;
use crate::crypto::token;
use transport::options;

#[test]
fn transport_requires_authentication_and_verified_tls() {
    for bad in [
        "sqlite://test",
        "mysql://a@b/c",
        "mysql://a:secret@db/db?ssl-mode=preferred",
        "postgres://a:secret@db/db?sslmode=require",
        "postgres://a:secret@127.0.0.1/db?host=untrusted",
        "mysql://a:secret@db/db?sslmode=disabled",
        "postgres://a:s@db/db?sslmode=verify-full&sslmode=disable",
    ] {
        assert!(options(bad).is_err());
    }
    assert!(
        options("postgres://a:s@db/db")
            .unwrap()
            .1
            .contains("verify-full")
    );
    assert!(options("mysql://a:s@127.0.0.1/db?ssl-mode=DISABLED").is_ok());
}

#[test]
fn roundtrip_projection_tracks_replacements_rollbacks_and_rowids() -> Result<()> {
    let k = token();
    let src = new_projection(Some(&k), "UTC")?;
    let dst = new_projection(Some(&k), "UTC")?;
    let layout = Layout::observe(&src)?;
    let replica = Layout::observe(&dst)?;
    let full = layout.snapshot(&src)?;
    replica.apply(&dst, &full, true)?;
    assert_eq!(db::validate(&dst, &dst.vault)?.name(), "UTC");
    assert!(replica.changes(&dst)?.is_empty());
    assert_eq!(dst.scalar("SELECT delta FROM nice_count", [])?, 0);
    src.set("cache:test", &json!({"text":"中文\u{0}值","list":[1,2,3]}))?;
    src.execute("INSERT INTO projects(rowid,id,name,budget,enabled,version,created) VALUES(93,'p','P',500,1,1,1)",[])?;
    src.execute("INSERT INTO service_daily VALUES('abc',123,1,1)", [])?;
    let _ = src.tx(|d| {
        d.set("discarded", &json!(true))?;
        Err::<(), _>(error::Error::conflict())
    });
    let delta = layout.changes(&src)?;
    assert_eq!(src.scalar("SELECT delta FROM nice_count", [])?, 3);
    replica.apply(&dst, &delta, false)?;
    layout.clear(&src)?;
    assert!(replica.changes(&dst)?.is_empty());
    assert_eq!(dst.setting("cache:test")?, src.setting("cache:test")?);
    assert_eq!(
        dst.scalar("SELECT rowid FROM projects WHERE id='p'", [])?,
        93
    );
    assert_eq!(dst.setting("discarded")?, Value::Null);
    assert_eq!(dst.scalar("SELECT n FROM service_daily", [])?, 1);
    src.execute(
        "INSERT OR REPLACE INTO config VALUES('cache:test','true')",
        [],
    )?;
    src.execute("DELETE FROM service_daily", [])?;
    src.execute("UPDATE projects SET name='QQ' WHERE id='p'", [])?;
    let delta = layout.changes(&src)?;
    assert_eq!(src.scalar("SELECT delta FROM nice_count", [])?, -1);
    replica.apply(&dst, &delta, false)?;
    assert!(replica.changes(&dst)?.is_empty());
    assert_eq!(dst.setting("cache:test")?, true);
    assert_eq!(dst.scalar("SELECT count(*) FROM service_daily", [])?, 0);
    assert_eq!(
        dst.scalar("SELECT rowid FROM projects WHERE name='QQ'", [])?,
        93
    );
    assert_eq!(dst.scalar("PRAGMA foreign_keys", [])?, 1);
    assert_eq!(dst.scalar("PRAGMA recursive_triggers", [])?, 1);
    assert!(
        replica
            .apply(&dst, &[delta[0].clone(), delta[0].clone()], false)
            .is_err()
    );
    assert_eq!(dst.scalar("PRAGMA foreign_keys", [])?, 1);
    assert!(dst.db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER)?);
    Ok(())
}
