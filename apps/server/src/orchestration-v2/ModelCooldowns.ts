import * as Context from "effect/Context";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts";
import {
  classifyProviderFailure,
  type ClassifyProviderFailureInput,
} from "./RuntimeRecoveryClassifier.ts";

export type FallbackReason = "quota" | "billing" | "unavailable";

export function fallbackReason(
  input: ClassifyProviderFailureInput,
  retriesExhausted: boolean,
): FallbackReason | null {
  const { failure } = input;
  if (failure.code?.toLowerCase() === "short_window_rate_limit") return null;
  if (
    failure.class === "validation_error" ||
    /^(?:(?:HTTP_|API_ERROR_)?400|CANCELLED|CANCELED|SAFETY|REFUSAL|POLICY_VIOLATION)$/i.test(
      failure.code ?? "",
    )
  )
    return null;
  // Adapter retryability governs replay on this adapter, not eligibility on another.
  const { reason } = classifyProviderFailure({
    ...input,
    failure: { ...failure, retryable: null },
  });
  if (reason === "insufficient_balance_or_billing") return "billing";
  if (reason === "quota_exhausted_defer_to_scheduler") return "quota";
  if (/429|rate.limit|too many requests/i.test(`${failure.code} ${failure.message}`)) return null;
  if (reason === "short_window_rate_limit") return null;
  if (
    retriesExhausted &&
    (reason === "transport_stream_interrupted" || reason === "transient_upstream_error")
  )
    return "unavailable";
  return null;
}

const shortCooldown = 5 * 60_000;

type Entry = { until: number; reason: FallbackReason; resetAt: string | null; probe?: symbol };

/** All reads and claims run synchronously in the server event loop. */
export class ModelCooldowns {
  private readonly entries = new Map<string, Entry>();

  snapshot(now: number) {
    const result = new Map<string, number>();
    for (const [key, entry] of this.entries) {
      if (entry.until > now) result.set(key, entry.until);
    }
    return result;
  }

  record(
    key: string,
    reason: FallbackReason | null,
    resetAt: OrchestrationV2ProviderFailure["resetAt"],
    now: number,
  ) {
    if (!reason) return;
    const reset = resetAt ? Date.parse(resetAt) : NaN;
    const until = reset > now ? reset : now + shortCooldown;
    const previous = this.entries.get(key);
    if (previous && !previous.probe && previous.until > until) return;
    this.entries.set(key, { until, reason, resetAt: reset > now ? (resetAt ?? null) : null });
  }

  claim(key: string, now: number) {
    const entry = this.entries.get(key);
    if (!entry)
      return {
        allowed: true as const,
        probe: false,
        release: () => {},
        finish: (_success: boolean, _at: number) => {},
      };
    if (entry.until > now)
      return { allowed: false as const, reason: entry.reason, resetAt: entry.resetAt };
    const probe = Symbol();
    this.entries.set(key, { ...entry, probe, until: now + shortCooldown });
    return {
      allowed: true as const,
      probe: true,
      release: () => {
        if (this.entries.get(key)?.probe === probe) this.entries.set(key, entry);
      },
      finish: (success: boolean, at: number) => {
        if (this.entries.get(key)?.probe !== probe) return;
        if (success) this.entries.delete(key);
        else
          this.entries.set(key, { reason: entry.reason, resetAt: null, until: at + shortCooldown });
      },
    };
  }
}

export const modelCooldowns = new ModelCooldowns();

export class RuntimeModelCooldowns extends Context.Reference<ModelCooldowns>(
  "t3/orchestration-v2/RuntimeModelCooldowns",
  { defaultValue: () => modelCooldowns },
) {}
