<div align="center">

<img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Z3 Code" />

<h1>Z3 Code</h1>

<p><strong>把多模型写代码、盯 PR、看 Linear、管额度和多机协作，全装进一个安静顺手的工作台</strong></p>

<p>
  <a href="https://github.com/pingdotgg/t3code/releases/tag/v0.1.15"><img src="https://img.shields.io/badge/基于-T3%20Code%20v0.1.15-18181b?style=flat-square" alt="基于 T3 Code v0.1.15" /></a>
  <img src="https://img.shields.io/badge/语言-简体中文%20%2F%20English-2563eb?style=flat-square" alt="简体中文 / English" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/协议-MIT-52525b?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>简体中文</strong> ·
  <a href="./README.en.md">English</a> ·
  <a href="#这是什么">先看介绍</a> ·
  <a href="#核心体验">核心体验</a> ·
  <a href="#开箱启动与多机部署">开箱与多机</a> ·
  <a href="#常用维护命令">维护命令</a>
</p>

</div>

---

## 这是什么？

平时开发常常要在七八个标签页之间来回切：一边换不同的 AI 模型写代码，一边刷 GitHub 看 PR 检查过了没、翻 Linear 找自己手上的单子，顺便还得盯着各个账号的剩余额度。

**Z3 Code** 基于开源的 [T3 Code](https://github.com/pingdotgg/t3code) 深度打磨，面向日常高强度开发场景，**把多模型编程、PR 进度、Linear 任务、多源额度和多机协作收进同一个轻快的桌面工作台**，开箱即用、数据完全留在本地。

---

## 核心体验

### 1. 左下角直达 Linear：点开秒出「我的任务」

- **零等待直达**：左下角内置 Linear 入口，打开即拉取与自己相关的任务（指派给我 / 我创建的 / 全部相关），不必等待无关仓库扫描。
- **贴合直觉的分组**：按「正在做」「待排期」和默认收起的「已完成」排列，保留 Linear 原生状态图标、颜色与优先级，扫一眼就能排定轻重缓急。

### 2. 极简 PR 工作台 + 行内 CI 胶囊

- **自动识别工作区仓库**：默认接入当前工作区绑定的任意合法 Git 仓库，开箱即用；如需在大型环境里只关注特定组织，可通过 `VITE_Z3_PULL_REQUEST_OWNERS` 可选收窄。
- **三态一键切**：顶部只保留「未合并 / 已合并 / 全部」，列表清爽无噪音。
- **检查进度挂在行里**：每条 PR 旁边都有一枚单行小胶囊，直接标出已完成与总检查数；鼠标悬停立刻看到哪一步在跑、哪一步挂了，不用来回切 GitHub 页面。

### 3. 全家桶额度一屏看清

- **多源额度统一收纳**：Codex、Antigravity（Gemini 与 Claude / GPT）以及任意自定义 HTTP 额度源 / 聚合路由全部汇入同一张「用量 → 限制」页面，不用分别打开多个后台。
- **清晰不刺眼**：不同平台和模型用各自的深色渐变能量条区分，剩余比例与重置倒计时一目了然；聊天右侧边栏也留了克制的小进度条，写代码时余光一扫就有数。

### 4. 单会话与定时任务免打扰落盘，为 16 GB Mac 调教

- **安静不打扰**：支持给单个会话单独静音免打扰，定时任务与后台子任务安静执行、结果自动落盘，不会反复弹窗打断思路。
- **轻快省资源**：久置会话自动休眠闲置标签与终端，全天常驻也不易发烫掉帧；永久隐藏冗余更新角标，完整对齐中英文界面，并支持自定义对话头像。

### 5. 可选的工作流动态栏（零配置默认隐藏）

- **默认完全隐身**：普通项目下右侧动态栏完全隐藏，不占布局空间，也不发起额外后台订阅，开箱零负担。
- **按需启用集中拍板**：当你配置了本地协调工作流（如 PR 盯梢、聊天消息草稿、子任务完工回执）并在协调项目置顶主线程时，右侧动态栏会自动浮现，把待处理事项整理成 2–3 句卡片；外发消息、合并代码等高风险操作自带确认闸门与执行回执。

---

## 开箱启动与多机部署

### 单机开箱启动

```sh
# 1. 安装依赖
pnpm install --frozen-lockfile

# 2. 使用独立本地数据目录启动桌面端（与官方 T3 Code 数据互不冲突）
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop \
  --home-dir "$HOME/.ze-code" \
  --port 4473 \
  --no-seed
```

首次打开后，在「设置」里登录你的模型账号（Codex / Claude / Antigravity 等）或接入自定义 HTTP 额度源，再添加本地代码目录即可开始使用。

### 个人多机部署（主力机 + 备用机 + 手机）

- **多台 Mac 独立开箱**：在主力机（如办公 MacBook Pro）和备用机（如家里 MacBook Air）各自拉取仓库、执行上面的启动命令即可，所有对话记录、密钥和配置都保存在各自本机的 `~/.ze-code` 目录下，互不干扰。
- **多机互联跨机派活**：在两台电脑上登录同一远端连接或通过局域网 / Tailscale / T3 Connect 建立「关联环境」后，侧栏顶部下拉框即可一键切换机器，在轻薄本上直接遥控主力机跑构建或查看任务。
- **出门用手机随时接力**：通过官方手机 App 绑定本机服务，在外也能随时看进度、发语音指令或确认待办。

---

## 常用维护命令

<details>
<summary><strong>可选环境变量（按需定制）</strong></summary>

| 环境变量                      | 默认值                 | 说明                                                          |
| :---------------------------- | :--------------------- | :------------------------------------------------------------ |
| `VITE_Z3_PULL_REQUEST_OWNERS` | 空（放行所有合法仓库） | 逗号分隔的仓库 Owner 白名单，仅需收窄 PR 列表范围时配置       |
| `Z3_BRANCH_PREFIX`            | `sync`                 | 上游同步脚本创建的分支前缀（默认生成 `sync/upstream-vX-Y-Z`） |
| `Z3_DESKTOP_APP_ID`           | 内置兼容默认值         | 自定义 macOS 打包与开发启动器的 Bundle ID                     |

</details>

<details>
<summary><strong>绑定手机遥控（T3 Connect）</strong></summary>

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"
```

> [!TIP]
> 前端界面改动会自动热更新，无需重启。只有改动服务端或桌面外壳代码时才需要重启；重启前请确认旧进程已退出、端口释放，避免占用数据目录锁。

</details>

<details>
<summary><strong>跟进官方 T3 Code 新版本（上游同步）</strong></summary>

当前基线同步自官方 [`v0.1.15`](https://github.com/pingdotgg/t3code/releases/tag/v0.1.15)，可使用内置脚本只读巡检新稳定版（忽略测试版）并生成与定制文件的冲突清单：

```sh
# 手动执行一次只读检查（不发外部通知）
node scripts/zecode/upstream-watch.mjs --dry-run

# 拉取指定稳定版到独立 worktree 分支（默认 sync/upstream-vX-Y-Z）
node scripts/zecode/upstream-sync.mjs --tag v0.1.16
```

完整同步流程见 [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md)。

</details>

<details>
<summary><strong>目录结构速查</strong></summary>

| 模块                           | 目录                                     |
| :----------------------------- | :--------------------------------------- |
| 前端界面、动态栏、PR / Linear  | `apps/web`                               |
| macOS 桌面外壳                 | `apps/desktop`                           |
| 本地服务、模型适配、工作流引擎 | `apps/server`                            |
| 通信契约与共用工具             | `packages/contracts`、`packages/shared`  |
| Linear / GitHub 适配器         | `packages/issue-tracker-linear` 等适配器 |
| 上游基线与同步脚本             | `.zecode/`、`scripts/zecode/`            |

</details>

---

<div align="center">
  <sub>基于 <a href="https://github.com/pingdotgg/t3code">T3 Code</a> v0.1.15（<a href="./LICENSE">MIT 协议</a>）定制</sub>
</div>
