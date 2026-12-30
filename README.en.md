<p align="center"><img src="web/brand/01-Logo/mark.svg" width="76" height="76" alt="NiceAPI"></p>
<h1 align="center">NiceAPI</h1>
<p align="center"><strong>Make every call better.</strong><br>A self-hosted AI gateway for developers, teams and operators</p>
<p align="center">
  <a href="https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.4.0-alpha.1"><strong>Download Rust Alpha</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="gateway/openapi.json">OpenAPI</a> ·
  <a href="README.md">简体中文</a>
</p>

Keep one model name in your app. NiceAPI chooses among eligible providers using measured time to first content, output speed, cost and availability. Each receipt records the route, usage and charge. Operators can replay recent usage against a proposed price table before publishing it.

<picture>
  <source media="(max-width: 540px)" srcset="brand/rust/home-mobile.png">
  <img src="brand/rust/home.png" width="100%" alt="Public homepage and interactive routing example">
</picture>

<p align="center"><a href="brand/rust/work.png">Workspace</a> · <a href="brand/rust/rank.png">Model ranking</a> · <a href="brand/rust/compare.png">Compare</a> · <a href="brand/rust/studio.png">Playground</a> · <a href="brand/rust/search.png">Search</a> · <a href="brand/rust/admin.png">Operations</a> · <a href="brand/rust/routing.png">Route preview</a> · <a href="brand/rust/agreement.png">Project pricing</a> · <a href="brand/rust/convert.png">Unit calculator</a> · <a href="brand/rust/wallet.png">Wallet</a></p>

> **v0.4.0-alpha.1** is a public alpha. The native binary embeds the console and SQLite. Use an isolated directory and test accounts. The console and detailed guides are in Simplified Chinese.

Compare time to first content and estimated completion time for your own project. Change the planned output length, compare prices for the same workload and open a side-by-side chat. Use Ctrl+K or ⌘K to copy a model ID. Operators can follow a request from project to provider and inspect each attempt.

