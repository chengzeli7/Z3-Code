<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="96" height="96" alt="Z3 Code logo" />
</p>

<h1 align="center">Z3 Code</h1>

<p align="center">A personal multi-model AI coding workbench customized from T3 Code</p>

<p align="center">
  <a href="https://github.com/chengzeli7/Z3-Code">GitHub</a> ·
  <a href="./README.md">简体中文</a> ·
  <strong>English</strong>
</p>

---

**Z3 Code** is a personal fork of [T3 Code](https://github.com/pingdotgg/t3code) (currently synced to `v0.1.14`) tailored for day-to-day multi-model engineering. It brings local repositories and coding-agent sessions (Codex, Claude Code, Antigravity, and more) into one desktop and web workspace, with mobile continuity over T3 Connect.

Upstream stable releases are reviewed first for impact and conflict risk before being selectively merged, so local customizations are never overwritten automatically.

## Key Customizations

| Area                          | What Z3 Code adds                                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bilingual UI & Branding**   | Focused Simplified Chinese and English catalogs with full Chinese coverage; dark mode and Aurora Sky defaults; custom `Z3 Code` topbar wordmark                                                                        |
| **Privacy-First Defaults**    | Telemetry, external history scans, and automatic external quota probes are off by default, while preserving usage stats for Z3 Code-owned Codex and Claude sessions                                                    |
| **Live Quota & HTTP Sources** | Compact single-viewport **Usage → Limits** view with per-credit expiry details; pinned Antigravity & Codex limits in thread details; standalone HTTP quota sources (ordered second on desktop and projected to mobile) |
| **Multi-Model Workflows**     | Composer orchestration mode switcher and long-thread handoff prompts; thread-centric command palette; collapsible running partner list, activity-aware thread sorting, and inline PR status badges                     |
| **Resource Hygiene**          | Automatically closes preview browser tabs and idle terminals for threads untouched for 30 minutes; reaps orphaned Kotlin CLI compilers in known workspaces                                                             |
| **Controlled Upstream Sync**  | Isolated `~/.ze-code` data directory; in-app auto-update disabled in favor of scheduled release-watch reports and explicit selective syncing                                                                           |

## Quick Start & Development (macOS)

Requirements: Node.js `26.13.1`, pnpm `12.14.0`, and the repo-pinned Vite+ (`vp`).

```sh
git clone https://github.com/chengzeli7/Z3-Code.git
cd Z3-Code
pnpm install --frozen-lockfile
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop --home-dir "$HOME/.ze-code" --port 4473 --no-seed
```

### Common Commands

```sh
vp run dev              # Run local web + server dev stack
vp run dev:web          # Run Vite web dev server only
vp run dev:server       # Run Node WebSocket server only
vp run check:changed    # Typecheck, lint, and test only changed scope
vp run i18n:check       # Verify web, mobile, and desktop translation catalogs
```

### Local Background Launch (launchd)

On the primary macOS machine, launchd starts the dev desktop app at login (`~/Library/LaunchAgents/com.chengzeli7.zecode.dev.plist`) and Vite hot-reloads frontend changes live. To restart when needed:

```sh
launchctl kickstart -k gui/$(id -u)/com.chengzeli7.zecode.dev
```

## Desktop & Mobile Continuity (T3 Connect)

Z3 Code uses the official T3 Connect relay so you can monitor turns, reply, and approve actions from your phone:

- **Remote access**: tunnel reachable via `relay.t3.codes`.
- **Push notifications**: enable "publish agent activity" to receive completion and approval alerts on mobile.
- **Local ownership**: databases, settings, and credentials stay on your machine under `~/.ze-code`.

For a fresh checkout, create `.env` from `.env.example`, then link via the server CLI:

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"   # mobile push notifications
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"    # sign-in, tunnel and reachability
```

## Following Upstream Releases

The current baseline is tracked in [`.zecode/upstream.json`](./.zecode/upstream.json) (`v0.1.14`), and the full sync workflow is documented in [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md):

1. **Watch**: launchd runs `scripts/zecode/upstream-watch.mjs` at 10:30 and 20:30 daily. When a new stable release lands (ignoring nightlies), it prepares a Chinese impact and conflict report and sends Feishu + macOS notifications.
2. **Decide**: review the report (or trigger the in-app upstream update check) and choose which upstream changes to adopt or skip.
3. **Sync**: apply selected changes in an isolated worktree branch via `scripts/zecode/upstream-sync.mjs --tag vX.Y.Z` or batched cherry-picks, verify, and merge into `main`.

```sh
node scripts/zecode/upstream-watch.mjs --dry-run   # check now without sending notifications
```

## License

Z3 Code is based on [T3 Code](https://github.com/pingdotgg/t3code) `v0.1.14` (`c0eed7328db2609e5a535be704e90638aef1c111`). T3 Code is released under the [MIT License](./LICENSE), with the original copyright notice preserved in this repository. Z3 Code's branding and customizations are maintained at [chengzeli7/Z3-Code](https://github.com/chengzeli7/Z3-Code).
