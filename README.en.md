<div align="center">

<img src="./assets/prod/t3-black-web-icon-192x192.png" width="84" height="84" alt="Z3 Code" />

<h1>Z3 Code</h1>

<p><strong>A personal multi-model AI coding workbench customized from T3 Code</strong></p>

<p>
  <a href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.15"><img src="https://img.shields.io/badge/Upstream-T3%20Code%20v0.1.15-18181b?style=flat-square" alt="Upstream T3 Code v0.1.15" /></a>
  <img src="https://img.shields.io/badge/Locales-Simplified%20Chinese%20%2F%20English-2563eb?style=flat-square" alt="Locales: Simplified Chinese / English" />
  <img src="https://img.shields.io/badge/Runtime-Node%2026.14%20%C2%B7%20pnpm%2012.26-0f766e?style=flat-square" alt="Runtime" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-52525b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="https://github.com/chengzeli7/Z3-Code">Repository</a> ·
  <a href="./README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="#key-enhancements">Enhancements</a> ·
  <a href="#development--verification">Quick Start</a> ·
  <a href="#repository-layout">Layout</a> ·
  <a href="#upstream-sync">Upstream Sync</a>
</p>

</div>

---

**Z3 Code** is a personal fork of [T3 Code](https://github.com/pingdotgg/t3code) (synced to [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15)) tailored for high-throughput daily engineering across Codex, Claude Code, Antigravity, and local repositories in one low-noise desktop and web workspace, with mobile continuity over T3 Connect.

Built for all-day use on a 16 GB Mac, Z3 Code preserves upstream architecture while adding **zero-turn background workflow approvals, streamlined PR and Linear workspaces, vibrant multi-source quota tracking, memory/rendering optimizations**, and **controlled selective upstream syncing**.

## Key Enhancements

| Area                                   | What Z3 Code adds                                                                                                                                                                                                                    |
| :------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Guagua Front Desk & Activity Rail**  | Native right-hand rail connected directly to `workflows.answer` for **zero-model-turn approvals**; compact 2–3 line cards, persisted draft editing with safety validation, live execution receipts, and a **48h shadow safety mode** |
| **Streamlined PR Workspace**           | Personal/org repository allowlist (`chengzeli7` / `flowgpt`); Open / Merged / Closed switcher; **single-line CI progress pill** with running/failing step tooltip                                                                    |
| **Fast Linear My Issues**              | Dedicated Linear sidebar entry locked to `linear.app` personal slices (skips GitHub repo scans); official **Active / Backlog / collapsed Completed** groups with native workflow status icons & colors                               |
| **Vibrant Energy-Bar Usage Limits**    | Distinct per-provider and model-family palettes (Codex, standalone HTTP daily/weekly, Antigravity Gemini & Claude/GPT); single-viewport overview, reset-credit expiry details, and mobile projection                                 |
| **16 GB Memory & Fluency Tuning**      | Idle server sweep gating, automatic cleanup of idle preview tabs/terminals and orphan Kotlin compilers; reduced GPU layer bloat, streaming rerender trimming, and unified **150 ms** overlay transitions                             |
| **Bilingual Focus & Agent Guardrails** | Strict `en` / `zh` bilingual catalogs with 100% key alignment; telemetry & external history scans off by default; child-agent report retention, **4-layer nested delegation loop guardrails**, per-thread mute, and chat avatars     |

---

## Development & Verification

### Prerequisites

- **Node.js** `26.14.0` (or compatible `26.x`)
- **pnpm** `12.26.0`
- **Vite+ (`vp`)** pinned in repo `devDependencies`

### Quick Start (macOS)

```sh
git clone https://github.com/chengzeli7/Z3-Code.git
cd Z3-Code
pnpm install --frozen-lockfile

# Launch desktop dev with isolated ~/.ze-code home directory
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop \
  --home-dir "$HOME/.ze-code" \
  --port 4473 \
  --no-seed
```

### Common Commands

```sh
# Dev servers
vp run dev                     # Local web + server dev stack
vp run dev:web                 # Vite web dev server only
vp run dev:server              # Node WebSocket server only
vp run dev:desktop             # Electron desktop dev app

# Build & checks
vp run build                   # Build all apps/*
vp run build:desktop           # Build desktop + server artifacts
vp fmt --check                 # Check formatting
vp lint                        # Run linter + unused disable directive checks
vp run i18n:check              # Verify Web / Desktop / Mobile bilingual catalogs
vp run knip:check              # Check unused files and exports
vp run check:changed           # Typecheck, lint, and test changed scope only
vp test run <file>             # Run a single test file
```

> [!NOTE]
> When running `apps/web` browser tests (`*.browser.test.tsx`) from inside a Z3 Code session, unset host-injected origin variables first: `env -u VITE_HTTP_URL -u VITE_WS_URL -u VITE_DEV_SERVER_URL ./node_modules/.bin/vp test run <file>`.

### Local Background Service & T3 Connect

On the primary macOS machine, `launchd` starts the desktop app at login (`~/Library/LaunchAgents/com.chengzeli7.zecode.dev.plist`) with Vite HMR for frontend changes. Restart when server or Electron main-process code changes:

```sh
launchctl kickstart -k gui/$(id -u)/com.chengzeli7.zecode.dev
```

Link mobile access via T3 Connect (all data stays under `~/.ze-code`):

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"
```

---

## Repository Layout

| Path                                | Responsibility                                                                                                                          |
| :---------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                          | React + Vite workbench UI (Guagua rail, PR / Linear views, usage limits, bilingual UI)                                                  |
| `apps/desktop`                      | Electron shell, local environment lifecycle, OS permissions, and IPC                                                                    |
| `apps/server`                       | Node + Effect WebSocket server, event-sourced orchestration, provider adapters, upstream check                                          |
| `apps/mobile` / `apps/mobile-nitro` | React Native & Nitro UI mobile clients                                                                                                  |
| `packages/contracts`                | Effect Schema wire contracts (RPC, settings, PR, Issue, workflows)                                                                      |
| `packages/client-runtime`           | Shared connection runtime, long-thread handoff, and domain state                                                                        |
| `packages/shared`                   | Shared stateless utilities (usage window math, markdown pipeline, protocol helpers)                                                     |
| `packages/issue-tracker-linear`     | Linear GraphQL client and workflow status type mapping                                                                                  |
| `packages/source-control-github`    | GitHub PR listing and per-step CI progress parsing                                                                                      |
| `.zecode/` & `scripts/zecode/`      | Upstream baseline [`upstream.json`](./.zecode/upstream.json), sync guide [`UPSTREAM.md`](./.zecode/UPSTREAM.md), and watch/sync scripts |

---

## Upstream Sync

Z3 Code tracks upstream [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15) (`29426f3f6a`) in [`.zecode/upstream.json`](./.zecode/upstream.json). Full workflow details live in [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md):

1. **Watch**: `launchd` runs `scripts/zecode/upstream-watch.mjs` daily at 10:30 and 20:30 to detect stable releases, generate an impact/overlap report, and send Feishu + macOS alerts.
2. **Decide**: Review the report (or trigger **Settings → Check for updates**) to choose which changes to adopt or skip.
3. **Sync**: Run `scripts/zecode/upstream-sync.mjs --tag vX.Y.Z` (or batched cherry-picks) in an isolated worktree branch, verify, and merge into `main`.

```sh
node scripts/zecode/upstream-watch.mjs --dry-run   # read-only check without sending alerts
```

---

## License

Z3 Code is built on [T3 Code](https://github.com/pingdotgg/t3code) `v0.1.15` (`29426f3f6a003d84adc4535ff454b03b7d3dc406`), licensed under the [MIT License](./LICENSE) with the original copyright notice preserved. Z3 Code's branding and customizations are maintained at [chengzeli7/Z3-Code](https://github.com/chengzeli7/Z3-Code).
