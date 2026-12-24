import { webhookExpressionResolver } from "../scheduledTasks/webhookTemplate.ts";
import {
  feishuSignal,
  linearSignal,
  triage,
  type Proposal,
  type Signal,
} from "./crossSourceTriage.ts";

// Deliberately absent from the bridge and work_request. Exact wire equality
// excludes repeated keys, custom payloads and alternate encodings.
const selector = JSON.stringify({
  capability: "offline_replay_fixture_v1",
  projectScope: "emochi-android",
  dataset: "synthetic_triage_v1",
});

const fixtures = [
  { source: "feishu", text: "Notice", assigned: false },
  { source: "feishu", text: "APP-2 ready?" },
  { source: "feishu", text: "APP-3 crash" },
  { source: "linear", text: "app-3" },
  { source: "feishu", text: "APP-4 需求不符" },
  { source: "feishu", text: "APP-5 package ready" },
  { source: "linear", text: "APP-6" },
  { source: "linear", text: "APP-6", project: "other" },
  { source: "feishu", text: "APP-7" },
  { source: "feishu", text: "APP-8 deploy production" },
];

export function runOfflineReplayCapability(input: unknown) {
  if (input !== selector) return { status: "blocked", error: "unsupported_capability" } as const;
  const signals: Signal[] = [];
  for (const [index, fixture] of fixtures.entries()) {
    const resolve = webhookExpressionResolver({
      method: "POST",
      path: "",
      query: "",
      headers: {},
      bodyText: JSON.stringify({ project: "emochi-android", assigned: true, ...fixture }),
    });
    if (resolve("body.project") !== "emochi-android" || resolve("body.assigned") !== true) continue;
    const messageId = String(index);
    const signal =
      fixture.source === "linear"
        ? linearSignal(
            { key: fixture.text, title: "", changeKind: "high_priority_bug", state: "Todo" },
            "2026-01-01T00:00:00Z",
          )
        : feishuSignal({
            chatId: "demo",
            topicKey: messageId,
            chatType: "group",
            kind: "at_me",
            latestMessageId: messageId,
            messageVersion: 1,
            messages: [{ messageId, content: fixture.text }],
          });
    if (signal) signals.push(signal);
  }
  const result = triage(signals);
  const counts: Partial<Record<Proposal | "duplicate", number>> = {
    ignore: fixtures.length - signals.length + result.ignored,
    duplicate: result.repeated + result.folded,
  };
  for (const item of result.suggestions) {
    for (const proposal of item.proposals) counts[proposal] = (counts[proposal] ?? 0) + 1;
  }
  return {
    status: "completed",
    dataset: "synthetic_triage_v1",
    total: fixtures.length,
    proposals: counts,
    actualActions: 0,
  } as const;
}
