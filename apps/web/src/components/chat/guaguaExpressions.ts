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
  const summary = text.trimStart().slice(0, 360).split("```", 1)[0]!.replace(/[*#`]/g, "");
  const clauses = summary.split(/[，。！？；,!?;\n]+/).map((part) => part.trim());
  // A stop instruction wins over a successful check. For other outcomes, use
  // the latest clause so a recovery can supersede an earlier failure.
  let outcome: GuaguaExpression = "headphones";
  for (const clause of clauses) {
    if (!clause || /^(?:如果|假如|一旦|若|假设|比如)/.test(clause)) continue;
    const cue = clause.replace(
      /(?:没有|没再|没|并未|无|未|不会|不再|无需)(?:再|出现|发生|遇到|任何)?(?:报错|失败|阻塞|卡点|高危|警告|拦截|挂了|暂停|合并|恢复)/g,
      "",
    );
    if (
      /⚠|警告|注意风险|风险提醒|高危|先别|拦截|暂停|叫停|撤回|撤掉|撤了|(?:^|先|快)撤$|已(?:中断|取消)|^(?:warning|stopped|cancelled)\b/i.test(
        cue,
      )
    ) {
      return "arms";
    }
    if (
      /❌|出错|^错误|认锅|这(?:个)?锅我(?:背|来|认)|卡点|卡住|挂了|失败|报错|阻塞|受阻|(?:未|没|没有|不能)(?:能|有)?(?:通过|搞定|完成)|无法继续|^(?:error|blocked|failed)\b/i.test(
        cue,
      )
    ) {
      outcome = "blush";
    } else if (
      /✅|报喜|搞定|稳了|恢复了|已(?:完成|修复|收口|合入|恢复)|任务完成|(?:已(?:经)?|刚刚?)合并|合并(?:了|成功|完成|进|到|$)|通过(?:验收|了|啦|[.！]|$)|(?:测试|验证|验收|检查|CI)(?:全部|已)?通过|^(?:done|completed|tests passed)\b/i.test(
        cue,
      ) &&
      !/(?:准备|计划|打算|等待|需要|可以|尚未|待|不要|暂不|不建议|再)(?:合并|通过|搞定)/.test(cue)
    ) {
      outcome = "wink";
    }
  }
  return outcome;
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
  let answered = false;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.kind !== "message" && row.kind !== "html-render") continue;
    if (row.kind === "message" && row.message.role === "user") {
      answered = true;
      last = undefined;
      continue;
    }
    const runId = row.kind === "message" ? row.message.runId : row.runId;
    if (last?.message.runId !== runId) last = undefined;
    if (row.kind === "message") {
      if (row.message.role !== "assistant") continue;
      last ??= row;
    }
    if (!row.showAssistantAvatar) continue;
    const latest = current && (!latestRun || latestRun.runId === runId);
    // A message sent while the reply streams lands below it. The reply stays live until it ends,
    // then its own outcome shows even though the turn works on.
    const live = latest && (!answered || last?.message.streaming === true);
    const saved = latest ? undefined : previous.get(row.id);
    const status = (live ? latestRun?.status : undefined) ?? last?.projectedItem?.item.status;
    const avatar =
      saved ??
      src(
        live && approval
          ? "arms"
          : replyExpression(last?.message.text ?? "", status, live && last?.message.streaming),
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
