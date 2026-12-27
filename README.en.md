<p align="center"><img src="public/mark.svg" width="76" height="76" alt="NiceAPI"></p>
<h1 align="center">NiceAPI</h1>
<p align="center"><strong>Keep one model name as your providers change.</strong><br>A lightweight, self-hosted AI gateway for developers and teams</p>
<p align="center">
  <a href="https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2"><strong>Download v0.1.0-alpha.2</strong></a> &nbsp;·&nbsp;
  <a href="#try-it-locally">Demo</a> &nbsp;·&nbsp;
  <a href="#connect-a-provider">First request</a> &nbsp;·&nbsp;
  <a href="docs/api.md">API reference (中文)</a> &nbsp;·&nbsp;
  <a href="README.md">简体中文</a>
</p>

Route OpenAI, Anthropic and Gemini requests through a single gateway. Simulate an outage, preview a price change against past usage, set a team budget, and trace a charge back to the request that generated it.

<picture>
  <source media="(max-width: 540px) and (prefers-color-scheme: dark)" srcset="brand/cover-mobile-dark.png">
  <source media="(max-width: 540px)" srcset="brand/cover-mobile.png">
  <source media="(prefers-color-scheme: dark)" srcset="brand/cover-dark.png">
  <img src="brand/cover-light.png" width="100%" alt="NiceAPI home page with an interactive routing example for latency, throughput and price">
</picture>

> **Alpha** · For single-host testing with a fresh data directory. The console and detailed guides are currently in Simplified Chinese. One process serves the API and UI with embedded SQLite. No runtime npm install, front-end build or Redis service is required.

## Try it locally

Download the matching [release archive](https://github.com/NiceAPI-Team/niceapi/releases/tag/v0.1.0-alpha.2) and `SHA256SUMS`. Verify the SHA-256 of the archive using `Get-FileHash`, `sha256sum` or `shasum -a 256`. Extract the full archive. Each portable package includes Node.js 24.19.0 and its license. The archives are unsigned.

| System | Architecture | Demo | Persistent instance |
| --- | --- | --- | --- |
| Windows | x64 or ARM64 | `NiceAPI-Demo.cmd` | `NiceAPI.cmd` |
| Linux with glibc | x64 or ARM64 | `./niceapi demo` | `./niceapi start` |
| macOS | Apple silicon (ARM64) or Intel (x64) | `./niceapi demo` | `./niceapi start` |

To run from source, use Node.js 24.x starting at 24.14.

```sh
git clone https://github.com/NiceAPI-Team/niceapi.git
cd niceapi
node scripts/demo.js
```

Open the local URL printed in your terminal, usually [127.0.0.1:4199](http://127.0.0.1:4199/). The demo uses a loopback provider and an in-memory database. Local users can enter the sample administrator account. Keep it on your machine and use synthetic data. Select **进入演示** to open the workspace.

### Member workspace

[Dashboard](brand/desk.png) · [Profile](brand/profile.png) · [Wallet](brand/wallet.png) · [Invitations and rewards](brand/rewards.png) · [Workflow guide in Chinese](docs/workspace.md)

Pin models, choose a starting page, set budget and expiry reminders, and switch between projects. Members can review holds and charges, redeem vouchers and preview subscription purchases. Personal rewards stay separate until the user confirms a transfer to a shared project. Approved referrals start with a separate project and an explicit model list.

The sample data enables these flows for the demo. In a new installation, administrators opt in to publishing models, accepting top-up requests, member purchases, check-ins and referrals.

1. **Compare two models.** Open 体验台 (Playground), create a demo key, pick a second model, preview the cost, and stream both answers. Open the receipt for a breakdown.
2. **Simulate a failure.** In 模型与定价 (Models & pricing), click a model's route count and disable the first choice in the [simulator](brand/simulator.png). Adjust the speed or latency target and compare the next choices.
3. **Check a price change.** Edit the cache rate and replay seven days of traffic. Review the [pricing table](brand/price-board.png) and [usage dashboard](brand/insights.png) before publishing.

## Connect a provider

Start the persistent instance with the launcher above, `node src/main.js` from source, or `docker compose up -d --build` in a checkout. Open [127.0.0.1:4198](http://127.0.0.1:4198/). Use the one-time setup token printed in the terminal or `docker compose logs gateway`. Keep setup logs private.

1. Create an administrator. Back up the database and its matching master key separately. The default data directory is `.data/`.
2. In 上游渠道 (Providers), add a provider URL and credential. Listing models does not verify inference access.
3. In 模型与定价, map an upstream model to an alias such as `my-chat`. Publish its prices or explicitly mark it free.
4. In 访问密钥 (API keys), create a project key. Save the value shown once. Supply it to your application as `NICEAPI_KEY`. A live provider may charge for requests.

```sh
curl http://127.0.0.1:4198/v1/chat/completions \
  -H "Authorization: Bearer $NICEAPI_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"my-chat","messages":[{"role":"user","content":"Hello"}],"max_tokens":120,"stream":true}'
```

The OpenAI-compatible base URL is `http://127.0.0.1:4198/v1`. Download the server's [OpenAPI document](http://127.0.0.1:4198/openapi.json) for paths and schemas. For remote access configure `NICEAPI_ORIGIN` and an HTTPS reverse proxy before exposing the persistent instance.

## How a request is handled

| Stage | What you can control |
| --- | --- |
| Protocol | Send Chat and Responses requests to compatible upstreams in either direction. Native Anthropic Messages, Gemini, embeddings, media and asynchronous jobs are also available. Read the [supported subset](docs/api.md) for each protocol. |
| Routing | Filter by capabilities and capacity. Compare eight policies using observed first-content latency, generation speed, failures, load and cost. An optional first-content deadline can switch eligible plain text streams to a backup before any content is forwarded. |
| Spend | Preview the cost, pin a price version and cap the amount. Apply daily, weekly, monthly and lifetime limits. Account separately for upstream cost and customer pricing. |
| Reconciliation | Retrieve receipts by request ID or idempotency key. Missing usage stays pending review. Check refunds against the original request or refund date. |
| Operations | Monitor provider inventory, rotate keys, run budgeted probes, review signed alert events, and opt into a [public status page](brand/status.png). |
| Batch jobs | Upload JSONL, preview the batch, restrict its cost, cancel unprocessed requests and inspect individual receipts. |

## Scope and verification

Use one writer per SQLite data directory. The wallet uses internal USD credits by default. Optional Stripe Checkout has only been tested with local simulated responses and events. Handle cash refunds and disputes separately. Multi-host writes are unsupported. This Alpha has no independent security audit. The importer reads a New API SQLite snapshot or a reviewed JSON export and creates disabled providers and model drafts. Credentials must be provisioned separately.

Run `npm test` and `npm run smoke` in a checkout. The [test notes](README.md#开发与验证) cover optional browser, OpenAPI and SDK checks against local fixtures. The [benchmark](docs/benchmark.md) includes raw measurements, slower cases and reproduction steps. In isolated Chromium sessions, the overview and wallet transferred 86.1% and 81.5% fewer static response bytes compared with Alpha.1. See the [page measurements](docs/benchmark.md#工作区资源量) and separate gateway results. Real upstream limits, pricing, region availability and latency depend on your provider.

[Changelog](CHANGELOG.md) · [Deployment](docs/operations.md) · [Migration](docs/migration.md) · [Report an issue](CONTRIBUTING.md) · [Report a security concern privately](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)
