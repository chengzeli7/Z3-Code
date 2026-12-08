<div align="center">

<img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Z3 Code" />

<h1>Z3 Code</h1>

<p><strong>A personal AI workspace that brings multi-model coding, PR tracking, Linear tasks, quota monitoring, and daily triage into one calm window</strong></p>

<p>
  <a href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.15"><img src="https://img.shields.io/badge/Based%20on-T3%20Code%20v0.1.15-18181b?style=flat-square" alt="Based on T3 Code v0.1.15" /></a>
  <img src="https://img.shields.io/badge/Languages-English%20%2F%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-2563eb?style=flat-square" alt="English / Simplified Chinese" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-52525b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="./README.md">简体中文</a> ·
  <strong>English</strong> ·
  <a href="#what-is-this">What It Does</a> ·
  <a href="#5-things-i-use-every-day">Daily Highlights</a> ·
  <a href="#desktop--mobile-together">Mobile Relay</a> ·
  <a href="#quick-reference">Quick Reference</a>
</p>

</div>

---

## What Is This?

Daily development usually means juggling way too many tabs: switching between coding models, checking GitHub to see if PR checks passed, opening Linear to look up your own tasks, replying to team pings, and keeping an eye on remaining model quotas.

**Z3 Code** is my personal workspace customized on top of open-source [T3 Code](https://github.com/pingdotgg/t3code). The goal is simple: **put coding, delegating tasks, tracking PRs and Linear issues, reviewing messages, and watching quotas into one quiet, fast desktop app**—built around how I actually work every day.

---

## 5 Things I Use Every Day

### 1. Pinned Assistant ("Guagua") + Live Right-Hand Activity Rail

- **One front desk for everything**: The pinned thread at the top acts as a personal chief of staff—drop a quick message or voice note to spin up work across projects, check progress, or remember preferences.
- **Quiet background radar**: Team pings, PR updates, and finished background threads show up on the right rail as short, plain-language cards.
- **One-click decisions without breaking flow**: Incoming chat pings come with two ready-to-send reply drafts you can approve, tweak, or dismiss right from the rail—without interrupting your main conversation.
- **Built-in safety rails**: External actions like sending messages or merging PRs never fire without explicit confirmation, and every action shows clear execution feedback.

### 2. Focused PR Workspace

- **Only the repos that matter**: Automatically filters down to personal and team repositories instead of showing every repo on disk.
- **Three clean views**: Switch between Open, Merged, and All in one click.
- **At-a-glance CI pill**: Every PR row shows a single-line check progress pill; hover over it to see exactly which check is running or failed without leaving the app.

### 3. Instant Linear "My Issues"

- **Fast sidebar shortcut**: The bottom-left shortcut opens Linear directly and queries only your own tasks (Assigned / Created / All mine), skipping slow GitHub repository scans.
- **Familiar Linear layout**: Organized into Active, Backlog, and a collapsed Completed group with native status icons and colors.

### 4. One-Screen Quota Overview

- **All providers together**: Codex, Kaon Router (daily & weekly), and Antigravity (Gemini plus Claude/GPT) live on a single Usage → Limits page.
- **Easy on the eyes**: Distinct, calm dark-mode gradients make it effortless to tell each family apart and see reset timers at a glance—plus compact subtle bars right in the chat sidebar.

### 5. Tuned to Stay Smooth on a 16 GB Mac

- **Light on resources**: Idle tabs and terminals wind down automatically so the app stays cool and responsive all day.
- **Zero clutter**: Permanently hides distracting update badges and unused entries, keeps clean English/Chinese UI parity, and adds per-thread mute controls and custom avatars.

---

## Desktop & Mobile Together

- **Always ready on desktop**: Runs locally on Mac for full-speed daily work.
- **Pick up anywhere on mobile**: Connects through the official mobile app so you can check status, send voice instructions, or approve drafts on the go.
- **Local-first data**: All chats, configs, and credentials stay in an isolated local home directory on your own machine.

---

## Quick Reference

Collapsed by default so the homepage stays clean—expand whenever you need a command:

<details>
<summary><strong>Local startup & mobile relay commands</strong></summary>

```sh
# Install dependencies
pnpm install --frozen-lockfile

# Launch desktop dev with an isolated home directory
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop \
  --home-dir "$HOME/.ze-code" \
  --port 4473 \
  --no-seed
```

Mobile relay (T3 Connect):

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"
```

> [!TIP]
> Frontend changes hot-reload automatically. Only restart when server or desktop shell code changes, and make sure the previous process and ports have cleanly exited first.

</details>

<details>
<summary><strong>Tracking upstream T3 Code releases</strong></summary>

Currently synced to upstream [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15). A twice-daily watcher checks for new stable releases and flags any overlap with custom files:

```sh
# Run a read-only check right now (no notifications)
node scripts/zecode/upstream-watch.mjs --dry-run
```

See [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md) for the full merge workflow.

</details>

<details>
<summary><strong>Where things live in this repo</strong></summary>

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
  <sub>Customized from <a href="https://github.com/pingdotgg/t3code">T3 Code</a> v0.1.15 (<a href="./LICENSE">MIT License</a>) · Maintained at <a href="https://github.com/chengzeli7/Z3-Code">chengzeli7/Z3-Code</a></sub>
</div>
