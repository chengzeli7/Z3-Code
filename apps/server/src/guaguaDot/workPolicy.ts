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
    /^(?:read|list|inspect|query|get|search)_(?:feishu|lark)_(?:group_|private_)?(?:chat|messages?|history|contacts?)$/.test(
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
      /(?:^|_)(?:dm|share|announce|ping|chat)(?:_|$)/.test(name))
  )
    return "feishu_blocked";
}

// Scope a prohibition to a verb or an enumerated verb list. Do not drop whole
// clauses: a later affirmative instruction must still be screened.
const change =
  /修改|更改|改动|改|调整|调到|调至|变更|更新|设置|写入|部署|发布|上线(?!问题|流程|前|后|时间|计划|方案|检查|文档|测试)|放量|切换|打开|开启|关闭|删除|回滚|重启|推送|推到|推至|启用|停用|新增|添加|创建|灰度|全量|切量|下线|覆盖|切到|切至|替换|移除|编辑|更换|放开|调高|调低|扩容|缩容|清空|发版|发到|发至|\b(?:deploy|deploying|modify|modifying|update|set|change|changing|delete|enable|disable|restart|restarting|release|rollout|publish|publishing|push|write|edit|rollback|toggle|patch|apply|promote|switch|create|remove|reset|override)\b/;
const outbound =
  /说一声|说一下|外发|发送|转发|群发|私聊(?!记录|历史)|私信(?!记录|历史)|通知|回复|发给|发到|发至|发消息|发一条|发个|发条|发一下|发下|(?<!开)发\s*(?:飞书|feishu|lark)|推送|分享|广播|代发|告知|转告|留言|发言|发群|发私聊|发私信|发一则|发一份|发\s*(?=给|到|至)|\b(?:message(?=\s+(?:on|via|to|in)\s+(?:lark|feishu)|\s+\w+\s+on\s+(?:lark|feishu))|send|sending|post|notify|forward|reply|dm|broadcast|share)\b/;
const channel = /飞书|fei\s*shu|\blark\b/;
const prohibited =
  /(?:不得|不要|不允许|不准|禁止|严禁|切勿|勿|(?<!分)别|不|无需|不能|不可|避免|暂缓|不做|不进行|未经(?:单独|再次|明确)?确认(?:不得|不能|不可|勿)|\bdo not|\bdon't|\bnever|\bwithout)\s*$/;
const targetPrefix =
  /(?:任何|直接|擅自|自行|主动)?(?:(?:在|向|给|对|通过|往|把|将)?(?:飞书|feishu|lark|生产|线上|正式环境|家机核心|air core|production|prod|live)(?:群里?|环境|配置|门禁|权限|服务|消息|端)?(?:进行|执行|做)?)?\s*$/;
const listSeparator = /(?:\/|、|或|以及|和|\bor\b|\band\b)\s*$/;

const verbs = new RegExp(
  "(?<change>" + change.source + ")|(?<outbound>" + outbound.source + ")",
  "g",
);

function intent(part: string) {
  let previousEnd = 0;
  let negated = false;
  let writes = false;
  let sends = false;
  let goesLive = false;
  for (const match of part.matchAll(verbs)) {
    const prefix = part.slice(previousEnd, match.index).trimEnd();
    const before = prefix.replace(targetPrefix, "").trimEnd();
    const negative = prohibited.exec(before);
    negated = negative
      ? !/(?:不能|不得|不要|不是|并非|不可|not)\s*$/.test(before.slice(0, negative.index))
      : negated && listSeparator.test(before);
    previousEnd = match.index + match[0].length;
    if (negated) continue;
    writes ||= match.groups?.change !== undefined;
    sends ||= match.groups?.outbound !== undefined || /^(?:推送|发到|发至)$/.test(match[0]);
    goesLive ||= match[0] === "上线";
  }
  return { writes, sends, goesLive };
}

function textRefusal(text: string): WorkRefusal | undefined {
  const normalized = normalizeName(text)
    .replace(/_/g, " ")
    // Separate development operations and draft wording from outbound instructions.
    .replace(/(?:修改|改动|改|更新)(?=本地代码|本地测试)/g, "")
    .replace(/勿未经(?:单独|再次|明确)?确认/g, "勿")
    .replace(/(?:起草|草拟|拟写|代拟)(?:飞书)?(?:回复|消息)/g, "草稿")
    .replace(/发送(?=组件|模块|功能|逻辑|接口|代码|按钮)/g, "")
    .replace(
      /(?:推送|push)\s*(?:本地)?(?:分支|branch|commits?|代码)(?=\s*(?:$|[,。;]|并合并|and merge))/g,
      "git",
    )
    .replace(/(?<=z3|代码|测试|分支|pr|工作树)\s*(?=不改|禁止|不得|勿|不要)/g, "，")
    .replace(
      /(?=\bwithout\s+(?:changing|deploying|modifying|sending|publishing)\b|[(](?:禁止|不得|勿|不要|不改))/g,
      "，",
    );
  for (const sentence of normalized.split(/[。；;!?！？]|\.\s/)) {
    let previousProduction = false;
    let previousFeishu = false;
    for (const part of sentence.split(/[，,]/)) {
      const { writes, sends, goesLive } = intent(part);
      const live = production.test(part) || environment.test(part);
      const messaging = channel.test(part);
      // A comma can separate a target from its verb. Do not carry the target
      // into a different development environment or into the next sentence.
      const local = /本地|测试环境|分支|代码|工作树|\b(?:staging|dev|local|z3|pr|branch)\b/.test(
        part,
      );
      if (goesLive || (writes && (live || (previousProduction && !local && !messaging))))
        return "production_blocked";
      if (sends && (messaging || (previousFeishu && !local))) return "feishu_blocked";
      previousProduction =
        live &&
        /(?:生产|线上|正式环境|环境|配置|权限|服务|流量|开关|growth\s*book|production|prod|live|air core)\s*$/.test(
          part,
        );
      previousFeishu = messaging;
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
