# Dot → 小米粥：只转交、不执行的独立入口

## 协议

现有已鉴权本机 Unix socket 新增 `handoff` action。只接受 3 个字段：

```json
{"requestId":"example-unique-id","kind":"plan","text":"讨论技术方案\n仅记录，待人工决定"}
```

- `kind`: `plan`、`suggestion`、`todo`（三者均为信息提示；todo **不是**创建真实待办）。
- 文本必须非空，最多 4096 UTF-8 bytes；允许换行/制表符作为普通文字，拒绝其他控制字符、不可见格式字符及非法 Unicode。现有帧上限仍适用（8192）。不要发送密钥、隐私信息或无权披露的内容。
- 现有私有 socket 鉴权不变。额外字段（命令、目录、授权等）一律拒绝，不接受调用方指定目标。
- 返回持久化 `handoffId`、`requestId`、`deliveryToken`、`kind`、`status`（accepted/delivered/blocked）、时间；不回显正文或内部目标。
- `accepted` 只代表已落盘；`delivered` 代表在接单时冻结的小米粥原主会话写入了通知，**不代表模型已读、开始执行或者创建待办**。若原目标归档/删除/不再属于该项目，`blocked`，不转发给新主线。
- `status` 使用原 `{"requestId":"..."}`。同一 requestId 的同种类别、正文重试返回相同 handoffId/token；改正文或跨 dispatch/handoff 复用 requestId 返回 request_conflict。
- 暂时投影失败时保留 accepted，后台重试同一 ID，服务重启后也恢复。投影使用稳定 turn-item ID；若上次已写入但还没记录 delivered，恢复时不会复制通知。
- 只写现有 `system_notice`，使用明确「仅供参考、未授权执行或创建待办」标题/前缀。没有合成 user message、provider/worker、shell、飞书、Todo mutation、部署或额外权限。

## 本机 CLI 接入（部署前）

当前安装的 `~/.z3-code-dot/scripts/guagua-dot` 不属于 Z3 Code 或 Z3 Dot Personal 的已跟踪源码，本分支未读取或修改它。版本化转接示例见 `apps/server/scripts/guagua-dot-handoff-adapter.py`，只展示新 action 的数据契约（复用既有经过审计的 socket/auth transport，不改变路径或读取权限）。

发布步骤需独立验收：先将服务端候选在隔离环境通过测试；再由用户确认正式部署，给现有固定命令 helper 增加 `handoff` 分支，使用本模块的解析与请求逻辑，严禁新增可由客户端提供的 socket/stateDir、shell 或环境变量。保留原 `dispatch/status`。只新增固定参数数组 `["/Users/chengze/.z3-code-dot/scripts/guagua-dot", "handoff"]` 审批规则；不批准 Python、shell 或通配参数。退出码 0 仅表示有效回执，错误 2；超时收据不明，先按原 requestId 查询 status，不另造 ID。

本机现役 helper、审批规则、服务端均未变更。本分支只在隔离设施测试；正式客户端真实通话/挂断验收留到用户部署批准后。

## 隔离验收记录

- 离线冻结依赖安装成功（全缓存，无网络下载）。
- `vp test run src/guaguaDot/bridge.test.ts src/guaguaDot/service.test.ts`：2 文件、13 测试全部通过。包含现有 dispatch/status 回归，以及新 handoff 的未授权/非法字段/超限、只读数据不触发执行、重复请求、断线后重启恢复、冻结原主线、归档阻塞、真实临时 Unix socket → 持久 ledger → EventSink → 通知投影、零新 run/message。
- Python 示例适配器：多行合法文字及四种错误用例通过，使用假 transport。
- 临时 Unix socket 测试需一次沙盒外测试命令许可；未接触生产 socket。正式 CLI 集成和真实软件界面仍未验收。
