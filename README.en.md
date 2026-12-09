<div align="center">

<img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Z3 Code" />

<h1>Z3 Code</h1>

<p><strong>A local-first AI coding workbench refined from open-source T3 Code — automatic bilingual UI, instant Linear &amp; PR hubs, unified quota tracking, and cloud-free mobile &amp; multi-machine control</strong></p>

<p>
  <a href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.15"><img src="https://img.shields.io/badge/Based%20on-T3%20Code%20v0.1.15-18181b?style=flat-square" alt="Based on T3 Code v0.1.15" /></a>
  <img src="https://img.shields.io/badge/Languages-English%20%2F%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-2563eb?style=flat-square" alt="English / Simplified Chinese" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-52525b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="./README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="#what-sets-z3-code-apart">What Sets It Apart</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#sign-in-mobile--multi-machine">Sign-In &amp; Mobile</a> ·
  <a href="#advanced-configuration--maintenance">Maintenance</a>
</p>

</div>

---

## What Sets Z3 Code Apart

An unofficial fork built on the open-source [T3 Code](https://github.com/pingdotgg/t3code) source code (not affiliated with, endorsed by, or maintained by T3 Tools, Inc.), **Z3 Code** keeps the fast, local-first architecture intact while refining the end-to-end daily workflow: **automatic English/Simplified Chinese detection, clearer first-run CLI & auth readiness checks, one-click Linear "My Issues", a focused PR workspace with inline CI pills, unified multi-source quota monitoring, persistent Do-Not-Disturb muting with a light footprint, and cloud-free LAN/Tailscale mobile control plus safe Git config import**.

---

## Highlights

### 1. Fast First-Run & Automatic Bilingual UI

- **Follows OS / browser language**: Automatically adapts between Simplified Chinese and English out of the box, with manual override anytime in Settings.
- **CLI install & auth readiness check**: First-run setup clearly distinguishes **Ready**, **Installed · Sign in required**, and **Not installed** for major coding agents (Claude Code, Codex, Antigravity, etc.), with one-click login command copy and direct links to Provider Settings.
- **Project prompt starter chips**: Empty project threads surface three restrained starter prompts (architecture overview, isolated branch debugging, diff & PR check review) so you can run a real turn in your first minute.

### 2. Instant Linear "My Issues"

- **Zero-wait sidebar shortcut**: Open Linear from the bottom-left shortcut to load only issues relevant to you (Assigned / Created / All mine) without scanning unrelated repositories. Unconfigured workspaces show a calm one-step link to Settings.
- **Native grouping & clarity**: Organized into Active, Backlog, and a collapsed Completed section while preserving native Linear icons, colors, and priorities.

### 3. Focused PR Workspace + Inline CI Pill

- **Automatic workspace repository discovery**: Tracks pull requests across every valid Git repository bound in your workspace out of the box. Multi-org filtering is optionally available via the environment variable table below.
- **Three crisp states**: Toggle Open, Merged, and All without filter clutter.
- **Inline CI status pill**: Inspect passing, running, and failed checks on hover without switching back to the browser.

### 4. Unified Multi-Source Quota Overview

- **All quota sources in one screen**: Codex, Antigravity (Gemini, Claude, GPT), and custom HTTP quota endpoints or routers appear together under Usage → Limits.
- **Calm, glanceable bars**: Subtle dark-mode gradients distinguish providers and model families with remaining percentages, reset countdowns, and compact progress indicators in the sidebar.

### 5. Persistent Per-Thread & Scheduled Mute, Light Footprint

- **Persistent Do-Not-Disturb**: Mute individual threads and scheduled tasks independently; mute settings persist across restarts and newly created scheduled task runs without disruptive popups.
- **Resource-conscious by design**: Idle tabs and terminals wind down automatically to stay light on memory and battery; noisy update badges stay hidden and custom chat avatars are supported.
- **Optional workflow activity rail (hidden by default)**: Completely invisible with zero background overhead on standard workspaces; surfaces only when you opt in to local coordinator workflows on a pinned thread, with explicit confirmation gates for external actions.

### 6. Safe Multi-Device Config Import from Git

- **Read-only preview before applying**: Under **Settings → General → Configuration**, paste a Git repository URL or local folder path to preview safe whitelisted display, notification/mute, and workbench preferences (plus `manifest.json` role metadata) before applying selected fields.
- **Never auto-executes scripts**: Any scripts detected in the repository are flagged with an explicit safety warning for manual review and are never executed automatically.

---

## Quick Start

```sh
# 1. Install dependencies
pnpm install --frozen-lockfile

# 2. Launch desktop dev with an isolated local data directory (separate from official T3 Code)
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop \
  --home-dir "$HOME/.ze-code" \
  --port 4473 \
  --no-seed
```

> [!NOTE]
> All threads, local preferences, and credentials stay in `~/.ze-code` on your own machine.

---

## Sign-In, Mobile & Multi-Machine

Z3 Code separates **model authentication** from **remote access**, and the open-source distribution requires **no official cloud platform account**:

### 1. Coding Locally: Sign In Only to Your Own Model Providers

- Sign in to your own coding model CLI or subscription (Claude Code, Codex, Antigravity, or custom HTTP endpoints) during first-run setup or in **Settings → Providers**.
- **No cloud account registration is required** to write code locally.

### 2. Mobile & Multi-Machine Control: Works Out of the Box Over LAN or Tailscale

This open-source repository intentionally omits upstream's private Clerk and cloud-relay `.env` credentials. Without any cloud account, you can control your host from a phone or another computer directly:

- **Direct connection over LAN or Tailscale**:
  1. Expose your host over LAN or Tailscale (check **Settings → Sharing & access** for the host URL and pairing code, or run `node apps/server/src/bin.ts pair` to mint a one-time pairing link).
  2. Connect from your phone (via the T3 Code mobile app or a mobile browser) or a second computer using your host's LAN IP or Tailscale address and pairing code.
  3. Monitor runs, send prompts, approve tool calls, or switch Linked Environments directly — **zero cloud account, zero third-party relay**.
- **Syncing preferences across devices**: On a new machine, open **Settings → General → Import config from Git repository** to preview and apply your safe UI and notification preferences.

---

## Advanced Configuration & Maintenance

<details>
<summary><strong>Optional environment variables</strong></summary>

| Variable                      | Default                     | Purpose                                                                 |
| :---------------------------- | :-------------------------- | :---------------------------------------------------------------------- |
| `VITE_Z3_PULL_REQUEST_OWNERS` | Unset (all valid repos)     | Comma-separated owner allowlist to narrow the PR list when desired      |
| `Z3_BRANCH_PREFIX`            | `sync`                      | Branch prefix used by `upstream-sync.mjs` (default `sync/upstream-...`) |
| `Z3_DESKTOP_APP_ID`           | Built-in compatible default | Override macOS bundle identifier for custom builds or launchers         |

</details>

<details>
<summary><strong>Optional: Self-Configured Cloud Relay (T3 Connect)</strong></summary>

If you want public-internet relay access outside LAN or Tailscale, provide your own Clerk and Relay credentials in `.env`, then link and publish your host:

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"
```

> [!TIP]
> Frontend edits hot-reload automatically. Restart only when server or desktop shell code changes, and make sure the previous process and ports have exited cleanly first.

</details>

<details>
<summary><strong>Tracking upstream T3 Code releases</strong></summary>

Currently synced to upstream [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15). Run the watcher script for a read-only check of new stable releases and overlapping custom files:

```sh
# Read-only release check (no external notifications)
node scripts/zecode/upstream-watch.mjs --dry-run

# Create an isolated worktree branch for a stable upstream tag
node scripts/zecode/upstream-sync.mjs --tag v0.1.16
```

See [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md) for the full sync workflow.

</details>

<details>
<summary><strong>Repository layout</strong></summary>

| Area                              | Directory                               |
| :-------------------------------- | :-------------------------------------- |
| Web UI, onboarding, PR & Linear   | `apps/web`                              |
| Desktop shell (Electron)          | `apps/desktop`                          |
| Server, providers & config import | `apps/server`                           |
| Shared contracts & utilities      | `packages/contracts`, `packages/shared` |
| Linear & GitHub integrations      | `packages/issue-tracker-linear`, etc.   |
| Upstream baseline & sync tools    | `.zecode/`, `scripts/zecode/`           |

</details>

---

<div align="center">
  <sub>Unofficial fork based on <a href="https://github.com/pingdotgg/t3code">T3 Code</a> v0.1.15 (<a href="./LICENSE">MIT License</a>) · Not affiliated with T3 Tools, Inc.</sub>
</div>
