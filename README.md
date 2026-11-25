<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="96" height="96" alt="Ze Code logo" />
</p>

<h1 align="center">Ze Code</h1>

<p align="center">承泽的私人 AI 编程工作台，基于 T3 Code。</p>

<p align="center"><strong>简体中文</strong> · <a href="./README.en.md">English</a></p>

---

Ze Code 把本机的代码项目、Codex 和 Claude Code 会话放进同一个桌面应用。离开电脑时，可以用手机通过 T3 Connect 接着看进度、回复和审批。

它是 [T3 Code](https://github.com/pingdotgg/t3code) 的私人分支：日常开发全部在 Ze Code 里完成，用着不顺手的地方直接改代码；上游发布稳定版时，先收到中文总结，再决定同步哪些改动，不会被自动覆盖。

## 和上游 T3 Code 的区别

| 方面       | Ze Code 的做法                                               |
| ---------- | ------------------------------------------------------------ |
| 界面       | 简体中文、深色模式和 Aurora Sky 皮肤（沿用 T3 Code 的偏好）  |
| 多设备侧栏 | 顶部设备下拉框默认选择本机，可切换其他设备或查看全部任务     |
| 数据目录   | 独立的 `~/.ze-code`，和官方 T3 Code 互不影响                 |
| 更新方式   | 关闭应用内自动更新；上游稳定版由脚本通知、总结，手动挑选同步 |

## 在 Mac 上运行

环境：Node.js `26.13.1`、pnpm `12.14.0`、仓库锁定的 Vite+。Codex 使用本机 CLI，目前固定在 `0.172.0`。

```sh
pnpm install --frozen-lockfile
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop --home-dir "$HOME/.ze-code" --port 4473 --no-seed
```

日常由 launchd 在登录时自动启动（`~/Library/LaunchAgents/com.chengzeli7.zecode.dev.plist`），代码改动会热更新到正在运行的应用。需要重启时：

```sh
launchctl kickstart -k gui/$(id -u)/com.chengzeli7.zecode.dev
```

首次启动可以导入本机编程代理的历史会话，之后沿用已有的会话和偏好。

## 用手机连接

Ze Code 使用官方 T3 Connect 中继，手机端用官方 T3 Code App，登录同一个账号后选择这台电脑即可。

- 远程访问：已开启，隧道经 `relay.t3.codes` 对外可达。
- 推送通知：已开启「发布 agent 活动」，任务完成、需要审批时手机会收到通知。

新检出时，从 `.env.example` 创建 `.env`，然后用服务端 CLI 完成官方设备授权（开发版桌面登录可能被官方回调校验拒绝）：

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"   # 开启手机推送
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"    # 检查登录、隧道和可达性
```

会话数据库、本机配置和登录凭据只保存在这台电脑上。

## 跟随上游更新

当前基线记录在 [`.zecode/upstream.json`](./.zecode/upstream.json)。完整流程见 [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md)，简要来说：

1. **通知**：launchd 每天 10:30 和 20:30 运行 `scripts/zecode/upstream-watch.mjs`。发现新的稳定版（不含 nightly）时，生成「建议更新 / 可选 / 建议跳过 / 冲突风险」的中文总结，通过飞书私信和 macOS 通知发出。
2. **决定**：读完总结，告诉 Ze Code 里的 agent 要同步什么、跳过什么。
3. **同步**：agent 运行 `scripts/zecode/upstream-sync.mjs --tag vX.Y.Z`，在独立 worktree 和分支里三方合并上游改动，保留 Ze Code 的定制，验证后开 PR。确认后才合并到 `main`。

```sh
node scripts/zecode/upstream-watch.mjs --dry-run   # 立即检查一次，只打印不发送
```

## 许可证

Ze Code 基于 T3 Code `v0.1.11`（`59651c1761f6c63e9b6056839067066968e6a406`）。T3 Code 以 [MIT 许可证](./LICENSE)发布，原始版权声明随仓库保留。Ze Code 的品牌和定制由承泽在这个私有仓库中维护。
