import { minuteTick } from "@t3tools/client-runtime/clock";
import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => {};
const disabledSnapshot = () => "";

export function useNowMinute(enabled = true): string {
  return useSyncExternalStore(
    enabled ? minuteTick.subscribe : noopSubscribe,
    enabled ? minuteTick.getSnapshot : disabledSnapshot,
    enabled ? minuteTick.getSnapshot : disabledSnapshot,
  );
}
