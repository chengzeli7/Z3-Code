import * as Schema from "effect/Schema";
import { workRefusal } from "./workPolicy.ts";

export type Proposal =
  | "ignore"
  | "investigate"
  | "review_assignment"
  | "check_requirement"
  | "check_package"
  | "needs_owner";

export const Topic = Schema.Struct({
  chatId: Schema.String,
  topicKey: Schema.String,
  chatType: Schema.String,
  kind: Schema.String,
  latestMessageId: Schema.String,
  messageVersion: Schema.Number,
  messages: Schema.Array(
    Schema.Struct({
      messageId: Schema.String,
      chatId: Schema.optional(Schema.String),
      chatType: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
      content: Schema.String,
    }),
  ),
});

export const LinearChange = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  changeKind: Schema.String,
  state: Schema.String,
});

export interface Signal {
  readonly source: "linear" | "feishu";
  readonly identity: string;
  readonly revision: number;
  readonly issue: string | null;
  readonly proposal: Proposal;
  readonly module?: string | undefined;
}

// Only the configured Android team's identifiers are eligible. Strip URLs
// before scanning prose so slugs, query strings and other hosts cannot link.
function issueOf(text: string) {
  const issues = new Set<string>();
  const prose = text.replace(/https?:\/\/[^\s<>，。！？、）)\]]+/gi, (url) => {
    const key = /^https:\/\/linear\.app\/kaon-ai\/issue\/(APP-[1-9]\d{0,8})(?=[/?#]|$)/i.exec(
      url.replace(/[.,]+$/, ""),
    )?.[1];
    if (key) issues.add(key.toUpperCase());
    return " ";
  });
  for (const [key] of prose.matchAll(/(?<![\w-])APP-[1-9]\d{0,8}(?![\w-])/gi)) {
    issues.add(key.toUpperCase());
  }
  return { prose, issue: issues.size === 1 ? [...issues][0]! : null, ambiguous: issues.size > 1 };
}

function moduleOf(text: string) {
  const matches = text.match(
    /Story\s*Paths?|剧情路径|生图|动态开场|深链|登录|支付|消息列表|聊天页|翻译|\b(?:Mur|Persona|Bot Gallery)\b/gi,
  );
  const modules = new Set(
    matches?.map((m) =>
      m
        .replace(/\s/g, "")
        .toLowerCase()
        .replace(/^(storypaths?|剧情路径)$/, "storypath"),
    ),
  );
  return modules.size === 1 ? [...modules][0] : undefined;
}

// Chat requests often omit the channel name and put the object before the verb.
// These signals only escalate to human review. They never authorize an action.
const outbound =
  /发送|发消息|发给|发到|发群|群发|转发|通知|回复|私聊|私信|告知|转告|留言|同步给|\b(?:send|reply|notify|publish|forward)\b/i;
const operational =
  /生产|线上|发布|发版|上线|回滚|部署|重启|待办|\b(?:production|deploy|rollback|transition|close|reopen|todo)\b/i;
const trackerTarget = /状态|工单|linear|\b(?:status|issue|ticket)\b/i;
const trackerWrite =
  /改|更新|切换|流转|关闭|关掉|新建|创建|移到|设为|标记|删除|分配|指派|\b(?:update|change|move|set|create|assign|delete)\b/i;

function classify(text: string): Proposal {
  if (
    workRefusal([], [text]) ||
    /[?？]/.test(text) ||
    outbound.test(text) ||
    operational.test(text) ||
    (trackerTarget.test(text) && trackerWrite.test(text))
  )
    return "needs_owner";
  if (/需求不符|不符合需求|需求变更|与需求不一致/i.test(text)) return "check_requirement";
  if (/已出包|打包完成|测试包已好|package ready/i.test(text)) return "check_package";
  if (/闪退|崩溃|异常|不显示|失败|故障|卡死|\b(?:bug|crash)\b/i.test(text)) return "investigate";
  return "needs_owner";
}

