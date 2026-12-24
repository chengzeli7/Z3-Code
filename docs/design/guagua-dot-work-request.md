# 大米粥语音开工

承泽说出任务后，大米粥复述并确认授权动作，用 `work_request` 直接交给绑定的小米粥主线程。语音端收到 `accepted` 可以说「已接单」。只有执行线程能报告业务结果。只读巡检 `dispatch` 和信息转交 `handoff` 保持原有行为，均不能用作开工授权。

## 开启和停用

服务启动时读取当前实例的 `<stateDir>/guagua-dot.json`。日用实例路径为 `~/.z3-code-dot/state/z3-daily/userdata/guagua-dot.json`。保留已有设置，合入以下两个布尔字段并在下次启动时生效。

```json
{
  "enabled": true,
  "workRequestsEnabled": true
}
```

- 总开关沿用 `Z3_GUAGUA_DOT=0/1` 覆盖逻辑。仅开启总开关无法开启语音工作。缺少独立开关、字符串 "true" 或配置无法解析时，语音工作默认关闭。
- 将 `workRequestsEnabled` 设为 false 后重启，停收新单并暂停待投递单，仍可通过已开启的桥查询状态。重新启用会恢复待投递单。关开关不会撤销已投进主线程的任务。
- 确保 `~/.z3-code-dot/state/main_thread.json` 中的 `thread_id` 指向本实例控制项目里未删除、未归档、已置顶的非委派主线程。语音端不能指定目的线程。

## 语音端协议

仓内可执行文件为 `apps/server/scripts/guagua-dot`。发布时须单独同步到固定路径 `~/.z3-code-dot/scripts/guagua-dot`，保留可执行权限。仅允许该绝对路径搭配单个固定动作参数。不要给调用方开放解释器、通用 shell、套接字路径或凭据。固定入口沿用本机私有目录和文件的属主、权限及类型检查，派单、查态和确认每次只发一次请求。watch 仅在收到待完成标记时继续等候。

调用 `guagua-dot work_request`，从标准输入传入一个 UTF-8 JSON 对象，下面是完整示例。

```json
{
  "requestId": "voice-20261223-001",
  "projectScope": "emochi-android",
  "goal": "修复聊天列表闪烁，开 PR 并打 dev 包",
  "acceptanceCriteria": "相关回归测试通过，返回 PR 和构建结果",
  "explicitActions": ["edit_code", "run_tests", "push_branch", "open_pr", "build_dev"],
  "voiceConfirmedSummary": "承泽确认修复、测试、推分支、开 PR 和打 dev 包"
}
```

前三个字段必填。一次语音确认生成一个 requestId，断线重试沿用同一 ID 和相同内容。projectScope 支持 emochi-android、z3-code、android-pr-review-bot、flow-main 和 general。goal 上限 4000 UTF-8 字节，验收标准与复述各 2000 字节。动作最多 32 个，每个为小写字母开头、最长 80 位的小写字母、数字或下划线标识。不得附加任意字段。

**研发和 Z3 任务按本单明确要求直接执行。** 可以开工作树、改代码、测试、提交、推送、开 PR 和合并 PR。合并仍须遵守 CI 门禁。建议在 explicitActions 中逐项写清动作，例如 push_branch 和 merge_pr。验收标准和复述摘要不能扩大授权，其他操作只按明确列出的动作执行。

以下两类操作须由承泽另行确认。即使语音摘要声称已获批准，直通入口也会整单拒绝，不创建工作、不投递。需要先做研发部分时，另开一张仅包含研发动作的新单。

- 生产或线上变更（包括生产 GrowthBook、部署、放量、家机 Air Core 配置）返回 `production_blocked`。
- 代发飞书群聊或私聊消息（包括 send_feishu）返回 `feishu_blocked`。读取消息和起草回复仍可直接交办。

服务端先检查结构化动作，再检查目标、验收标准和复述摘要。禁止条款如「不改生产门禁」「勿未经单独确认发布/重启/更改生产权限」「不发飞书」不会单独触发拒单，也不能抵消真实外发或生产写入动作。待投递工作在恢复时重新检查。

桥接令牌持有者属于可信调用方。服务端无法验证真实说话人，文本识别也不能覆盖任意自然语言或下游工具副作用。主线程仍需独立核对环境和外发对象，生产和外发工具须保留原有权限控制。服务端以固定指令头和单行 JSON 分隔规则与任务数据，不执行 shell，不改线程权限。

