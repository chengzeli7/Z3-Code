# T3 Code

Node WebSocket server (`apps/server`) wrapping coding-agent providers and serving web (`apps/web`), desktop (`apps/desktop`), and mobile (`apps/mobile`, `apps/mobile-nitro`) clients. Wire contracts live in `packages/contracts`, shared subpath utilities in `packages/shared`, and shared client state in `packages/client-runtime`.

## Safety traps

- **Never kill by pattern.** Never run `pkill -f` or match worktree/name strings; kill only PIDs you spawned or verified port owners.
- **Never touch live install or main checkout.** Never write to `~/.t3/userdata` or edit the running everyday `main` checkout; use an isolated worktree and separate port offset for dev servers.
- **Never bake dev origins.** Dev is single-origin through Vite proxy (enforced by `t3code/no-baked-dev-origin`).

## Engineering defaults

- Complexity belongs at the adapter boundary; keep orchestration pure and UI dumb.
- Server features use Effect services (`ServiceMap.Service`, `Effect.fn`, `Schema.TaggedError`) with thin transport handlers.
- Client mutations go through `createEnvironmentRpcCommand`, `CLIENT_GUARDED_RPC_SCOPES`, and `permissionAtom`.
- Before finishing user-visible changes, walk applicable surfaces: entry points, clients (`web`/`desktop`/`mobile`/`mobile-nitro`), wire contracts, reverse states, connection modes, and i18n (`vp run i18n:check`).
- Run targeted tests (`./node_modules/.bin/vp test run <files>`), `vp run check <paths>`, and `vp run check:changed` before pushing; do not run repo-wide suites unless asked. Verify user-visible frontend work with `test-t3-app` / `test-t3-mobile`.
- Conventional commits, zero AI attribution or AI `Co-authored-by` trailers (enforced by `.vite-hooks/commit-msg`), and never open a PR unless asked.
- On-demand core internals: `docs/internals/{00_glossary,01_architecture,02_effect-services,06_t3-connect,09_connection-runtime,10_web-ui,13_mobile-development,14_i18n,15_testing,16_performance-regressions}.md`.