The [routing simulator](docs/operations.md#智能选路) can use recent streamed output lengths to compare providers without lowering the client's output limit. Operators can [review catalog prices](docs/price-sync.md), [monitor upstream balances](docs/vendor-balances.md) and enable [member sign-in](docs/identity.md) for trusted providers. For [realtime speech](docs/realtime.md), publish a dedicated model and charge a fixed price per session or offer it for free.

Use the [pricing guide](docs/pricing.md) to configure peak hours, cache lifetimes, long-context tiers, metered tools, multimodal token rates and local batch discounts. The eight editable templates are opt-in USD snapshots. Verify prices and usage reporting with your provider before publishing.

For chats with a session ID, [adaptive routing](docs/operations.md#同一会话优先沿用线路) can reuse a healthy provider within a score tolerance. The [unit calculator](docs/price-convert.md) handles USD and CNY with an explicit exchange rate. Check [key usage](docs/key-usage.md) without an account ([preview](brand/rust/usage.png)) or compare local service health with [Uptime Kuma](docs/status-external.md).

### New in 0.4

- Assign [time-limited duties](docs/identity.md) and review staff actions in a separate [member workspace](brand/rust/duties.png). Enterprise OIDC, Telegram, WeChat and Linux DO are opt-in.
- [Import members and opening balances](docs/migration.md) with a conflict preview. Use [conditional pricing](docs/conditional-pricing.md) to charge for a usage band or switch a rate when several criteria match. [EPay V2](docs/finance.md) supports signed CNY checkout and USD wallet credit.
- Configure [Vertex AI, Bedrock, Dify and Coze](docs/extensions.md) or submit [media tasks](docs/tasks.md). Stage declarative rule packs per project and compare changes before publishing.
- Search [private, short-lived text collections](docs/library.md) using local sparse vectors. [See the console](brand/rust/library.png).

## Quick start

Choose an archive from [Releases](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.4.0-alpha.1), verify the matching entry in `SHA256SUMS` and extract the entire archive. The test builds are unsigned.

| System | Architecture | In-memory demo | Persistent instance |
| --- | --- | --- | --- |
| Windows | x64 or ARM64 | `NiceAPI-Demo.cmd` | `NiceAPI.cmd` |
| Linux | x64 or ARM64 | `./niceapi demo` | `./niceapi` |
| macOS | ARM64 on Apple silicon, x64 on Intel | `./niceapi demo` | `./niceapi` |

Open [127.0.0.1:4198](http://127.0.0.1:4198/) and click **登录**. In demo mode, choose a personal, team, operator or read-only role. Try comparing two models, previewing a batch or simulating a provider outage. The demo uses a local upstream and discards data on exit. Anyone with local access can try the admin role. Keep the demo private and use synthetic data.

## Connect an application

1. Start a persistent instance. Use the one-time setup token in the local terminal to create the first administrator. Keep the data directory (default `.niceapi`) and master key secure.
2. Configure your provider, publish a model alias with routes and prices, then issue a restricted project key. The project key belongs in your application’s server environment.
3. Set your client base URL to `http://127.0.0.1:4198/v1`. Check the permitted models first. Sending actual inference requests may incur provider charges.

```sh
curl -fsS http://127.0.0.1:4198/v1/models -H "Authorization: Bearer $NICEAPI_KEY"
```

[API examples](docs/api.md) cover usage estimates, price version pinning and spending limits. Download the instance contract at `/openapi.json`. The gateway implements common OpenAI, Anthropic and Gemini operations, including streamed text, embeddings and selected media APIs. Check provider-specific options before migrating.

| Workflow | Guides |
| --- | --- |
| Client integration | [OpenAPI](gateway/openapi.json) · [Video tasks](docs/tasks.md) · [JSONL batches](docs/batches.md) |
| Alpha 4 | [Passkeys](docs/passkeys.md) · [Offline price import](docs/price-sync-newapi.md) · [Context compaction](docs/compaction.md) · [Web search and page extraction](docs/search-tools.md) |
| New in v0.3 | [Capability matrix](docs/coverage.md) · [Responses over WebSocket](docs/api.md) · [Batch price editing](docs/price-bulk.md) · [Recovery controls](docs/backup.md) |
| Access | [Registration and sign-in](docs/identity.md) · [Scoped reporting tokens](docs/identity-automation.md) · [Managed request rules](docs/extensions.md) · [Billing review](docs/finance.md) |
| Operators | [Pricing and rollback](docs/pricing.md) · [Usage and refunds](docs/insights.md) · [Health and alerts](docs/operations.md) |
| Teams | [Members, wallet and rewards](docs/workspace.md) · [Plans](docs/subscriptions.md) · [Recovery](docs/operations.md#在线备份与恢复) |

## Upgrade and deployment

For previous Rust releases or [v0.1.0-alpha.2](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2) installations, back up the old database and its master key separately. Stop the old service, then run `./niceapi --clone /path/to/old/.data .niceapi` from a new installation. Run `./niceapi --check` with the same data and key settings. On Windows use `.\niceapi.exe`. Sign in again and review pending accounting, monitoring, pricing schedules and checkout before switching traffic. Keep the original installation intact. See the [upgrade guide](docs/rust.md). The separate [New API importer](docs/migration.md) only stages disabled providers and model drafts.

For a fresh Docker deployment, run `docker compose up -d --build` and read the setup token with `docker compose logs gateway`. The default port is bound to host loopback and data is persisted on a dedicated volume. Set `NICEAPI_ORIGIN` and terminate TLS at a reverse proxy before exposing the service. Use one process per local SQLite directory. Multi-node deployments require the [optional SQL build](docs/cluster.md) and a dedicated PostgreSQL or MySQL database. Environment variables are read from the process.

## Build and verification

You need stable Rust with rustfmt and Clippy, a native C/C++ toolchain and Node.js 24.14+ on the 24.x line. The runtime does not depend on Node.js. The Rust service uses Axum, Tokio and rusqlite. The React console uses TypeScript, HeroUI and Basecoat.

```sh
git clone https://github.com/NiceAPI-Team/niceapi.git
cd niceapi
npm ci --prefix web
npm run check:rust -- --release
./target/release/niceapi --demo
```

The check covers generated contracts, TypeScript, assets, formatting, lints, unit tests and HTTP tests against the compiled executable. The legacy Node implementation remains in `src/` and `public/` for comparison. Its entry points are `npm start` and `npm test`. [Cargo.toml](Cargo.toml) defines the Rust release version.

[Local benchmarks](docs/rust.md#性能对照) include throughput, memory, tail latency and ledger checks against the same simulated upstream. They do not measure commercial providers. Stripe and Creem integrations have been tested with local fixtures only. Verify live billing separately. The project has not undergone an independent security audit.

[Changelog](CHANGELOG.md) · [Feedback](CONTRIBUTING.md) · [Private security reports](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