// Match the latest source message only. Never recover a key from a past
// message, a cluster hint, a different chat or a draft.
export function feishuSignal(topic: typeof Topic.Type): Signal | undefined {
  const message = topic.messages.find((m) => m.messageId === topic.latestMessageId);
  if (
    !message ||
    !topic.chatId ||
    !topic.topicKey ||
    !topic.latestMessageId ||
    !Number.isSafeInteger(topic.messageVersion) ||
    topic.messageVersion < 1 ||
    (message.chatId && message.chatId !== topic.chatId) ||
    (message.chatType && message.chatType !== topic.chatType) ||
    (message.kind && message.kind !== topic.kind) ||
    (topic.kind === "p2p_dm"
      ? topic.chatType !== "p2p"
      : topic.kind !== "at_me" || topic.chatType !== "group")
  )
    return;

  const { prose, issue, ambiguous } = issueOf(message.content);
  const privateChat = topic.kind === "p2p_dm";
  return {
    source: "feishu",
    identity: JSON.stringify([topic.chatId, topic.topicKey]),
    revision: topic.messageVersion,
    issue: privateChat ? null : issue,
    proposal: privateChat || ambiguous ? "needs_owner" : classify(prose),
    module: privateChat || ambiguous || issue ? undefined : moduleOf(prose),
  };
}

export function linearSignal(
  change: typeof LinearChange.Type,
  checkedAtIso: string,
): Signal | undefined {
  const issue = change.key.trim().toUpperCase();
  const revision = Date.parse(checkedAtIso);
  if (!/^APP-[1-9]\d{0,8}$/.test(issue) || !Number.isFinite(revision)) return;
  const terminal = /^(done|completed|released|closed|cancell?ed|duplicate|won'?t fix)$/i.test(
    change.state.trim(),
  );
  return {
    source: "linear",
    identity: issue,
    revision,
    issue,
    proposal: terminal
      ? "ignore"
      : change.changeKind === "high_priority_bug"
        ? "investigate"
        : change.changeKind === "new_assigned"
          ? "review_assignment"
          : "needs_owner",
    module: moduleOf(change.title),
  };
}

interface Suggestion {
  readonly issue: string | null;
  readonly sources: Set<Signal["source"]>;
  readonly proposals: Set<Proposal>;
  readonly hints: string[];
}

// A snapshot projection, never a delivery ledger. A single suggestion can
// carry several independent checks. Owner decisions always stay separate.
export function triage(signals: readonly Signal[]) {
  const latest = new Map<string, Signal>();
  for (const signal of signals) {
    const key = JSON.stringify([signal.source, signal.identity]);
    const prior = latest.get(key);
    if (!prior || signal.revision > prior.revision) latest.set(key, signal);
  }
  const active = [...latest.values()].filter((s) => s.proposal !== "ignore");
  const suggestions: Suggestion[] = [];
  const grouped = new Map<string, Suggestion>();
  for (const signal of active) {
    const { issue, proposal, source } = signal;
    const groupKey = proposal === "needs_owner" ? null : issue;
    const prior = groupKey && grouped.get(groupKey);
    if (prior) {
      prior.sources.add(source);
      prior.proposals.add(proposal);
      continue;
    }
    const hints =
      source === "feishu" && signal.module
        ? active
            .flatMap((s) =>
              s.source === "linear" && s.module === signal.module && s.issue ? [s.issue] : [],
            )
            .sort()
        : [];
    const suggestion = { issue, sources: new Set([source]), proposals: new Set([proposal]), hints };
    suggestions.push(suggestion);
    if (groupKey) grouped.set(groupKey, suggestion);
  }
  return {
    repeated: signals.length - latest.size,
    ignored: latest.size - active.length,
    folded: active.length - suggestions.length,
    suggestions: suggestions.map(({ sources, proposals, ...item }) => ({
      ...item,
      sources: [...sources].sort(),
      proposals: [...proposals].sort(),
    })),
  };
}
