<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="96" height="96" alt="Z3 Code logo" />
</p>

<h1 align="center">Z3 Code</h1>

<p align="center">基于 T3 Code 深度定制的个人多模型 AI 编程工作台</p>

<p align="center">
  <a href="https://github.com/chengzeli7/Z3-Code">GitHub</a> ·
  <strong>简体中文</strong> ·
  <a href="./README.en.md">English</a>
</p>

---

**Z3 Code** 是基于上游 [T3 Code](https://github.com/pingdotgg/t3code)（当前同步基线 `v0.1.14`）深度定制的个人多模型研发工作台，将本机代码仓库、Codex、Claude Code、Antigravity 等多提供方会话整合到同一套桌面与 Web 界面中，并支持通过 T3 Connect 在移动端随时查看进度、回复与审批。

日常研发全部在 Z3 Code 中完成；面对上游稳定版更新时，通过定制脚本先评审变更与冲突风险，再按需挑选同步，确保本地定制不会被自动覆盖。

## 核心定制能力

| 方向             | Z3 Code 增强                                                                                                                                         |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **双语与视觉**   | 精简并完整汉化简体中文 / 英文界面；默认深色模式与 Aurora Sky 皮肤；重绘 `Z3 Code` 顶栏字标                                                           |
| **隐私默认收敛** | 默认关闭遥测上报、外部历史会话扫描与外部额度自动探测，同时保留 Z3 Code 自有 Codex / Claude 会话用量统计                                              |
| **实时额度监控** | 「用量 → 限制」支持一屏紧凑全览与重置积分到期明细；侧栏会话详情置顶 Antigravity / Codex 额度；支持独立 HTTP 额度源（桌面端置第二位、移动端同步可见） |
| **多模型编排**   | Composer 支持多模型编排模式切换与长线程交接摘要；命令面板围绕当前线程组织；侧栏支持运行中协同子代理折叠、按活跃度排序与 PR 状态尾标                  |
| **资源与稳定性** | 无人查看超 30 分钟的线程自动回收浏览器预览标签与空闲终端；自动清理已知工作区中残留的孤儿 Kotlin 编译进程                                             |
| **可控上游同步** | 独立数据目录 `~/.ze-code` 与官方版完全隔离；关闭应用内自动更新，改由定时巡检脚本 + 人工挑选三方合并同步上游稳定版                                    |

## 快速启动与开发（macOS）

前置环境：Node.js `26.13.1`、pnpm `12.14.0` 与仓库锁定的 Vite+（`vp`）。

```sh
git clone https://github.com/chengzeli7/Z3-Code.git
cd Z3-Code
pnpm install --frozen-lockfile
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop --home-dir "$HOME/.ze-code" --port 4473 --no-seed
```

### 常用开发命令

```sh
vp run dev              # 启动本地 Web + Server 开发环境
vp run dev:web          # 仅启动前端 Vite 开发服务
vp run dev:server       # 仅启动 Node WebSocket 服务端
vp run check:changed    # 仅校验当前变更影响范围的类型、lint 与单测
vp run i18n:check       # 校验 Web / Mobile / Desktop 翻译目录完整性
```

### 本机常驻服务（launchd）

当前本机工作目录沿用历史路径，日常由 launchd 登录自启（`~/Library/LaunchAgents/com.chengzeli7.zecode.dev.plist`），前端改动经 Vite 热更新直接生效。确需重启服务时执行：

```sh
launchctl kickstart -k gui/$(id -u)/com.chengzeli7.zecode.dev
```

## 桌面与移动端协同（T3 Connect）

Z3 Code 接入官方 T3 Connect 中继，在手机端通过移动端客户端登录同一账号即可接续本机工作台：

- **远程访问**：经 `relay.t3.codes` 建立隧道，支持外网安全访问与审批。
- **实时推送**：开启「发布 agent 活动」后，任务完成或等待审批时会直接推送到手机。
- **本地存储**：会话数据库、配置与登录凭据仅保存在本机 `~/.ze-code` 目录。

新环境首次授权时，从 `.env.example` 创建 `.env`，再通过服务端 CLI 完成绑定：

```sh
set -a; . ./.env; set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
node apps/server/dist/bin.mjs connect publish --base-dir "$HOME/.ze-code"   # 开启手机推送
node apps/server/dist/bin.mjs connect status --base-dir "$HOME/.ze-code"    # 检查登录、隧道与可达性
```

## 跟随上游同步

当前上游基线记录在 [`.zecode/upstream.json`](./.zecode/upstream.json)（`v0.1.14`），完整同步规范见 [`.zecode/UPSTREAM.md`](./.zecode/UPSTREAM.md)：

1. **自动巡检**：launchd 每天 10:30 与 20:30 运行 `scripts/zecode/upstream-watch.mjs`，发现上游新稳定版（忽略 nightly）时生成变更与冲突评估报告并通过飞书与 macOS 通知提醒。
2. **人工决策**：审阅报告或在设置页触发更新检查，确认本次要同步与跳过的变更范围。
3. **独立分支同步**：通过 `scripts/zecode/upstream-sync.mjs --tag vX.Y.Z` 或按批 cherry-pick 在独立 worktree 分支完成合并与验证，确认后再合入 `main`。

```sh
node scripts/zecode/upstream-watch.mjs --dry-run   # 立即检查一次，仅输出不发送通知
```

## 许可证

Z3 Code 基于上游 [T3 Code](https://github.com/pingdotgg/t3code) `v0.1.14`（`c0eed7328db2609e5a535be704e90638aef1c111`）。T3 Code 以 [MIT 许可证](./LICENSE) 发布，原始版权声明随仓库保留；Z3 Code 的品牌与定制内容维护于 [chengzeli7/Z3-Code](https://github.com/chengzeli7/Z3-Code)。