## 回执和恢复

- 拒单只记录 requestId 的 SHA-256 摘要、拒单码和首次拒单时间。仅用原 requestId 查询时回显匹配的 ID、error 和 rejectedAt，退出码为 2。已有接单记录优先，拒单不能覆盖。修改被拒任务后须用新 ID，不能复用旧 ID。
- 鉴权和校验通过后，按服务端绑定冻结项目和线程，在私有 tasks.sqlite 的 voice_work 表持久化后立即返回。示例为 `{"requestId":"voice-20261223-001","workRequestId":"…","threadId":"…","projectScope":"emochi-android","deliveryToken":"…","status":"accepted","executionConfirmed":false,"deliveryAcknowledged":false,"createdAt":"…"}`。回执不含任务正文或复述。
- 调用 `guagua-dot status`，标准输入仅传 `{"workRequestId":"…"}` 或 `{"requestId":"voice-20261223-001"}` 之一。若收到 `receipt_unknown` 或断线，先用原 requestId 查单，重试时保持原 ID 和完整内容，切勿换 ID、降级为 handoff 或另行派工。同一请求重放返回相同标识与当前状态。篡改字段或跨动作复用 ID 返回 `request_conflict`。旧沙盒回执可查询，永不转成语音工作。
- 服务端用固定的命令和消息 ID 通过 ThreadManagementService.sendToThread 投递。空闲时启动，忙时排队。重启时先查已落盘消息，避免重复开工。投递时绑定变化或失效则标记 `blocked`，不改投其他线程。异常按桥接重试周期最多尝试三次，仍无法确认则标记 `failed`，先核对主线程再决定是否重新派单。
- CLI 标准输出为一行 JSON。退出码 0 表示收到有效回执，仍需检查 status。即使为 `blocked` 或 `failed` 也有持久记录。退出码 2 表示错误，查看 error，例如 `production_blocked`、`feishu_blocked` 或 `rate_limited`。
- `delivered` 表示消息已进入主线程，可能仍在排队。服务端返回 `"executionConfirmed":false`，不得据此播报正在执行或已完成。每个实例同时只允许一单等待投递，滚动 60 秒最多接三单，超限返回 `rate_limited`。查单和幂等重放不占额度。未开启返回 `forbidden`，无法解析绑定返回 `service_unavailable`。

## Dot 自动结果回传

**实际聊天播报送达尚未真机/真实通道验证。** 服务端保存执行终态，Dot 在聊天通道确认交付后另行发送 ack。监听退出不会取消任务或消费结果。

| 固定命令                | 标准输入                           | 返回                           |
| ----------------------- | ---------------------------------- | ------------------------------ |
| guagua-dot work_request | 上文的任务对象                     | 首次接单或同单当前快照         |
| guagua-dot status       | requestId 或 workRequestId，二选一 | 含交付确认状态的可重复读取快照 |
| guagua-dot watch        | 下方三项标识                       | 未确认的终态快照，或已确认标记 |
| guagua-dot ack          | 同一组三项标识                     | 标识和交付确认，可安全重试     |

每次使用固定可执行文件和单个动作参数。下列 JSON 只走标准输入，示例标识不对应真实任务。

`guagua-dot status` 查询样例

```json
{ "requestId": "voice-a" }
```

`guagua-dot watch` 和 `guagua-dot ack` 共用输入样例

```json
{ "requestId": "voice-a", "workRequestId": "work-a", "deliveryToken": "token-a" }
```

成功回执样例。requestId 由调用方生成，workRequestId 和 deliveryToken 由服务端生成，全程不变。threadId 和 projectScope 标明冻结的目标线程和请求范围，createdAt 是接单时间。deliveryToken 用于关联和去重，不能代替本机鉴权。

```json
{
  "requestId": "voice-a",
  "workRequestId": "work-a",
  "deliveryToken": "token-a",
  "threadId": "manager",
  "projectScope": "z3-code",
  "createdAt": "2026-12-24T03:30:44.000Z",
  "status": "succeeded",
  "executionConfirmed": true,
  "deliveryAcknowledged": false,
  "summary": "Commit 2e2d6f6512"
}
```

