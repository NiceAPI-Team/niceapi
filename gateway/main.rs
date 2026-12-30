mod access;
mod adapter;
mod admission;
mod agreements;
mod alerts;
mod api;
mod auth;
mod backup;
mod bands;
mod batch_store;
mod batch_worker;
mod batches;
mod bridge;
mod capacity;
mod catalog;
mod checkout;
#[cfg(feature = "sql-store")]
mod cluster;
mod commerce;
mod compaction;
mod config;
mod crypto;
mod db;
mod demo;
mod diagnostics;
mod error;
mod extensions;
mod filters;
mod finance;
mod identity;
mod imports;
mod insights;
mod inventory;
mod jobs;
mod key_usage;
mod ledger;
mod library;
mod market;
mod measure;
mod media;
mod messages;
mod meter;
mod mfa;
mod migrate;
mod money;
mod monitor;
mod network;
mod notify;
mod operations;
mod plans;
mod pools;
mod pricing;
mod protect;
mod pulse;
mod quality;
mod quotes;
mod realtime;
mod relay;
mod reports;
mod request;
mod rewards;
mod routing;
mod search_tools;
mod server;
mod site;
mod socket;
mod statements;
mod status;
mod stream;
mod tariff;
mod verify;
mod video;
mod web;

use config::{Config, var};
use db::Store;
use std::path::Path;
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1).collect::<Vec<_>>();
    if args.len() == 1 && args[0] == "demo" {
        args[0] = "--demo".into()
    }
    if args.len() == 1 && args[0] == "start" {
        args.clear()
    }
    let master = var("NICEAPI_MASTER_KEY");
    let external = var("NICEAPI_DATABASE_URL").is_some();
    if !external && (var("NICEAPI_NODE_ROLE").is_some() || var("NICEAPI_DATABASE_SCOPE").is_some())
    {
        anyhow::bail!("指定数据库空间或节点角色时必须设置 NICEAPI_DATABASE_URL");
    }
    #[cfg(not(feature = "sql-store"))]
    if external || args.first().is_some_and(|p| p == "--sql-import") {
        anyhow::bail!("当前为单机版，请使用 --features sql-store 构建的版本。不会回退到本地数据库");
    }
    #[cfg(feature = "sql-store")]
    if args.first().is_some_and(|p| p == "--sql-import") {
        anyhow::ensure!(args.len() == 2, "用法：niceapi --sql-import <停机数据目录>");
        return cluster::import(master.as_deref(), Path::new(&args[1])).await;
    }
    match args.first().map(String::as_str) {
        Some("--version" | "-V") => {
            println!("NiceAPI {} · Rust", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Some("--help" | "-h") => {
            println!("NiceAPI {} · Rust
  niceapi                            Start the gateway
  niceapi --demo                     Local, temporary demo
  niceapi --health                   Check local HTTP service\n  niceapi --check                    Verify configured storage and ledger
  niceapi --clone <source> <new-dir> Offline v16 migration
  niceapi --backup <new-dir>         Online snapshot without master.key
  niceapi --verify <backup>          Check manifest, SQLite and ledgers
  niceapi --restore <backup> <new-dir> [master.key]
  niceapi --migrate <snapshot> [--group=default] [--out=review.niceapi.json]
  niceapi --migrate-members <snapshot> --source=site --quota-per-usd=N [--after=ID] [--out=members.niceapi.json]
  niceapi --version",env!("CARGO_PKG_VERSION"));
            #[cfg(feature = "sql-store")]
            println!(
                "  niceapi --sql-import <source>      Import a stopped v16 installation into an empty SQL namespace"
            );
            return Ok(());
        }
        Some("--health") if args.len() == 1 => {
            let cfg = Config::read(false)?;
            let ip = if cfg.host.is_unspecified() {
                std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
            } else {
                cfg.host
            };
            let addr = std::net::SocketAddr::new(ip, cfg.port);
            let reply = reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(std::time::Duration::from_secs(4))
                .build()?
                .get(format!("http://{addr}/healthz"))
                .send()
                .await?
                .error_for_status()?
                .json::<serde_json::Value>()
                .await?;
            anyhow::ensure!(
                reply["ok"] == true && reply["engine"] == "rust",
                "本机网关没有通过健康检查"
            );
            println!(
                "NiceAPI {} · OK",
                reply["version"].as_str().unwrap_or_default()
            );
            return Ok(());
        }
        Some("--backup") | Some("--check")
            if (args[0] == "--backup" && args.len() == 2)
                || (args[0] == "--check" && args.len() == 1) =>
        {
            #[cfg(feature = "sql-store")]
            if external {
                let dest = args.get(1).map(Path::new);
                let stats = cluster::inspect(master.as_deref(), dest).await?;
                println!(
                    "外部数据库完整性与账务检查通过 · {} 笔请求，{} 笔在途",
                    stats["requests"], stats["pending"]
                );
                if dest.is_some() {
                    println!("已完成备份，请单独保管主密钥。");
                }
                return Ok(());
            }
            let root = var("NICEAPI_DATA").unwrap_or_else(|| ".niceapi".into());
            let source = Path::new(&root);
            let stats = if args[0] == "--backup" {
                let v = backup::snapshot(source, Path::new(&args[1]), master.as_deref())?;
                println!("已完成备份，请单独保管主密钥。");
                v
            } else {
                backup::check(source, master.as_deref())?
            };
            println!(
                "SQLite v16 · 完整性与账务检查通过 · {} 笔请求，{} 笔在途",
                stats["requests"], stats["pending"]
            );
            return Ok(());
        }
        Some("--verify") if args.len() == 2 => {
            let stats = backup::verify(Path::new(&args[1]))?;
            println!(
                "备份摘要、完整性与账务检查通过 · {} 笔请求",
                stats["requests"]
            );
            return Ok(());
        }
        Some("--restore") if (3..=4).contains(&args.len()) => {
            backup::restore(
                Path::new(&args[1]),
                Path::new(&args[2]),
                args.get(3).map(Path::new),
                master.as_deref(),
            )?;
            println!("备份已恢复到新目录。启用前请复核待处理的账单、调价、支付与定时任务。");
            return Ok(());
        }
        Some("--migrate") => return migrate::command(&args[1..]),
        Some("--migrate-members") => return identity::members::command(&args[1..]),
        Some("--clone") if args.len() == 3 => {
            backup::clone_offline(Path::new(&args[1]), Path::new(&args[2]), master.as_deref())?;
            println!("数据库已离线复制，完整性及外键校验通过，旧会话已在副本失效。");
            return Ok(());
        }
        None | Some("--demo") if args.len() <= 1 => {}
        _ => anyhow::bail!("不支持该参数，请运行 niceapi --help"),
    }
    let demo = args.first().is_some_and(|v| v == "--demo");
    let mut cfg = Config::read(demo)?;
    let store = if demo {
        let store = Store::demo(&cfg.zone)?;
        cfg.allow = demo::serve(&store).await?;
        store
    } else {
        #[cfg(feature = "sql-store")]
        if external {
            cluster::Cluster::open(master.as_deref(), &cfg.zone).await?
        } else {
            Store::open(&cfg.dir, master.as_deref(), &cfg.zone)?
        }
        #[cfg(not(feature = "sql-store"))]
        Store::open(&cfg.dir, master.as_deref(), &cfg.zone)?
    };
    let listener = tokio::net::TcpListener::bind((cfg.host, cfg.port)).await?;
    let setup = !store.exists("SELECT 1 FROM users", [])?;
    let app = server::Server::create(cfg, store)?;
    println!(
        "NiceAPI {} · Rust · http://{}",
        env!("CARGO_PKG_VERSION"),
        listener.local_addr()?
    );
    if setup {
        println!(
            "首次初始化口令（仅显示在本机，请妥善保管） {}",
            app.cfg.setup
        );
    }
    server::listen(listener, app).await
}
