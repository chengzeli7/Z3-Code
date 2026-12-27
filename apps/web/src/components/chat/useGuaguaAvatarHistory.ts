import { useState } from "react";
import { guaguaAvatarPresetMeta, useGuaguaAvatarStore } from "~/guaguaAvatarStore";
import { resolveStaticAvatarImageSrc } from "./chatAvatar.logic";
import type { MessagesTimelineRow, TimelineLatestRun } from "./MessagesTimeline.logic";

export function useGuaguaAvatarHistory(
  identity: string,
  rows: MessagesTimelineRow[],
  enabled: boolean,
  latestRun: TimelineLatestRun | null,
) {
  const preset = useGuaguaAvatarStore((state) => (enabled ? state.preset : null));
  const custom = useGuaguaAvatarStore((state) => (enabled ? state.customImage : null));
  // Keep snapshots outside virtualized rows. A custom image's shared Blob URL
  // can be revoked on selection change, so retain its original source instead.
  const [history, setHistory] = useState(() => ({ identity, images: new Map<string, string>() }));
  if (!preset) return { rows, waitSrc: undefined };
  const previous = history.identity === identity ? history.images : new Map<string, string>();
  let changed: Map<string, string> | undefined;
  const src = custom ?? resolveStaticAvatarImageSrc(guaguaAvatarPresetMeta(preset).src);
  const output = rows.slice();
  let current = true;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.kind !== "message" || row.message.role !== "assistant" || !row.showAssistantAvatar)
      continue;
    const latest = current && (!latestRun || latestRun.runId === row.message.runId);
    const avatar = latest ? src : (previous.get(row.id) ?? src);
    if (previous.get(row.id) !== avatar) {
      if (!changed) changed = new Map(previous);
      changed.set(row.id, avatar);
    }
    output[index] = { ...row, guaguaAvatarSrc: avatar };
    current = false;
  }
  if (changed || history.identity !== identity) {
    setHistory({ identity, images: changed ?? previous });
  }
  return { rows: output, waitSrc: src };
}
