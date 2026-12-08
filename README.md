<div align="center">

<img src="./assets/prod/t3-black-web-icon-192x192.png" width="84" height="84" alt="Z3 Code" />

<h1>Z3 Code</h1>

<p><strong>基于 T3 Code 深度定制的个人多模型 AI 研发工作台</strong></p>

<p>
  <a href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.15"><img src="https://img.shields.io/badge/Upstream-T3%20Code%20v0.1.15-18181b?style=flat-square" alt="Upstream T3 Code v0.1.15" /></a>
  <img src="https://img.shields.io/badge/Locales-%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87%20%2F%20English-2563eb?style=flat-square" alt="Locales: Simplified Chinese / English" />
  <img src="https://img.shields.io/badge/Runtime-Node%2026.14%20%C2%B7%20pnpm%2012.26-0f766e?style=flat-square" alt="Runtime" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-52525b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="https://github.com/chengzeli7/Z3-Code">仓库主页</a> ·
  <strong>简体中文</strong> ·
  <a href="./README.en.md">English</a> ·
  <a href="#核心自研增强">核心增强</a> ·
  <a href="#本地开发与验证">快速启动</a> ·
  <a href="#目录概览">目录概览</a> ·
  <a href="#上游同步流程">上游同步</a>
</p>

</div>

---

