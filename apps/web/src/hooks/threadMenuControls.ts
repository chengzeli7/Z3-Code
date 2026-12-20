import type { ScopedThreadRef } from "@t3tools/contracts";
import { isGuaguaManagerThread } from "@t3tools/shared/guaguaManagerThread";
import { isThreadMuted, resolveThreadMuteOptions, setThreadMuted } from "../threadMuteStore";

export function threadMenuControls(
  ref: ScopedThreadRef,
  context: Parameters<typeof resolveThreadMuteOptions>[0],
  configLoaded: boolean,
) {
  const options = resolveThreadMuteOptions(context);
  return {
    canRegenerateTitle:
      configLoaded && !isGuaguaManagerThread({ ...context, project: context.project }),
    isMuted: isThreadMuted(ref, options),
    isScheduledTaskThread: options.originScheduledTaskId !== undefined,
    changeMute: (action: "mute" | "unmute") => setThreadMuted(ref, action === "mute", options),
  };
}
