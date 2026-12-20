# 上游同步流程

Z3 Code 跟随 T3 Code 的**稳定版**（GitHub 上非 pre-release 的 `vX.Y.Z`），不跟 nightly。当前基线记录在 [`upstream.json`](./upstream.json)。

`main` 是一次性导入的独立历史，和上游没有共同提交，所以不能直接 `git merge`。同步时把「基线 → 新版本」的上游差异用三方合并应用到新分支，`main` 不会被自动覆盖。

## 1. 通知

可通过本机 `launchd` 定时任务（如 `~/Library/LaunchAgents/<your-label>.upstream-watch.plist`）每天定时运行 `scripts/zecode/upstream-watch.mjs`：

- 用 `gh` 查询 `pingdotgg/t3code` 的最新稳定版，比基线新才继续；同一版本只通知一次。
- 生成报告：上游 release notes、提交列表（GitHub compare API）、改动区域，以及和 Z3 Code 定制重叠的文件。
- 用本机 Antigravity CLI 的 Gemini Neon High 生成中文建议。模型不可用时，通知附报告与上游发布页。
- 如配置了飞书接收人，则通过机器人私信提醒，并弹出 macOS 通知。报告保存在 `~/.ze-code/upstream-watch/reports/`。

手动运行：

```sh
node scripts/zecode/upstream-watch.mjs --dry-run # 生成报告并打印消息
node scripts/zecode/upstream-watch.mjs --tag v0.1.17 --resend --dry-run # 重新生成并预演
node scripts/zecode/upstream-watch.mjs --tag v0.1.17 --resend --reuse-summary # 用预演保存的正文重发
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

- 品牌：名称、图标、`~/.z3-code` 默认数据目录（若本机仅存在历史 `~/.ze-code` 则自动沿用）、开发版 launchd 启动方式。
- 多语言：固定仅保留英文（`en`）与中文简体（`zh`），移除其他所有语言包、语言选项与对应 polyfill（`gt.config.json`、`src/i18n/translations/`、`packages/client-runtime/src/locales.ts`、`apps/desktop/src/i18n/messages.ts`、`apps/mobile/src/i18n/`、`apps/mobile-nitro/src/i18n/`）。
- 侧栏：多设备时线程行不显示设备名；顶部设备下拉框 切换任务列表（`apps/web/src/components/sidebar/SidebarEnvironmentTabs.tsx`）。
- 上游同步：`.zecode/`、`scripts/zecode/`。

## 5. 品牌与协议冻结边界（永久冻结不改）

Z3 Code 只在面向用户可见的第一层文案、图标、外链与默认目录口径上做品牌收口。以下两类命名与契约**永久冻结不改**，既避免破坏官方 iPhone / Android App 与外部生态兼容，也避免与上游 `pingdotgg/t3code` 同步时制造无收益的大面积冲突：

### 第二层：底层内部命名与持久化键（冻结）

- 内部工作区包名：`@t3tools/*`
- 环境变量名：`T3CODE_*`
- Lint 插件与规则注释：`oxlint-plugin-t3code`、`t3code/*`
- 预览标注 CSS 变量：`--t3-*`
- 前端持久化存储键：`t3code:*`（`localStorage` / `sessionStorage`）
- CLI 主命令名：`t3`
- 桌面端钥匙串与 Electron Profile 标识：`app.setName` 格式、`DesktopUserData.ts` 中的 `ze-code-dev` / `ze-code-v2` 与默认 `appId`（变更会导致 macOS 钥匙串 Safe Storage 无法解密已保存凭据或孤立旧 Profile）

### 第三层：官方手机 App 与外部互通协议红线（严禁触碰）

- 发现与健康端点：`/.well-known/t3/environment`、`/.well-known/t3/desktop-readiness`、`/.well-known/t3/*`、`/api/t3-connect/*`
- 自定义 URL Scheme 与线程链接协议：`t3code://`、`t3-thread://v2/`（及 `v1`）、`t3nitro://`
- 官方中继与托管域名：`relay.t3.codes`、`app.t3.codes`、`clerk.t3.codes`
- 会话与隧道 HTTP 协议头/Cookie：`x-t3-*`、`t3_session`
- 仓库级项目配置文件名：`t3.json`
- MCP 工具名与服务标识：`t3_*` 工具名与 `t3-code` 标识
- 官方外部服务与官方移动端引流名：`T3 Connect`、`T3 Chat`、官方手机端 `T3 Code` App 及 `https://t3.codes/mobile`