| status    | 含义                               | executionConfirmed |
| --------- | ---------------------------------- | ------------------ |
| accepted  | 已落账，尚未确认送达               | false              |
| delivered | 已投递，排队、准备或启动中         | false              |
| running   | 执行中                             | true               |
| waiting   | 等待输入或关联任务结算，可恢复运行 | true               |
| succeeded | 绑定轮次完成，关联工作已结算       | true               |
| failed    | 投递失败或执行轮次失败             | 依实际开工记录     |
| cancelled | 已取消、中断或回滚                 | 依实际开工记录     |
| blocked   | 沿用既有投递阻止终态               | false              |

- executionConfirmed 只表示有开工证据。succeeded 反映编排执行完成，不能证明业务验收、上线或用户已听到播报。服务端不会按回复文案判断成败。summary 仅在终态提供。只保留固定结论及绑定轮次最后一条非流式助手消息的完整短提交号（恰好 10 位小写十六进制，数字和字母均须出现，仅校验格式），其他文字、工具内容、报错和附件均不回传。旧版投递失败或阻止记录可能缺少摘要。
- 服务端按冻结线程内的 dot:voice:<workRequestId> 查原始轮次，校验用户消息反向关联，持久绑定后不换单。启动、送达及约每 3 秒刷新一次。委派唤醒或重启续跑必须能沿结构化父轮次字段回溯。缺失或错配时保留最近已证实状态，不用最新会话、时间或相似文本兜底。独立启动且没有父子关系的线程无法自动归属。

### Dot 后台恢复顺序

1. 接单后持久保存三项标识。正常后台调用 watch，每 3 秒查一次，等待期间没有标准输出。终态写入后，未确认的 watch 可重复返回同一结果。重复唤醒和恢复请求都进入同一条按 deliveryToken 串行处理的交付流程。
2. 进程重启、断线或收到 receipt_unknown 时，遍历本地未结记录，按原 requestId 调用 status 并比对三项标识。若已确认则结束。若未到终态则恢复 watch。若已到终态且 deliveryAcknowledged 为 false，直接用快照恢复交付。普通手动查单不触发播报，禁止换 ID 重派。
3. 交付前检查本地持久记录。已送达只补 ack。尚未送达则用 deliveryToken 作为聊天接口的幂等键。收到实际交付成功回执后，先持久记录该令牌的成功结果，再发 ack。仅收到 watch、进入发送队列或发送失败均不得确认。若发送结果未知，按令牌向聊天端核实或幂等重试。聊天端无法核实也不支持幂等时，保留待核实状态，避免盲目重播。
4. ack 响应丢失时用 status 回查，仍未确认就重试同一 ack，不重发聊天。确认后 watch 只返回 `{"alreadyReported":true}`。status 始终保留原终态和摘要，仅 deliveryAcknowledged 变为 true。该字段表示消费端声明已交付，服务端不能独立验证用户是否听到播报。

ack 成功及重复确认的回包相同。

```json
{
  "requestId": "voice-a",
  "workRequestId": "work-a",
  "deliveryToken": "token-a",
  "deliveryAcknowledged": true
}
```

- watch 和 ack 分别使用原私有通道的 work_result 和 work_ack，均要求原双开关和鉴权。标识不匹配返回 not_found，非终态提前确认返回 not_ready。旧候选的 reported 仅代表读过，升级时不计作确认。旧单先核对消费端交付记录。
- 真实启用须在安全窗口配套核准服务端、CLI 和 Dot 固定动作。缺少 deliveryAcknowledged 时停止自动交付并核对版本。不得放宽权限。

## 真实通道验证设计（待安全窗口）

1. 确认没有在途提测或需保留的监听，记录当前版本和回退路径，单独取得启用授权。用受控测试主线程和无私密数据的临时项目，禁用外发，无需改生产开关。
2. 用不同 ID 提交两条只读短提交号查询，首单送达后再交第二单。两单分别启动 watch，记录派单、执行轮次、状态、终态及实际播报次数。对照相同回答、不同标识，重放同单并重复查态。
3. 用测试任务覆盖等待、失败与取消，分别在结果传输后未确认、聊天送达后未确认、确认回包丢失时重启隔离实例。核对原结果可恢复、每单仅执行一次、聊天按令牌去重，确认后不重播。用合成敏感标记验证摘要不外泄。
4. 对历史异常单只做原 ID 查态，不重新投递。缺少原执行记录时保留未确认状态。发现串单、误报、重复执行或权限异常时停止接入，保留脱敏证据，回退配套版本。
