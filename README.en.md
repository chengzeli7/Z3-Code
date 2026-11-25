<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="96" height="96" alt="Ze Code logo" />
</p>

<h1 align="center">Ze Code</h1>

<p align="center">Chengze's personal AI coding workbench, built on T3 Code.</p>

<p align="center"><a href="./README.md">简体中文</a> · <strong>English</strong></p>

---

Ze Code brings local projects, Codex sessions and Claude Code sessions into one desktop app. Away from the computer, you can follow progress, reply and approve from your phone through T3 Connect.

It is a personal fork of [T3 Code](https://github.com/pingdotgg/t3code). All day-to-day development happens in Ze Code, and anything that gets in the way is changed directly in this repo. When upstream ships a stable release, Ze Code sends a summary first, and you choose what to bring in. Nothing is overwritten automatically.

## How it differs from upstream

| Area                 | Ze Code                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| Interface            | Simplified Chinese, dark mode and the Aurora Sky theme (carried over from T3 Code)                  |
| Multi-device sidebar | A device picker defaults to the local machine and can switch to another machine or show all threads |
| Data directory       | Separate `~/.ze-code`, independent of the official T3 Code                                          |
| Updates              | In-app auto-update is off; upstream stable releases are announced, summarized and synced by hand    |

## Running on macOS

Requirements: Node.js `26.13.1`, pnpm `12.14.0` and the Vite+ version locked in the repo. Codex uses the local CLI, currently pinned to `0.172.0`.

```sh
pnpm install --frozen-lockfile
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop --home-dir "$HOME/.ze-code" --port 4473 --no-seed
```

launchd starts it at login (`~/Library/LaunchAgents/com.chengzeli7.zecode.dev.plist`), and code changes hot-reload into the running app. To restart:

```sh
launchctl kickstart -k gui/$(id -u)/com.chengzeli7.zecode.dev
```

The first launch can import past sessions from local coding agents; later launches reuse existing sessions and preferences.

## Connecting from a phone

Ze Code uses the official T3 Connect relay. On the phone, use the official T3 Code app, sign in with the same account and pick this computer.

- Remote access: on; the tunnel is reachable through `relay.t3.codes`.
- Push notifications: "publish agent activity" is on, so finished turns and pending approvals reach the phone.

For a fresh checkout, create `.env` from `.env.example`, then authorize with the server CLI (the dev build's desktop sign-in may be rejected by the official callback check):

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"   # phone notifications
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"    # sign-in, tunnel and reachability
```

The session database, local configuration and credentials stay on this computer.

## Following upstream

The current baseline is recorded in [`.zecode/upstream.json`](./.zecode/upstream.json). The full procedure is in [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md) (Chinese). In short:

1. **Notify**: launchd runs `scripts/zecode/upstream-watch.mjs` daily at 10:30 and 20:30. When a new stable release appears (nightlies are ignored), it writes a Chinese summary — recommended, optional, skip, conflict risk — and sends it over Feishu and as a macOS notification.
2. **Decide**: read the summary and tell the agent in Ze Code what to take and what to skip.
3. **Sync**: the agent runs `scripts/zecode/upstream-sync.mjs --tag vX.Y.Z`, which 3-way applies the upstream changes in a separate worktree and branch. It keeps Ze Code's customizations, verifies, and opens a PR. Nothing reaches `main` until you approve.

```sh
node scripts/zecode/upstream-watch.mjs --dry-run   # check now; print only, send nothing
```

## License

Ze Code is based on T3 Code `v0.1.12` (`ca81b7b97a1c4b91e5ac25768d0f6629f37732fd`). T3 Code is released under the [MIT License](./LICENSE); the original copyright notice is kept in the repo. Ze Code's branding and customizations are maintained by Chengze in this private repository.
