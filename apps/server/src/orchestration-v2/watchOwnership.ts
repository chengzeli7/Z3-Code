import * as Context from "effect/Context";

// Only workspace preparation may claim a checkout. Ordinary metadata edits,
// child threads and new checkouts must not retire another thread's watches.
export const WatchCheckoutClaim = Context.Reference<string | undefined>(
  "t3/orchestration-v2/WatchCheckoutClaim",
  { defaultValue: () => undefined },
);
