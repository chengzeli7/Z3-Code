import type { OrchestrationV2RunStatus, OrchestrationV2TurnItemStatus } from "@t3tools/contracts";
import { useState } from "react";
import {
  guaguaAvatarPresetMeta,
  useGuaguaAvatarStore,
  type GuaguaExpression,
} from "~/guaguaAvatarStore";
import { resolveStaticAvatarImageSrc } from "./chatAvatar.logic";
import type { MessagesTimelineRow, TimelineLatestRun } from "./MessagesTimeline.logic";

type Status = OrchestrationV2RunStatus | OrchestrationV2TurnItemStatus;

// A completed provider turn can be an ordinary answer. Only explicit outcomes
// in the opening summary change its expression.
export function replyExpression(text: string, status?: Status, working = false): GuaguaExpression {
  if (status === "failed") return "blush";
  if (status === "cancelled" || status === "interrupted" || status === "rolled_back") return "arms";
  if (status === "waiting") return "blush";
  if (
    working ||
    status === "running" ||
    status === "pending" ||
    status === "starting" ||
    status === "preparing" ||
    status === "queued"
  )
    return "coffee";
  const summary = text.trimStart().slice(0, 120).split("\n")[0]!.replace(/[*#`]/g, "");
  if (
    /^(?:⚠|警告|风险提醒|高危|已(?:拦截|叫停|撤回|中断|取消)|warning\b|stopped\b|cancelled\b)/i.test(
      summary,
    )
  )
    return "arms";
  if (
    /^(?:❌|出错|错误|阻塞|失败|未通过|无法继续|error\b|blocked\b|failed\b)|(?:任务|执行|构建|测试|验收|验证)(?:失败|出错|未通过|受阻)/i.test(
      summary,
    )
  )
    return "blush";
  if (
    /^(?:✅|已(?:完成|通过验收|修复|收口|合入)|done\b|completed\b|tests passed\b)|(?:任务已?完成|(?:验收|测试|验证)(?:全部|已)?通过)/i.test(
      summary,
    )
  )
    return "wink";
  return "headphones";
}

type Reply = Extract<MessagesTimelineRow, { kind: "message" }>;

export function useGuaguaExpressions(
  identity: string,
  rows: MessagesTimelineRow[],
  enabled: boolean,
  latestRun: TimelineLatestRun | null,
  approval: boolean,
) {
  const preset = useGuaguaAvatarStore((state) => (enabled ? state.preset : null));
  const custom = useGuaguaAvatarStore((state) => (enabled ? state.customImage : null));
  // Keep snapshots outside virtualized rows. A custom image's shared Blob URL
  // can be revoked on selection change, so retain its original source instead.
  const [history, setHistory] = useState(() => ({ identity, images: new Map<string, string>() }));
  if (!preset) return { rows, waitSrc: undefined };
  const previous = history.identity === identity ? history.images : new Map<string, string>();
  let changed: Map<string, string> | undefined;
  const src = (expression: GuaguaExpression) =>
    custom ??
    resolveStaticAvatarImageSrc(
      guaguaAvatarPresetMeta(preset === "xiaomi-dynamic" ? `xiaomi-${expression}` : preset).src,
    );

  const output = rows.slice();
  // A turn may contain several assistant messages but only its first row
  // owns the avatar. Use the final message before the next user/steer.
  let last: Reply | undefined;
  let current = true;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.kind !== "message") continue;
    if (row.message.role === "user") {
      current = false;
      last = undefined;
      continue;
    }
    if (row.message.role !== "assistant") continue;
    if (!last || last.message.runId !== row.message.runId) last = row;
    if (!row.showAssistantAvatar) continue;
    const live = current && (!latestRun || latestRun.runId === row.message.runId);
    const saved = live ? undefined : previous.get(row.id);
    const status = (live ? latestRun?.status : undefined) ?? last.projectedItem?.item.status;
    const avatar =
      saved ??
      src(
        live && approval
          ? "arms"
          : replyExpression(last.message.text, status, live && last.message.streaming),
      );
    if (previous.get(row.id) !== avatar) {
      if (!changed) changed = new Map(previous);
      changed.set(row.id, avatar);
    }
    output[index] = { ...row, guaguaAvatarSrc: avatar };
    current = false;
    last = undefined;
  }
  if (changed || history.identity !== identity) {
    setHistory({ identity, images: changed ?? previous });
  }
  const wait = approval ? "arms" : replyExpression("", latestRun?.status, true);
  return { rows: output, waitSrc: src(wait) };
}
