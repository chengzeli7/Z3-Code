# 上游同步流程

Z3 Code 跟随 T3 Code 的**稳定版**（GitHub 上非 pre-release 的 `vX.Y.Z`），不跟 nightly。当前基线记录在 [`upstream.json`](./upstream.json)。

`main` 是一次性导入的独立历史，和上游没有共同提交，所以不能直接 `git merge`。同步时把「基线 → 新版本」的上游差异用三方合并应用到新分支，`main` 不会被自动覆盖。

## 1. 通知

可通过本机 `launchd` 定时任务（如 `~/Library/LaunchAgents/<your-label>.upstream-watch.plist`）每天定时运行 `scripts/zecode/upstream-watch.mjs`：

- 用 `gh` 查询 `pingdotgg/t3code` 的最新稳定版，比基线新才继续；同一版本只通知一次。
- 生成报告：上游 release notes、提交列表（GitHub compare API）、改动区域，以及和 Z3 Code 定制重叠的文件。
- 用本机 `claude -p`（不开放任何工具）生成中文建议：建议更新、可选、建议跳过、冲突风险。
- 如配置了飞书接收人，则通过机器人私信提醒，并弹出 macOS 通知。报告保存在 `~/.ze-code/upstream-watch/reports/`。

手动运行：

```sh
node scripts/zecode/upstream-watch.mjs --dry-run              # 只打印，不发送
node scripts/zecode/upstream-watch.mjs --tag v0.1.12 --force  # 重新生成并发送某个版本
tail -f ~/.ze-code/upstream-watch/watch.log
```

收件人配置在 `~/.ze-code/upstream-watch/config.json` 的 `feishuOpenId`。

## 2. 决定更新范围

读通知里的建议，确定要跳过的目录或功能。常见可跳过：`apps/mobile`（不用移动端时）、Windows/Linux 专属代码、`infra`、`apps/marketing`、上游发布 CI。

## 3. 同步到新分支（agent 执行）

```sh
node scripts/zecode/upstream-sync.mjs --tag v0.1.12 \
  --exclude apps/marketing --exclude infra
```

脚本会：

1. 拉取上游 tag，在 `../ze-code-upstream-<tag>` 新建 worktree 和分支 `sync/upstream-<tag>`（可通过环境变量 `Z3_BRANCH_PREFIX` 自定义分支前缀），起点是当前 `main`。
2. 把 `基线..tag` 的上游差异以 `git apply --3way` 应用进去，列出冲突文件。
3. 把 `.zecode/upstream.json` 更新到新版本。不提交、不合并。

之后由 agent：

- 逐个解决冲突，**保留 Z3 Code 的定制**（品牌、中文文案、设备下拉框、侧栏不显示设备名等），不要直接取上游版本。
- `pnpm install`，跑受影响包的 typecheck、lint 和定向测试。
- 提交 `chore: sync upstream T3 Code <tag>`，推送并开 PR 到 `main`，汇报采纳了什么、跳过了什么、冲突怎么处理的。
- 维护者确认后再合并。合并后同步主工作区的 `main`，重启本机 Z3 Code 服务并确认新版已加载。以主工作区为准，清理已经合入且没有独有改动、资料或活动任务的 Z3 Code 工作树。

只想要某个功能时，不跑全量脚本，改用 `git diff <基线> <tag> -- <路径>` 挑选对应文件，或按提交用 `gh api repos/pingdotgg/t3code/commits/<sha>` 查看补丁后手动移植。

## 4. Z3 Code 定制清单

同步时要保住这些改动。新增定制时顺手补到这里。

- 品牌：名称、图标、`~/.z3-code` 数据目录（兼容既有 `~/.ze-code`）、开发版 launchd 启动方式。
- 多语言：固定仅保留英文（`en`）与中文简体（`zh`），移除其他所有语言包、语言选项与对应 polyfill（`gt.config.json`、`src/i18n/translations/`、`packages/client-runtime/src/locales.ts`、`apps/desktop/src/i18n/messages.ts`、`apps/mobile/src/i18n/`、`apps/mobile-nitro/src/i18n/`）。
- 侧栏：多设备时线程行不显示设备名；顶部设备下拉框 切换任务列表（`apps/web/src/components/sidebar/SidebarEnvironmentTabs.tsx`）。
- 上游同步：`.zecode/`、`scripts/zecode/`。

## 5. 品牌与协议冻结清单（严禁盲目替换）

为保证与官方 iPhone App 直连兼容，并将上游三方合并冲突降到最低，以下命名有意保留上游原值，不要做全局改名：

- **协议与官方 App 兼容红线**：`/.well-known/t3/environment`、`/.well-known/t3/desktop-readiness`、`/api/t3-connect/*`、`t3code://` 与 `t3-thread://v1|v2/` Scheme、`relay.t3.codes` / `app.t3.codes` / `clerk.t3.codes`、`t3_session` Cookie、`x-t3-*` 协议头、`t3.json` 项目配置、`t3_*` MCP 工具名及 `"t3-code"` MCP 服务名。
- **高冲突 / 迁移成本底层标识**：`@t3tools/*` 内部包名、`T3CODE_*` 环境变量、`oxlint-plugin-t3code` 规则名、`--t3-*` CSS 变量、`t3code:*` 浏览器存储键、`t3` CLI 命令名、以及 Electron `app.setName` / 既有用例目录（改动会孤立 macOS 钥匙串 Safe Storage 密钥或丢失本地 Profile）。
- **外部服务原名**：`T3 Connect`、`T3 Chat` 与指引用户安装的官方 `T3 Code` 移动端 App 名称。
