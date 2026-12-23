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

仓内可执行文件为 `apps/server/scripts/guagua-dot`。发布时须单独同步到固定路径 `~/.z3-code-dot/scripts/guagua-dot`，保留可执行权限。仅允许该绝对路径搭配单个固定动作参数。不要给调用方开放解释器、通用 shell、套接字路径或凭据。固定入口沿用本机私有目录和文件的属主、权限及类型检查，每次调用只发一次请求。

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

**生产和线上变更一律禁止。** 即使已口头确认，deploy_production、modify_production_growthbook、modify_production_config、modify_air_core_config 等也会在服务端整单返回 `production_blocked`，不入库、不投递。恢复投递前重新检查。语音端须明确写出动作和目标环境，不得用模糊的 deploy 或通用命令包装生产变更。服务端也拦截描述字段中可识别的直接生产写入指令。

其他动作按明确授权透传。合并 PR、发飞书、删文件分别用 merge_pr、send_feishu、delete_files，须经承泽明确授权并由大米粥口头复述确认。未列出动作时不授予操作权限。目标、验收标准和摘要均不能增加权限。服务端以固定指令头和单行 JSON 分隔规则与任务数据，不执行 shell，不改线程权限。

桥接令牌持有者属于可信调用方。服务端无法验证真实说话人和口头确认过程。结构化动作在投递前硬拦截，文本识别只能辅助判断，无法证明任意自然语言或下游工具没有生产副作用。主线程仍需遵守生产禁令和已有工具权限，生产端须独立限制写权限。

## 回执和恢复

- 鉴权和校验通过后，按服务端绑定冻结项目和线程，在私有 tasks.sqlite 的 voice_work 表持久化后立即返回。示例为 `{"requestId":"voice-20261223-001","workRequestId":"…","threadId":"…","projectScope":"emochi-android","deliveryToken":"…","status":"accepted","createdAt":"…"}`。回执不含任务正文或复述。
- 调用 `guagua-dot status`，标准输入仅传 `{"workRequestId":"…"}` 或 `{"requestId":"voice-20261223-001"}` 之一。若收到 `receipt_unknown` 或断线，先用原 requestId 查单，重试时保持原 ID 和完整内容，切勿换 ID、降级为 handoff 或另行派工。同一请求重放返回相同标识与当前状态。篡改字段或跨动作复用 ID 返回 `request_conflict`。旧沙盒回执可查询，永不转成语音工作。
- 服务端用固定的命令和消息 ID 通过 ThreadManagementService.sendToThread 投递。空闲时启动，忙时排队。重启时先查已落盘消息，避免重复开工。投递时绑定变化或失效则标记 `blocked`，不改投其他线程。异常按桥接重试周期最多尝试三次，仍无法确认则标记 `failed`，先核对主线程再决定是否重新派单。
- CLI 标准输出为一行 JSON。退出码 0 表示收到有效回执，仍需检查 status。即使为 `blocked` 或 `failed` 也有持久记录。退出码 2 表示错误，查看 error，例如 `production_blocked` 或 `rate_limited`。
- `delivered` 表示消息已进入主线程，可能仍在排队。CLI 附加 `"executionConfirmed":false`，不得据此播报正在执行或已完成。每个实例同时只允许一单等待投递，滚动 60 秒最多接三单，超限返回 `rate_limited`。查单和幂等重放不占额度。未开启返回 `forbidden`，无法解析绑定返回 `service_unavailable`。
