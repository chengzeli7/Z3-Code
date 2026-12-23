# Dot → 小米粥：独立开工入口候选（未启用）

目标：承泽明确在 Dot 说「开工」后，低风险 Z3 Code 工作无需重复点击确认，独立工作树完成后报告。当前手头已有的 handoff 始终只转交信息；绝不将既有消息升级为执行授权。

## 当前实现与边界

新增默认关闭的 `work_request` action，只支持结构化 `requestId`、`projectScope:"z3-code"`、`goal`、`acceptanceCriteria`、`allowedActions:["isolated_code_and_test"]`。目标与标准各限 1500 UTF-8 bytes；不收命令、路径、环境、密钥、授权布尔值。原 status 按 requestId 读取 durable receipt。独立 ledger 持久化不可变目标，重复返回相同 workRequestId/token，篡改或与其他 action 使用同 ID 拒绝。

**这不是执行通道**：当前 live service 不传 workRequestsEnabled，故生产入口关闭。即使测试启用，此动作仅能落盘 awaiting_owner_approval，不调用模型、任务启动器、工具、外部平台或 workflow；没有可通过公共 socket 调用的 approve 动作。不自动启动已转交的六项工作。没有安全证明的调用不能自动获得执行权。

## 需完成的真正受限站立委托

1. 承泽一次性在可信 Z3 本地 UI 开启专用范围授权：仅 Z3 Code、本地隔离 worktree、实现/定向测试。设置能查看、暂停、撤销；不允许通过同一 socket 自己给自己授权。
2. 采用与现有共享 auth 不同的、可由本地可信 broker 验证的 Dot 调用方身份/能力。凭据由鉴权系统保存，不返回 ChatGPT/日志，不用通用 shell 或基于输入的路径转送。固定 CLI 规则可以约束 Dot 侧调用，但不能单独证明是谁从同一 macOS UID 调用；现有共享 token 仅证明能访问本机 socket。没有可信专属能力和宿主约束，不启用自动执行。
3. 能力授权是**承泽将低风险判断委托给 Dot**，不是声称服务端能验证任意语音文字。Dot 应只在当前用户明确开工时调用；整合可验证平台签名授权时再记录经验证的发起人、消息/会话、时间、目标摘要。绝不接受 caller 自报 authorized=true。
4. 服务端绑定不可变 requestId/授权范围/项目身份/目标与验收标准；能力撤销后不得接受新任务。请求、授权、启动 receipt 与任务 ID 使用事务+去重，恢复丢失回执时先查询原 requestId，不能重开。旧 handoff、只读任务及普通消息不触发执行。只允许固定配置的仓库根和分支基点；不让请求指定 path、shell、命令或凭据。
5. 复用现有 ThreadLaunchService 的独立 worktree/task receipt；先证明实际执行环境能硬性阻止写主 checkout、其他项目、密钥/个人目录、网络外发/push/merge/deploy，而不只靠提示词。如 provider runtime 无法提供此隔离，仅允许明确受验证的低权限模式或停止在待授权状态，不能放宽。任何高风险动作由现有 Z3 用户审批控制。
6. 用假模型/假项目真实入口验收：授权开启/撤销、错误凭据/伪造 consent、跨项目/路径逃逸、重复/断线重启、任务和收据绑定、关闭权限后不能新派活、取消不重开，旧 handoff/dispatch 不变。确认模型不会以已接受提示当作审批，也不会在执行阶段绕过宿主约束。正式启用另行验收。

结论：当前候选仅完成安全 intake；实际工作启动需要上述专用身份和真实 sandbox，不伪称已实现自动开工。部署前应完成经审计的受限委托。
