<div align="center">

<img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Z3 Code" />

<h1>Z3 Code</h1>

<p><strong>A calm, fast AI coding workspace bringing multi-model coding, PR tracking, Linear tasks, quota monitoring, and multi-machine workflows into one window</strong></p>

<p>
  <a href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.15"><img src="https://img.shields.io/badge/Based%20on-T3%20Code%20v0.1.15-18181b?style=flat-square" alt="Based on T3 Code v0.1.15" /></a>
  <img src="https://img.shields.io/badge/Languages-English%20%2F%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-2563eb?style=flat-square" alt="English / Simplified Chinese" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-52525b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="./README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="#what-is-this">Overview</a> ·
  <a href="#highlights">Highlights</a> ·
  <a href="#quick-start--multi-machine-setup">Quick Start & Multi-Machine</a> ·
  <a href="#maintenance-commands">Commands</a>
</p>

</div>

---

## What Is This?

Daily development usually means bouncing across half a dozen tabs: switching between coding models, refreshing GitHub to check CI status, digging through Linear for your own tickets, and checking remaining usage quotas across providers.

**Z3 Code** is a customized distribution of open-source [T3 Code](https://github.com/pingdotgg/t3code). It puts **multi-model coding, focused PR tracking, instant Linear views, unified quota monitoring, and multi-machine control into one local-first desktop app** that works cleanly out of the box.

---

## Highlights

### 1. Instant Linear "My Issues"

- **One-click sidebar entry**: Jump straight to Linear from the bottom-left shortcut and load only issues relevant to you (Assigned / Created / All mine), without waiting on unrelated repository scans.
- **Native Linear organization**: Grouped into Active, Backlog, and a collapsed Completed section with familiar Linear status icons, colors, and priorities.

### 2. Focused PR Workspace + Inline CI Pill

- **Works with any workspace repository**: Automatically includes every valid Git repository bound in your workspace. If you want to narrow large multi-org setups, optionally set `VITE_Z3_PULL_REQUEST_OWNERS`.
- **Three crisp states**: Switch between Open, Merged, and All in one click with zero filter clutter.
- **Inline CI progress pill**: Each PR row displays a compact single-line check summary; hover to inspect individual passing, running, or failed checks without leaving the app.

### 3. Unified Quota Overview

- **All quota sources in one place**: Codex, Antigravity (Gemini plus Claude/GPT), and any custom HTTP quota source or API router appear together on a single Usage → Limits screen.
- **Calm, glanceable bars**: Distinct dark-mode gradients separate providers and model families without visual glare, paired with compact progress bars right in the chat sidebar.

### 4. Quiet Per-Thread & Scheduled Runs, Tuned for 16 GB Macs

- **Zero interruptions**: Mute individual threads on demand while scheduled jobs and background runs write their results quietly without disruptive popups.
- **Light on memory and battery**: Idle tabs and terminals wind down automatically for all-day use; distracting update badges stay hidden, English/Chinese UI stays in parity, and custom chat avatars are supported.

### 5. Optional Workflow Activity Rail (Hidden by Default)

- **Silent out of the box**: On standard workspaces without local coordinator workflows, the right-hand activity rail stays completely hidden—no layout space taken and no background subscriptions started.
- **Opt-in command center**: When you run local workflows (such as PR watchers, reply drafts, or sub-task receipts) with a pinned coordinator thread, the rail surfaces concise 2–3 line cards with explicit confirmation gates and execution feedback for external actions.

---

## Quick Start & Multi-Machine Setup

### Local Quick Start

```sh
# 1. Install dependencies
pnpm install --frozen-lockfile

# 2. Launch desktop dev with an isolated home directory (does not touch official T3 Code data)
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop \
  --home-dir "$HOME/.ze-code" \
  --port 4473 \
  --no-seed
```

Sign in to your model providers (Codex, Claude, Antigravity, or custom HTTP quota sources) in Settings, add your local project folders, and you are ready to go.

### Multi-Machine Setup (Primary + Secondary Mac + Mobile)

- **Independent installs on every machine**: Clone and run the same command on both your primary workstation (e.g., MacBook Pro) and secondary machine (e.g., MacBook Air). Each machine keeps its own threads, credentials, and config cleanly isolated under `~/.ze-code`.
- **Link machines together**: Connect machines via Linked Environments over LAN, Tailscale, or T3 Connect to switch environments from the sidebar header and delegate heavy builds to your primary machine from a lightweight laptop.
- **Mobile relay on the go**: Pair the official mobile app with your desktop host to check progress, send voice instructions, or approve pending items away from your desk.

---

## Maintenance Commands

<details>
<summary><strong>Optional environment variables</strong></summary>

| Variable                      | Default                     | Purpose                                                                 |
| :---------------------------- | :-------------------------- | :---------------------------------------------------------------------- |
| `VITE_Z3_PULL_REQUEST_OWNERS` | Unset (all valid repos)     | Comma-separated owner allowlist to narrow the PR list when desired      |
| `Z3_BRANCH_PREFIX`            | `sync`                      | Branch prefix used by `upstream-sync.mjs` (default `sync/upstream-...`) |
| `Z3_DESKTOP_APP_ID`           | Built-in compatible default | Override macOS bundle identifier for custom builds or launchers         |

</details>

<details>
<summary><strong>Mobile relay (T3 Connect)</strong></summary>

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"
```

> [!TIP]
> Frontend edits hot-reload automatically. Restart only when server or desktop shell code changes, and make sure the previous process and ports have cleanly exited first.

</details>

<details>
<summary><strong>Tracking upstream T3 Code releases</strong></summary>

Currently synced to upstream [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15). Run the watcher script for a read-only check of new stable releases and overlapping custom files:

```sh
# Read-only release check (no external notifications)
node scripts/zecode/upstream-watch.mjs --dry-run

# Create an isolated worktree branch for a stable upstream tag (default sync/upstream-vX-Y-Z)
node scripts/zecode/upstream-sync.mjs --tag v0.1.16
```

See [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md) for the full sync workflow.

</details>

<details>
<summary><strong>Repository layout</strong></summary>

| Area                             | Directory                               |
| :------------------------------- | :-------------------------------------- |
| Web UI, activity rail, PR/Linear | `apps/web`                              |
| macOS desktop shell              | `apps/desktop`                          |
| Server, providers & workflows    | `apps/server`                           |
| Shared contracts & utilities     | `packages/contracts`, `packages/shared` |
| Linear & GitHub integrations     | `packages/issue-tracker-linear`, etc.   |
| Upstream baseline & sync tools   | `.zecode/`, `scripts/zecode/`           |

</details>

---

<div align="center">
  <sub>Customized from <a href="https://github.com/pingdotgg/t3code">T3 Code</a> v0.1.15 (<a href="./LICENSE">MIT License</a>)</sub>
</div>
