<div align="center">

<img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Z3 Code" />

<h1>Z3 Code</h1>

<p><strong>基于开源 T3 Code 深度打磨的本地优先 AI 编程工作台——原生中英文、直达 Linear / PR / 多源额度、免云账号多机与手机直连</strong></p>

<p>
  <a href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.15"><img src="https://img.shields.io/badge/基于-T3%20Code%20v0.1.15-18181b?style=flat-square" alt="基于 T3 Code v0.1.15" /></a>
  <img src="https://img.shields.io/badge/语言-简体中文%20%2F%20English-2563eb?style=flat-square" alt="简体中文 / English" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/协议-MIT-52525b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>简体中文</strong> ·
  <a href="./README.en.md">English</a> ·
  <a href="#与原版-t3-code-的差异">核心差异</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#登录方式与手机--多机交互">登录与手机直连</a> ·
  <a href="#进阶配置与维护">进阶与维护</a>
</p>

</div>

---

## 与原版 T3 Code 的差异

**Z3 Code** 是基于开源 [T3 Code](https://github.com/pingdotgg/t3code) 源码定制的非官方分支（与 T3 Tools, Inc. 无隶属、背书或官方维护关系），保留其轻快架构与本地优先原则，重点面向中文与双语高频开发者做了系统化增强：**更快的首次上手与双语适配、左下角直达 Linear「我的任务」、带行内 CI 状态的极简 PR 工作台、统一多源额度视图、持久化免打扰与轻量低占用，以及无需云账号即可开箱使用的多机/手机直连与 Git 安全配置迁移**。

---

## 核心特性

### 1. 首次上手与原生中英文体验

- **系统语言自动适配**：默认跟随操作系统与浏览器语言自动切换简体中文与英文，也可在设置中随时固定语言。
- **CLI 安装与登录态体检**：首次引导清晰区分各主力编码代理（Claude Code / Codex / Antigravity 等）的「已就绪 / 需登录 / 未安装」状态，支持一键复制登录命令或直达提供商设置，避免装好 CLI 却未登录时的空转困惑。
- **新项目起手芯片**：打开新项目进入空线程时提供 3 个实用起手提示（梳理架构、隔离分支排错、查看分支改动与 PR 检查），一键填入即可发起第一条对话。

### 2. 左下角直达 Linear「我的任务」

- **零等待加载**：侧栏左下角内置 Linear 入口，打开即拉取与当前账号相关的任务（指派给我 / 我创建的 / 全部相关），无需等待无关仓库扫描；未配置时温和提示并支持一步直达设置。
- **原生分组与状态保留**：按「正在做」「待排期」与默认收起的「已完成」分组展示，完整保留 Linear 状态图标、颜色与优先级。

### 3. 极简 PR 工作台与行内 CI 状态

- **自动识别工作区仓库**：自动汇总当前工作区绑定的合法 Git 仓库 PR，开箱即用；若在多组织环境下需要进一步收窄范围，可在底部环境变量表中按需配置过滤规则。
- **三态清晰切换**：顶部仅保留「未合并 / 已合并 / 全部」，减少筛选噪音。
- **行内 CI 胶囊**：每条 PR 行内直观展示检查进度，悬停即可查看具体通过、运行中或失败项，不必频繁切回浏览器。

### 4. 统一多源额度视图

- **多平台额度同屏聚合**：将 Codex、Antigravity（Gemini、Claude、GPT）以及自定义 HTTP 额度源或聚合路由统一汇入「用量 → 限制」视图。
- **克制清晰的视觉层级**：通过柔和深色能量条区分不同平台与模型家族，剩余比例与重置倒计时一目了然，并在会话侧栏保留紧凑进度提示。

### 5. 单会话与定时任务免打扰，轻量低占用

- **持久化静音配置**：支持为单个会话与定时任务单独开启免打扰，静音状态持久化保存，应用重启或定时任务创建新会话后依然保持静音，不反复弹窗打断思路。
- **轻量常驻与细节打磨**：闲置标签与终端自动休眠以降低内存与电耗；隐藏无关更新角标，支持自定义对话头像。
- **可选工作流动态栏（默认隐藏）**：常规项目下完全不显示也不占用资源；仅在你主动配置本地协调工作流并置顶对应线程时按需浮现，高风险外部动作均带有显式确认闸门。

### 6. 多设备安全配置导入

- **从 Git 仓库只读预览导入**：在「设置 → 通用 → 配置」中支持输入 Git 仓库地址或本地目录，先只读预览可导入的白名单界面与免打扰偏好（及 `manifest.json` 角色信息），确认后再按项应用。
- **绝不自动执行仓库脚本**：内置安全护栏，检测到仓库内含脚本文件时仅作显式提醒供人工审阅，永不自动运行。

---

## 快速开始

```sh
# 1. 安装依赖
pnpm install --frozen-lockfile

# 2. 使用独立本地数据目录启动桌面端（与官方 T3 Code 数据互不冲突）
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop \
  --home-dir "$HOME/.ze-code" \
  --port 4473 \
  --no-seed
```

> [!NOTE]
> 所有会话记录、本地配置与凭据均保存在本机 `~/.ze-code` 目录下，数据完全由你掌控。

---

## 登录方式与手机 / 多机交互

Z3 Code 严格区分**模型登录**与**远端连接**两层，开源版本**不依赖任何官方云平台账号**：

### 1. 写代码：只需登录你的模型 CLI / 账号

- 你只需要在首次引导或「设置 → 提供商」中登录自己的编码模型订阅或 CLI（如 Claude Code、Codex、Antigravity，或自定义 HTTP 接口）。
- **无需注册或登录任何云端平台账号**，打开即可本地开始编码对话。

### 2. 手机与多机交互：开箱即用的局域网 / Tailscale 直连

开源源码仓不包含上游私有的 Clerk 登录与云中继 `.env` 配置。无需任何云账号，你可以通过以下方式直接用手机或另一台电脑实时控制本机 Z3 Code：

- **同一局域网或 Tailscale 组网直连**：
  1. 在主机上以分享模式启动或开启局域网监听（如在桌面端「设置 → 共享与访问」获取访问地址与一次性配对码，或运行 `node apps/server/src/bin.ts pair` 生成配对链接）。
  2. 在手机（安装 T3 Code 移动 App，或直接用手机浏览器打开）或另一台电脑上输入主机的局域网 IP / Tailscale 地址与配对码完成绑定。
  3. 绑定后即可实时查看对话进度、发送消息、审批工具调用或切换不同机器的「关联环境」，**零云账号、零第三方中继、数据端到端直连**。
- **多机配置同步**：在另一台新设备部署 Z3 Code 后，可在「设置 → 通用 → 从 Git 仓库导入配置」中安全同步界面与免打扰偏好。

---

## 进阶配置与维护

<details>
<summary><strong>可选环境变量（按需定制）</strong></summary>

| 环境变量                      | 默认值                 | 说明                                                          |
| :---------------------------- | :--------------------- | :------------------------------------------------------------ |
| `VITE_Z3_PULL_REQUEST_OWNERS` | 空（放行所有合法仓库） | 逗号分隔的仓库 Owner 白名单，仅需收窄 PR 列表范围时配置       |
| `Z3_BRANCH_PREFIX`            | `sync`                 | 上游同步脚本创建的分支前缀（默认生成 `sync/upstream-vX-Y-Z`） |
| `Z3_DESKTOP_APP_ID`           | 内置兼容默认值         | 自定义 macOS 打包与开发启动器的 Bundle ID                     |

</details>

<details>
<summary><strong>可选：自配 Clerk / Relay 启用云中继（T3 Connect）</strong></summary>

如果你希望脱离局域网和 Tailscale，通过公网中继登录与连接设备，可自行准备 `.env` 并配置 Clerk 与 Relay 服务参数后，执行以下命令完成绑定与发布：

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"
```

> [!TIP]
> 前端界面改动会自动热更新，无需重启；仅修改服务端或桌面外壳代码时需要重启，重启前请确认旧进程已退出且端口已释放。

</details>

<details>
<summary><strong>跟进上游 T3 Code 稳定版本</strong></summary>

当前基线同步自上游 [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15)。可使用内置脚本只读检查新稳定版并生成冲突清单：

```sh
# 只读检查上游最新稳定版（不发送外部通知）
node scripts/zecode/upstream-watch.mjs --dry-run

# 拉取指定稳定版到独立 worktree 分支
node scripts/zecode/upstream-sync.mjs --tag v0.1.16
```

完整同步流程见 [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md)。

</details>

<details>
<summary><strong>目录结构速查</strong></summary>

| 模块                           | 目录                                     |
| :----------------------------- | :--------------------------------------- |
| Web 界面、PR / Linear / 引导页 | `apps/web`                               |
| 桌面端外壳（Electron）         | `apps/desktop`                           |
| 本地服务、模型适配、配置导入   | `apps/server`                            |
| 通信契约与共用工具             | `packages/contracts`、`packages/shared`  |
| Linear / GitHub 适配器         | `packages/issue-tracker-linear` 等适配器 |
| 上游基线与同步脚本             | `.zecode/`、`scripts/zecode/`            |

</details>

---

<div align="center">
  <sub>非官方定制分支，基于 <a href="https://github.com/pingdotgg/t3code">T3 Code</a> v0.1.15（<a href="./LICENSE">MIT 协议</a>），与 T3 Tools, Inc. 无官方关联</sub>
</div>