**Z3 Code** 基于上游 [T3 Code](https://github.com/pingdotgg/t3code)（当前基线 [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15)）深度定制，将本机代码仓库、Codex、Claude Code、Antigravity 等多提供方会话整合到同一套低噪、高密度的桌面与 Web 工作台中，并通过官方 T3 Connect 中继支持移动端随时查看进度、回复与审批。

面向 16 GB 内存 Mac 的全天候高频研发场景，Z3 Code 在保留上游核心架构的同时，重点强化了**后台异步协同、PR 与 Linear 极速处理、多源额度可视监控、渲染与内存性能收敛**以及**可控的上游挑选同步机制**。

## 核心自研增强

| 模块                       | Z3 Code 定制能力                                                                                                                                |
| :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| **呱呱前厅 + 后台动态栏**  | 右侧原生动态栏直连 `workflows.answer` 实现**零模型回合审批**；2–3 行口语精简卡片、草稿持久化与发送前安全校验、实时执行回执与 **48h 影子安全期** |
| **极简 PR 工作台**         | 自有与组织仓库白名单过滤（`chengzeli7` / `flowgpt`）；开放 / 已合并 / 已关闭三态直切；**单行 CI 进度胶囊**与失败/运行中步骤悬停速览             |
| **极速 Linear My Issues**  | 侧栏独立 Linear 入口，请求锁定 `linear.app` 个人归属并跳过 GitHub 扫描；官方**活跃 / Backlog / 折叠已完成**分组与原生状态图标配色               |
| **活力能量槽用量限制页**   | 按提供方与模型家族鲜明分色（Codex、独立 HTTP 日/周额度、Antigravity Gemini 与 Claude/GPT）；单屏紧凑全览、重置积分到期明细与移动端同步投影      |
| **16 GB 内存与流畅度优化** | 服务端空闲巡检门控、空闲终端/预览标签与孤儿 Kotlin 编译进程自动回收；Web 端 GPU 合成层瘦身、流式重渲染收敛与弹窗/浮层 **150 ms 统一过渡**       |
| **双语精简与编排加固**     | 永久锁定 `en` / `zh` 完整双语；默认关闭遥测与外部历史扫描；子代理防丢报告、**4 层嵌套委派防环护栏**、线程级免打扰静音与自定义对话头像           |

### 1. 呱呱前厅 + 右侧原生后台动态栏

面向日常异步调度与消息审批，Z3 Code 在 `.ze-code-dot` 专属总管线程中提供右侧原生后台动态栏（`BackgroundRelayRail`）：

- **零模型回合直连审批**：待拍板卡片（飞书回复、PR 合并、子线程完工交接、异常预警）直接调用服务端工作流应答接口，不唤醒主对话模型、不打断当前上下文。
- **精简口语卡片与安全发送**：卡片正文收敛为 2–3 行高信息密度摘要；飞书编辑草稿跨语气切换自动持久化，提交前本地镜像后端规则校验 800 字上限、敏感信息与 URL 白名单。
- **实时回执与 48h 影子安全期**：提交后追踪运行状态直至 `workflowsLive` 确认收敛并展示清晰回执；影子安全期内所有外发/合并动作仅留痕不真实执行，并配合二次确认防误触。
- **低噪聚焦**：自动隐藏已被交接卡片覆盖的历史子线程与时间轴小地图，仅保留仍需人工拍板或卡住的异常项。

### 2. 极简 PR 工作台

- **仓库白名单收敛**：列表视图仅展示个人与所属组织仓库（`chengzeli7/*`、`flowgpt/*`），屏蔽其余本地或关联仓库的 PR 噪音。
- **三态极速切换**：收起冗余过滤器，保留「开放 / 已合并 / 已关闭」三态切换与实时搜索，兼顾列表与侧栏线程尾部 PR 状态徽标。
- **单行 CI 进度胶囊**：每条 PR 行内以紧凑单行胶囊展示已完成与总检查数，悬停 Tooltip 直接列出正在运行或失败的具体检查步骤。

### 3. 极速 Linear My Issues

- **侧栏直达与单源锁定**：底部快捷栏提供独立 Linear 入口，查询严格锁定 `linear.app` 与个人参与视角（指派给我 / 我创建的 / 全部相关），服务端跳过全部 GitHub/GitLab 仓库拉取。
- **对齐 Linear 官方组织方式**：列表默认分为 **Active（活跃）**、**Backlog（待排期）** 与默认折叠按需加载的 **Completed（已完成）**，对齐官方工作流状态图标与配色，并按优先级与更新时间排序。

### 4. 活力能量槽用量限制页

- **鲜明语义分色**：为不同提供方与模型家族分配高辨识度渐变能量槽（Codex 翡翠绿、独立 HTTP 日/周额度炽橙、Antigravity Gemini 蔚蓝、Antigravity Claude/GPT 玫红等），深浅主题自动适配对比度。
- **多源额度一屏全览**：紧凑单屏展示全部窗口余量、重置倒计时与重置积分到期明细；支持独立 HTTP 额度源（桌面端置第二位展示，移动端同步可见）并在线程详情卡片顶部置顶关键额度。

### 5. 16 GB 内存保护与全仓流畅度

- **服务端空闲降载**：无人活跃查看时自动门控后台巡检、降低堆内存与 SQLite 写入开销；超 30 分钟未访问的线程自动回收预览浏览器标签与空闲终端，并清理孤儿 Kotlin 编译进程。
- **前端渲染与动效收敛**：剔除大面积常驻 GPU 合成层与流式输出期的多余重渲染，统一弹窗、菜单、浮层的 150 ms 过渡与关闭规则，高刷屏零持续重绘。
- **双语精简与编排护栏**：全仓仅保留英文（`en`）与简体中文（`zh`）两套对齐词条；加固多智能体工具发现、子代理汇报完整性与 4 层嵌套委派防环检查；关闭应用内自动更新与侧栏更新控件。

---

## 本地开发与验证

### 前置环境

- **Node.js**：`26.14.0`（或兼容的 `26.x`）
- **pnpm**：`12.26.0`
- **Vite+（`vp`）**：由仓库 `devDependencies` 锁定，安装依赖后通过 `./node_modules/.bin/vp` 或 `vp` 调用

### 快速启动（macOS）

```sh
git clone https://github.com/chengzeli7/Z3-Code.git
cd Z3-Code
pnpm install --frozen-lockfile

# 使用独立数据目录 ~/.ze-code 启动桌面开发版（与官方 ~/.t3 完全隔离）
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop \
  --home-dir "$HOME/.ze-code" \
  --port 4473 \
  --no-seed
```

### 常用开发、构建与校验命令

```sh
# 开发服务
vp run dev                   # 启动本地 Web + Server 开发环境
vp run dev:web               # 仅启动前端 Vite 开发服务
vp run dev:server            # 仅启动 Node WebSocket 服务端
vp run dev:desktop           # 启动桌面 Electron 开发环境

# 构建产物
vp run build                 # 构建所有 apps/*
vp run build:desktop         # 构建桌面端与服务端产物
vp run dist:desktop:dmg:arm64  # 打包 macOS Apple Silicon DMG

# 代码校验与测试（16 GB 机器建议经内存保护门禁执行）
vp fmt --check               # 检查全仓代码格式
vp lint                      # 运行 lint 与无用禁用注释检查
vp run i18n:check            # 校验 Web / Desktop / Mobile 双语词条对齐
vp run knip:check            # 检查未使用的文件与导出
vp run check:changed         # 仅对当前变更影响范围跑类型、lint 与测试
vp test run <file>           # 运行单个测试文件
```

> [!NOTE]
> 在 Z3 Code 会话内运行 `apps/web` 的浏览器测试（`*.browser.test.tsx`）时，需先清除宿主注入环境变量：`env -u VITE_HTTP_URL -u VITE_WS_URL -u VITE_DEV_SERVER_URL ./node_modules/.bin/vp test run <file>`。

### 本机常驻服务与移动端协同

日常开发实例由 macOS `launchd` 登录自启（`~/Library/LaunchAgents/com.chengzeli7.zecode.dev.plist`），前端改动经 Vite 热更新即时生效；仅在服务端或主进程变更后重启：

```sh
launchctl kickstart -k gui/$(id -u)/com.chengzeli7.zecode.dev
```

通过官方 T3 Connect 中继绑定移动端（所有数据与凭据仅存于本机 `~/.ze-code`）：

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"   # 开启移动端推送
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"    # 检查隧道与连通状态
```

---

## 目录概览

| 目录                                | 职责说明                                                                                                                     |
| :---------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                          | React + Vite Web 前端工作台（呱呱动态栏、PR / Linear 工作台、用量能量槽、双语 UI）                                           |
| `apps/desktop`                      | Electron 桌面外壳、本地环境管理、系统权限与 IPC 桥接                                                                         |
| `apps/server`                       | Node + Effect WebSocket 服务端、事件溯源编排、提供方适配器与上游更新检测                                                     |
| `apps/mobile` / `apps/mobile-nitro` | React Native / Nitro UI 移动端客户端                                                                                         |
| `packages/contracts`                | Effect Schema 通信契约（WebSocket RPC、设置、PR、Issue 与工作流协议）                                                        |
| `packages/client-runtime`           | Web 与移动端共享的连接状态、长线程交接与领域状态派生                                                                         |
| `packages/shared`                   | 跨端无状态工具集（用量窗口计算、Markdown 处理、协议校验等）                                                                  |
| `packages/issue-tracker-linear`     | Linear GraphQL 适配器与工作流状态类型映射                                                                                    |
| `packages/source-control-github`    | GitHub PR 列表与逐步骤 CI 检查状态解析                                                                                       |
| `.zecode/` & `scripts/zecode/`      | 上游版本基线 [`upstream.json`](./.zecode/upstream.json)、同步规范 [`UPSTREAM.md`](./.zecode/UPSTREAM.md) 与自动巡检/合并脚本 |

---

## 上游同步流程

Z3 Code 当前锁定上游基线为 [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15)（`29426f3f6a`），记录于 [`.zecode/upstream.json`](./.zecode/upstream.json)，完整流程见 [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md)：

1. **定时巡检**：`launchd` 每日 10:30 与 20:30 运行 `scripts/zecode/upstream-watch.mjs`，检测上游新稳定版（忽略 nightly），生成变更摘要与定制文件冲突报告，并通过飞书与 macOS 通知提醒。
2. **评审取舍**：阅读巡检报告或在「设置 → 检查更新」查看差异，确认需采纳与跳过的改动，确保本地定制不被覆盖。
3. **隔离同步**：在独立 worktree 分支运行 `scripts/zecode/upstream-sync.mjs --tag vX.Y.Z` 执行三方合并（或按批 cherry-pick），完成校验后再合入 `main`。

```sh
node scripts/zecode/upstream-watch.mjs --dry-run   # 立即执行一次只读检查（不发通知）
```

---

## 许可证

Z3 Code 基于上游 [T3 Code](https://github.com/pingdotgg/t3code) `v0.1.15`（`29426f3f6a003d84adc4535ff454b03b7d3dc406`）构建。T3 Code 采用 [MIT 许可证](./LICENSE) 发布，原始版权声明随仓库完整保留；Z3 Code 的品牌与自研增强维护于 [chengzeli7/Z3-Code](https://github.com/chengzeli7/Z3-Code)。
