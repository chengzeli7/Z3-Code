<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="96" height="96" alt="Ze Code logo" />
</p>

<h1 align="center">Ze Code</h1>

<p align="center">承泽和 Codex 一起开发的私人工作台。</p>

Ze Code 是承泽自用的开发工具。它把本机上的代码项目、Codex 和 Claude Code 会话放在同一个桌面应用里，也可以通过 T3 Connect 从手机接回电脑上的工作。这个仓库用来保存我们自己的改动，按日常使用需要维护。

## 在 Mac 上运行

当前以 Node.js `26.13.1`、pnpm `12.14.0` 和仓库锁定的 Vite+ 版本开发。Codex 使用本机已安装的 CLI，目前固定到 `0.172.0`。

```sh
pnpm install --frozen-lockfile
T3CODE_DISABLE_AUTO_UPDATE=1 pnpm exec vp run dev:desktop --home-dir "$HOME/.ze-code" --port 4473 --no-seed
```

开发版使用独立的 `~/.ze-code` 数据目录。首次启动可以选择导入本机编程代理的历史会话。日常启动使用已有的会话和偏好。

## 从手机连接

需要远程访问时，可以使用官方 T3 Connect。新检出可从 `.env.example` 创建本地 `.env`，用于配置官方登录和中继。开发版的桌面登录如果被官方回调校验拒绝，可以使用已构建的服务端 CLI 走官方设备授权。

```sh
set -a
. ./.env
set +a
node apps/server/dist/bin.mjs connect link --base-dir "$HOME/.ze-code" --headless
```

在浏览器完成授权后重启 Ze Code。在官方手机 App 用同一账号选择这个环境。可以用 `connect status --base-dir "$HOME/.ze-code"` 检查登录、关联和隧道状态。会话数据库、本机配置和登录凭据保存在本机。

## 上游与许可证

Ze Code 基于 [T3 Code](https://github.com/pingdotgg/t3code) `v0.1.11`，上游基线为 `59651c1761f6c63e9b6056839067066968e6a406`。上游以 MIT 许可证发布，原始版权声明与许可证随仓库保留。Ze Code 的品牌和定制由承泽与 Codex 在这个私有仓库中维护。 [MIT 许可证](./LICENSE)
