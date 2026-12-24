// Structured actions are checked independently. No text can waive a veto.
type WorkRefusal = "production_blocked" | "feishu_blocked";

function normalizeName(value: string) {
  return value
    .normalize("NFKC")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

// Digits may identify an environment. Keep product, reproduction and deliver unrelated.
const environment =
  /(?:^|[^a-z])(?:prod|live)(?=$|[^a-z]|config|env|setting|growthbook|flag|deploy|release|rollout|server|cluster|service|database|traffic|switch)/;
const production =
  /生产|线上|正式环境|正式服|家机(?:的)?核心|(?:^|[^a-z])(?:production|online)(?:$|[^a-z])|(?:air|home)[\s-]*core/;

function actionRefusal(action: string): WorkRefusal | undefined {
  const name = normalizeName(action);
  if (
    /^(?:read|inspect|query|check|list|get)_(?:production|prod|online|live|air_core|home_core)_(?:config|growthbook|logs|status|metrics)$/.test(
      name,
    )
  )
    return;
  if (
    /^(?:read|list|inspect|query|get|search)_(?:feishu|lark)_(?:group_|private_|bot_)?(?:chat|messages?|history|contacts?)$/.test(
      name,
    )
  )
    return;
  const compact = name.replace(/[^a-z]/g, "");
  if (
    /(?<!re)production|online/.test(name) ||
    /(?:air|home)core/.test(compact) ||
    environment.test(name) ||
    production.test(name)
  )
    return "production_blocked";
  if (
    /feishu|lark/.test(compact) &&
    (/send|post|notify|forward|broadcast|outbound|publish|privatechat|directmessage|groupchat|webhook|create.*message|message.*create/.test(
      compact,
    ) ||
      (compact.includes("reply") && !/^draft_(?:feishu|lark)_reply$/.test(name)) ||
      /^(?:feishu|lark)_(?:group|private|bot)_messages?$/.test(name) ||
      /^(?:write|deliver)_(?:to_)?(?:feishu|lark)_(?:group|private|bot|messages?)$/.test(name) ||
      /(?:^|_)(?:dm|share|announce|ping|chat)(?:_|$)/.test(name))
  )
    return "feishu_blocked";
}

// Scope a prohibition to a verb or an enumerated verb list. Do not drop whole
// clauses: a later affirmative instruction must still be screened.
const change =
  /关掉|删掉|停掉|设为|启动|升级|(?<!开)发(?=生产|线上|正式服)|修改|更改|改动|改|调整|调到|调至|变更|更新|设置|写入|部署|发布|上线(?!问题|流程|前|后|时间|计划|方案|检查|文档|测试)|放量|切换|打开|开启|关闭|删除|回滚|重启|推送|推到|推至|启用|停用|新增|添加|创建|灰度|全量|切量|下线|覆盖|切到|切至|替换|移除|编辑|更换|放开|调高|调低|扩容|缩容|清空|发版|发到|发至|\b(?:deploy|deploying|modify|modifying|update|set|change|changing|delete|enable|disable|restart|restarting|release|rollout|publish|publishing|push|write|edit|editing|rollback|toggle|patch|apply|promote|switch|create|remove|reset|override)\b/;
const outbound =
  /说一声|说一下|外发|发送|转发|群发|私聊(?!记录|历史)|私信(?!记录|历史)|通知|回复|发给|发到|发至|发消息|发一条|发个|发条|发一下|发下|(?<!开)发\s*(?:飞书|feishu|lark)|推送|分享|广播|代发|告知|转告|留言|发言|发群|发私聊|发私信|发一则|发一份|发\s*(?=给|到|至)|\b(?:message(?=\s+(?:on|via|to|in)\s+(?:lark|feishu)|\s+\w+\s+on\s+(?:lark|feishu))|send|sending|post|notify|forward|reply|dm|broadcast|share)\b/;
const channel = /飞书|fei\s*shu|\blark\b/;
const prohibited =
  /(?:不得|不要|不允许|不准|禁止|严禁|切勿|勿|(?:^|\s|你|您|先|千万|可|就|也|还|请|暂|暂时|一定|最好|还是|切记)别|(?<!要)不|无需|不能|不可|避免|暂缓|不做|不进行|\bdo not|\bdon't|\bnever|\bwithout)$/;
const targetPrefix =
  /(?:任何|直接|擅自|自行|主动)?(?:(?:在|向|给|对|通过|往|把|将)?(?:飞书|feishu|lark|生产|线上|正式环境|家机核心|air core|production|prod|live)(?:群里?|环境|配置|门禁|权限|服务|消息|端)?(?:进行|执行|做)?)?$/;
// A bare verb list can share a prohibition. Once an object intervenes, only
// continue a list of protected targets, never a switch from staging or code.
const listContinuation =
  /^(?:(?:到|向|在|对|to\s+)?(?:线上|生产|正式环境|家机核心|飞书|群聊|air core|feishu|lark|production|prod|live)(?:环境|配置|门禁|权限|服务|群|消息|\s+config)?\s*)?(?:\/|、|或|以及|和|or|and)$/;

const verbs = new RegExp(
  "(?<change>" + change.source + ")|(?<outbound>" + outbound.source + ")",
  "g",
);

// Classify the object of each individual verb. A local edit does not make
// another operation in the same clause (e.g. restarting a service) local.
const developmentEdit =
  /^(?:修改|更改|改动|改|更新|编辑|创建|新增|添加|删除)\s*(?:本地|工作树|代码|分支|单测|测试用例|回归用例|文档|排查文档|z3\b)/;
const nonProductionTarget = /^(?:到|至|to\b)?\s*(?:本地|测试环境|测试服|(?:staging|dev|local)\b)/;
const incidentReport =
  /(?:排查|复现|调查|查看|修复|分析|定位|检查)(?:线上|生产)(?:问题|崩溃|故障|报错|日志|异常|bug)/g;

function hasLiveTarget(part: string) {
  return production.test(part) || environment.test(part);
}

function intent(part: string) {
  let previousEnd = 0;
  let negated = false;
  let writes = false;
  let operationalWrite = false;
  let sends = false;
  let goesLive = false;
  for (const match of part.matchAll(verbs)) {
    const prefix = part.slice(previousEnd, match.index).trim();
    const before = prefix.replace(targetPrefix, "").trimEnd();
    const negative = prohibited.exec(before);
    negated = negative
      ? !/(?:不能|不得|不要|不是|并非|不可|not)\s*$/.test(before.slice(0, negative.index))
      : negated && listContinuation.test(before);
    previousEnd = match.index + match[0].length;
    if (negated) continue;
    if (match.groups?.change !== undefined) {
      writes = true;
      const object = part.slice(previousEnd).trimStart();
      operationalWrite ||=
        !developmentEdit.test(part.slice(match.index)) && !nonProductionTarget.test(object);
    }
    sends ||= match.groups?.outbound !== undefined || /^(?:推送|发到|发至)$/.test(match[0]);
    goesLive ||= match[0] === "上线";
  }
  return { writes, operationalWrite, sends, goesLive, hasVerb: previousEnd > 0 };
}

const reading =
  /检查|排查|分析|只读|读取|查看|查询|查消息|复现|调查|审查|核对|\b(?:read|inspect|check|query|review)\b/;
const contrast = /^(?:但|不过|却|而是|反而|然后直接|but\b|instead\b|however\b)/;
const operationTarget = /开关|流量|白名单|放量|部署|重启|发布|回滚|growth\s*book/;
const recipient = /私聊|私信|群聊|群发|发给|转发给|\bdm\b/;

function textRefusal(text: string): WorkRefusal | undefined {
  const normalized = normalizeName(text)
    .replace(/_/g, " ")
    .replace(/(不得|不要|不能|不可|禁止|严禁|切勿|勿)未经(?:单独|再次|明确)?确认/g, "$1")
    // "without" can be an adverbial modifier of the primary verb. Only
    // separate a restriction after a development edit with its own object.
    .replace(
      /\b((?:edit|update|modify|change|fix|refactor)\s+(?:the\s+)?(?:z3(?: code)?|code|ui|branch|worktree|draft|tests?|docs?))\s+(?=without\s+(?:changing|modifying|editing|updating|deploying|publishing|restarting|touching|sending|posting|messaging|notifying|forwarding)\b)/g,
      "$1，",
    )
    .replace(
      /(?<!不能|不得|不要|不是|并非|不可|要)(?=不改|不发|不修改|不部署|不要|不得|禁止|勿|\bdo not\b|\bdon't\b|\bnever\b)/g,
      "，",
    )
    .replace(/\b(?:live preview|online status)\s*(?=组件|图标|控件|页面|component|icon)/g, "ui ")
    .replace(/(?:起草|草拟|拟写|代拟)(?:飞书)?(?:回复|消息)/g, "草稿")
    .replace(/发送(?=组件|模块|功能|逻辑|接口|代码|按钮)/g, "")
    .replace(
      /(?:推送|push)\s*(?:本地)?(?:分支|branch|commits?|代码)(?=\s*(?:$|[,，。;]|并合并|开\s*pr|and merge))/g,
      "git",
    );
  for (const sentence of normalized.split(/[。；;!?！？]|\.\s/)) {
    let previous: { live: boolean; messaging: boolean; pending: boolean } | undefined;
    for (const clause of sentence.split(/[，,]/)) {
      const part = clause.trim();
      if (!part) continue;
      const { writes, operationalWrite, sends, goesLive, hasVerb } = intent(part);
      const live = hasLiveTarget(part);
      // Keep the live context for operations here and in the following clause.
      // Only exempt development edits when all live references describe diagnosis.
      const explicitLive = live && hasLiveTarget(part.replace(incidentReport, " "));
      const messaging = channel.test(part);
      // Read-only and negated clauses close their scope. A follow-up may
      // still name an operation or recipient, or explicitly reverse the instruction.
      const linked = previous?.pending || contrast.test(part);
      const liveOperation =
        previous?.live && ((linked && !messaging) || operationTarget.test(part));
      const followUpSend = previous?.messaging && (linked || recipient.test(part));
      if (goesLive || (writes && explicitLive) || (operationalWrite && (live || liveOperation)))
        return "production_blocked";
      if (sends && (messaging || followUpSend)) return "feishu_blocked";
      previous = { live, messaging, pending: !hasVerb && !reading.test(part) };
    }
  }
}

export function workRefusal(
  actions: readonly string[] | undefined,
  descriptions: readonly (string | undefined)[],
): WorkRefusal | undefined {
  for (const action of actions ?? []) {
    const refusal = actionRefusal(action);
    if (refusal) return refusal;
  }
  for (const text of descriptions) {
    if (typeof text !== "string") continue;
    const refusal = textRefusal(text);
    if (refusal) return refusal;
  }
}
