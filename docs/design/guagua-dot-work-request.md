# Dot → 小米粥：独立开工入口候选（未启用）

目标：承泽明确在 Dot 说「开工」后，低风险 Z3 Code 工作无需重复点击确认，独立工作树完成后报告。当前手头已有的 handoff 始终只转交信息；绝不将既有消息升级为执行授权。

## 当前实现与边界

新增默认关闭的 `work_request` action，只支持结构化 `requestId`、`projectScope:"z3-code"`、`goal`、`acceptanceCriteria`、`allowedActions:["isolated_code_and_test"]`。目标与标准各限 1500 UTF-8 bytes；不收命令、路径、环境、密钥、授权布尔值。原 status 按 requestId 读取 durable receipt。独立 ledger 持久化不可变目标，重复返回相同 workRequestId/token，篡改或与其他 action 使用同 ID 拒绝。

日用 service 未传入执行配置。仅开启旧 intake 仍只落盘 awaiting_owner_approval，已有记录永不升级。dispatch 和 handoff 都不能触发工作。

## 隔离候选的授权与执行

- 可信宿主向 startBridge 注入 workSandbox，在进程内调用 owner.grant 绑定独立 Ed25519 公钥，保存随机授权 ID 与执行策略摘要。owner.current 查询，owner.revoke 撤销并中止活动执行。更换授权产生新 ID。公共 socket 无管理动作。
- 工作请求额外携带 proof，只有 intent、expires、signature 三项。由独立 Dot 签名端仅在当前用户明确说「开工」或「交给小米粥做」时按 workStatement 签名。签名为无填充 base64url，过期时间用 Unix 秒，最多 90 秒。签名覆盖授权 ID、动作、项目、权限、意图、时效、请求 ID、目标和标准。共享 auth 只用于访问 socket。签名证明持钥人发出了委托，不能证明说话者身份。
- 请求与任务同事务入库。accepted 表示已持久接单，running 表示已领取。按 requestId 查询丢失的回执，重复请求不重开。重启后未领取任务重新检查授权，已领取未结算任务标为 interrupted。终态通知允许重投，接收端按任务 ID 与阶段去重。撤销不回滚已经落盘的文件。
- 宿主预置私有离线裸镜像 z3-code.git、固定提交、单个已审查无密钥的 TS 或 TSX 文件，以及两个独立原生程序。macOS sandbox-exec 默认拒绝，放行系统动态加载和指定程序本身。编辑程序通过管道接收目标、标准和源码，输出候选源码。校验程序独立接收原文和候选，只有输出 PASS 加换行才允许落盘。两者均无仓库访问、网络、shell 或用户环境。宿主固定调用本机 Git，禁用协议、钩子和 checkout，在镜像旁创建独立 detached worktree，仅写选定文件。该工作树只用于提取并审查单文件结果，不可整体提交。高危操作须另行审批。
- 重放用仓内 vp 运行 apps/server/src/guaguaDot 下的 bridge、service、workSandbox 测试。原生探针需要 macOS、sandbox-exec 和 clang。测试使用临时仓、临时密钥与编译的假模型和假校验器。

## 宿主准备与禁用

宿主须提供本人名下的私有镜像及其父目录，权限均为 0700。禁止共享对象库。策略摘要覆盖系统沙盒、动态加载规则、执行程序、验证程序与镜像配置。程序必须可执行，禁止多重硬链接、提权位和组或其他用户可写。宿主缺失时仅禁用委托，原有收件与状态查询仍可用。启动时未通过校验的实例须修复后重新打开。运行期间校验失败会拒单，重新授权前须确认配置变化。

新工作树从创建起使用 0700。失败时只尝试清理确属本次任务的空目录。中断时不确定归属的工作树、残留元数据或部分写入的文件保留待核实。

## 启用前仍缺少的条件

尚无受保护的 Dot 签名端、可信授权 UI、日用离线镜像、经过审计的真实离线编辑与测试程序。不能用同 UID 可改的 SQLite、公钥文件或 CLI 白名单抵御恶意同 UID 进程。部署前须将签名端、授权库、程序和镜像放到独立受保护的宿主边界，并验证系统更新后的沙盒。程序摘要检查不能代替文件防篡改。宿主 Git 与代理进程本身仍属可信计算基。通用 ThreadLaunchService 未提供等价限制，不接通，不回退。未验证日用语音识别、真实模型或通用仓库开发。
