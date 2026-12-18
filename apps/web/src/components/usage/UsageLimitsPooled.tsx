import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  CHATGPT_USAGE_URL,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
  resetCreditExpiries,
} from "@t3tools/shared/usageLimits";
import { T, Var, useGT, useMessages, plural, part } from "gt-react";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { AlertTriangleIcon, ExternalLinkIcon, GaugeIcon, InfoIcon, TicketIcon } from "lucide-react";
import {
  createContext,
  Fragment,
  type ReactNode,
  type RefObject,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { PaceIcon, ResetCreditDialog, usePaceMark, useResetCredit } from "./UsageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatDuration,
  formatResetsIn,
  resetCreditChoices,
  usageWindowLabel,
} from "@t3tools/shared/usageLimitsCopy";

type LimitPaletteId =
  | "codex"
  | "http-daily"
  | "http-weekly"
  | "antigravity-gemini"
  | "antigravity-claude-gpt"
  | "claude"
  | "opencode"
  | "pi"
  | "muse"
  | "cursor"
  | "grok"
  | "default";

const LIMIT_STRIPE_COLORS: Record<LimitPaletteId, string> = {
  codex: "#00c48c",
  "http-daily": "#f97316",
  "http-weekly": "#ea580c",
  "antigravity-gemini": "#60a5fa",
  "antigravity-claude-gpt": "#f43f5e",
  claude: "#ea580c",
  opencode: "#0ea5e9",
  pi: "#10b981",
  muse: "#3b82f6",
  cursor: "#8b5cf6",
  grok: "#94a3b8",
  default: "#0ea5e9",
};

function antigravityLimitPalette(
  window?: Pick<ServerProviderUsageWindow, "id" | "label">,
): LimitPaletteId {
  if (!window) return "antigravity-gemini";
  const id = window.id.trim().toLowerCase();
  const label = window.label.trim().toLowerCase();
  if (id === "3p" || id.startsWith("3p-") || label.includes("claude") || label.includes("gpt")) {
    return "antigravity-claude-gpt";
  }
  return "antigravity-gemini";
}

function poolLimitPalette(
  driver: LimitPool["driver"],
  window?: Pick<ServerProviderUsageWindow, "id" | "label">,
): LimitPaletteId {
  switch (driver) {
    case "codex":
      return "codex";
    case "antigravity":
      return antigravityLimitPalette(window);
    case "claudeAgent":
      return "claude";
    case "opencode":
      return "opencode";
    case "pi":
      return "pi";
    case "muse":
      return "muse";
    case "cursor":
      return "cursor";
    case "grok":
      return "grok";
    default:
      return "default";
  }
}

function httpQuotaPalette(
  window: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
): LimitPaletteId {
  if (
    window.kind === "weekly" ||
    /\bweek(?:ly)?\b|本周|每周|周度/i.test(`${window.id} ${window.label}`)
  ) {
    return "http-weekly";
  }
  return "http-daily";
}

const RESET_PILL_CLASS =
  "flex min-w-0 items-center overflow-hidden rounded-full bg-background/85 px-2 py-0.5 text-2xs leading-none font-medium whitespace-nowrap text-foreground shadow-xs ring-1 ring-border/60 backdrop-blur-xs tabular-nums dark:bg-background/75 dark:ring-foreground/15";

const ENERGY_TRACK_CLASS =
  "bg-muted/75 ring-1 ring-inset ring-border/50 dark:bg-foreground/5 dark:ring-foreground/8";

function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Account ${{ initials: accountInitials(email) }}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

function AccountAvatar({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function AccountName({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.displayName) return <span className={className}>{account.displayName}</span>;
  if (account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center", className)}>
        <AccountChip email={account.email} />
      </span>
    );
  }
  return (
    <span className={className}>
      {providerClients.get(account.driver)?.label ?? String(account.driver)}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 text-foreground tabular-nums">{children}</span>
    </div>
  );
}

function SegmentPopover({
  account,
  window,
  reset,
  now,
  redeem,
  onRedeem,
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, m, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true, m)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} />
          <span className="truncate">
            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
          </span>
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={gt`Toggle account email visibility`}
            revealTooltip={gt`Click to reveal email`}
            hideTooltip={gt`Click to hide email`}
            className="w-fit"
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? (
          <Row label={gt({ context: "subscription plan" })`Plan`}>{account.plan}</Row>
        ) : null}
        {where ? (
          <Row
            label={
              account.environments.length > 0
                ? gt`Signed in`
                : gt({ context: "signed in through a source" })`Via`
            }
          >
            {where}
          </Row>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row
          label={
            showUsed
              ? gt({ context: "consumed usage" })`Used`
              : gt({ context: "remaining usage" })`Left`
          }
        >
          {displayed}%
        </Row>
        {window.resetsAt ? (
          <Row label={gt({ context: "when the usage window resets" })`Resets`}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
            {resetsIn ? ` · ${resetsIn}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={gt`Even pace`}>
            {showUsed
              ? gt`${{ elapsed: usageLimitDisplayPercent(timeLeft, true) }}% used by now`
              : gt`${{ timeLeft }}% left by now`}
          </Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={gt({ context: "a reset credit restores part of the pool" })`Restores`}>
            {gt`+${{ percent: reset.restoresPercent }}% of pool`}
          </Row>
        ) : null}
      </div>
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busy || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busy ? gt`Using…` : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every segment on the page shares one popover, so hovering or clicking another
 * segment moves it instead of opening a second one. The payload is the segment
 * it currently describes.
 */
type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "now" | "onRedeem">;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  now,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly now: number;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the segment can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
      />
    </PopoverPopup>
  );
}

/**
 * The confirm is a sibling of the popover, not a child: dialogs stack under
 * popovers, and the popover closes as the confirm opens.
 */
function PoolSegment({
  account,
  ...props
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly refillPercent: number;
  readonly palette: LimitPaletteId;
  readonly customColor: string | null;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  return account.redeem ? (
    <RedeemableSegment account={account} redeemAt={account.redeem} {...props} />
  ) : (
    <SegmentTriggers account={account} redeem={null} {...props} />
  );
}

function RedeemableSegment({
  redeemAt,
  ...props
}: Omit<Parameters<typeof SegmentTriggers>[0], "redeem"> & {
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  const gt = useGT();
  return (
    <>
      <SegmentTriggers redeem={redeem} {...props} />
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {/* The popover closed before the confirm, so progress and the outcome need a home outside it. */}
      {redeem.busy || redeem.status ? (
        <span role="status" className="col-span-full text-xs text-muted-foreground">
          <AccountName account={props.account} className="font-medium text-foreground" />{" "}
          {redeem.busy ? gt`Using reset credit…` : redeem.status}
        </span>
      ) : null}
    </>
  );
}

function SegmentTriggers({
  account,
  window,
  reset,
  redeem,
  refillPercent,
  palette,
  customColor,
  now,
  index,
  showAccountName,
}: SegmentPayload & {
  readonly refillPercent: number;
  readonly palette: LimitPaletteId;
  readonly customColor: string | null;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const payload: SegmentPayload = { account, window, reset, redeem };
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const [segmentRef, paceMark] = usePaceMark(
    timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed),
  );
  const m = useMessages();
  const resetsIn = formatResetsIn(window, now, m);
  const refillIn = formatResetsIn(window, now, m, "refill");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const stripeColor = customColor ?? LIMIT_STRIPE_COLORS[palette];
  const gt = useGT();
  const name =
    account.displayName ?? (account.email ? accountInitials(account.email) : account.driver);
  const segmentLabel = [
    showUsed
      ? gt`${{ name }}: ${{ used: displayed }}% used`
      : gt`${{ name }}: ${{ remaining }}% left`,
    resetsIn,
    timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
    credits
      ? gt`${plural(
          { count: credits },
          {
            one: part`${{ count: credits }} reset credit banked`,
            other: part`${{ count: credits }} reset credits banked`,
          },
        )}`
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  const showRefillHatch = remaining < 100 && Boolean(reset) && refillPercent > 0;
  const hatchWidth = Math.min(100 - remaining, refillPercent);
  // A bare 45° gradient repeats every 5√2px, so some stripes rasterize thinner; a whole-pixel tile doesn't.
  const hatchPattern = {
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${stripeColor} 1px 2px, transparent 2px 50%)`,
    backgroundSize: "7px 7px",
  };
  return (
    <>
      <PopoverTrigger
        handle={popover}
        payload={payload}
        openOnHover
        render={
          <button
            ref={segmentRef}
            type="button"
            style={{ gridColumn: index, gridRow: 1, ...paceMark?.gappedTrack }}
            aria-label={segmentLabel}
            className={cn(
              "relative h-4 min-w-0 cursor-pointer rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[popup-open]:ring-1 data-[popup-open]:ring-inset data-[popup-open]:ring-border @xl/pool:h-6",
              ENERGY_TRACK_CLASS,
            )}
          />
        }
      >
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-md">
          {/* Clipped inside the rounded clip so the bar's own corners keep their antialiasing. */}
          <div className="usage-limit-track-hatch absolute inset-0" style={paceMark?.gap}>
            {displayed > 0 ? (
              <div
                aria-hidden
                data-limit-bar={palette}
                className="usage-limit-bar-fill absolute inset-y-0 left-0 overflow-hidden rounded-md"
                style={
                  customColor
                    ? {
                        width: `${displayed}%`,
                        backgroundImage: `linear-gradient(90deg, color-mix(in oklab, ${customColor} 82%, black), ${customColor})`,
                        boxShadow: "none",
                      }
                    : { width: `${displayed}%` }
                }
              >
                {showUsed && showRefillHatch ? (
                  <div
                    aria-hidden
                    className="absolute inset-y-0 right-0 opacity-20"
                    style={{
                      width: `${(hatchWidth / displayed) * 100}%`,
                      ...hatchPattern,
                    }}
                  />
                ) : null}
              </div>
            ) : null}
            {!showUsed && showRefillHatch ? (
              <div
                aria-hidden
                className="absolute inset-y-0 right-0 opacity-30"
                style={{
                  width: `${hatchWidth}%`,
                  ...hatchPattern,
                }}
              />
            ) : null}
          </div>
        </div>
        {paceMark ? (
          <span
            aria-hidden
            className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={paceMark.tick}
          />
        ) : null}
        <span
          aria-hidden
          className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-md @xl/pool:hidden"
        >
          <span className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-background/80 px-1 text-3xs leading-none font-semibold text-foreground tabular-nums dark:bg-background/75">
            {index}
          </span>
        </span>
        <div className="relative hidden h-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-1.5 text-2xs @xl/pool:flex">
          {/* A single-account bar repeats the headline percentage. */}
          {showAccountName ? (
            <span className={cn(RESET_PILL_CLASS, "gap-1.5")}>
              <AccountName account={account} className="min-w-0 truncate font-medium" />
              <span className="shrink-0 font-semibold tabular-nums">
                {usageLimitDisplayPercent(remaining, showUsed)}%
              </span>
            </span>
          ) : null}
          {refillIn || credits ? (
            <span className={cn(RESET_PILL_CLASS, "ms-auto gap-1.5")}>
              {refillIn ?? ""}
              {credits ? (
                <>
                  {refillIn ? (
                    <span aria-hidden className="text-muted-foreground">
                      ·
                    </span>
                  ) : null}
                  <span aria-hidden className="inline-flex items-center gap-0.5 font-semibold">
                    <TicketIcon className="size-3" aria-hidden />
                    {credits}
                  </span>
                </>
              ) : null}
            </span>
          ) : null}
        </div>
      </PopoverTrigger>
      <LegendRow payload={payload} customColor={customColor} now={now} index={index} />
    </>
  );
}

function LegendRow({
  payload,
  customColor,
  now,
  index,
}: {
  readonly payload: SegmentPayload;
  readonly customColor: string | null;
  readonly now: number;
  readonly index: number;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const { account, window } = payload;
  const remaining = remainingPercent(window);
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const m = useMessages();
  const resetsIn = formatResetsIn(window, now, m, "refill");
  const gt = useGT();
  return (
    <PopoverTrigger
      handle={popover}
      payload={payload}
      style={{ gridColumn: "1 / -1", gridRow: index + 1 }}
      render={<Button variant="ghost" size="compact" />}
      className="min-w-0 @xl/pool:hidden"
    >
      <span className="relative inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-3xs leading-none font-semibold text-foreground tabular-nums">
        <span
          aria-hidden
          className={cn(
            "absolute inset-0 rounded-sm opacity-25 dark:opacity-35",
            customColor ? undefined : "usage-limit-accent",
          )}
          style={customColor ? { backgroundColor: customColor } : undefined}
        />
        <span className="sr-only">{`${gt`Segment`} `}</span>
        <span className="relative">{index}</span>
      </span>
      <AccountName account={account} className="min-w-0 truncate font-medium text-foreground" />
      <span className="shrink-0 font-semibold text-foreground tabular-nums">
        {usageLimitDisplayPercent(remaining, showUsed)}%
      </span>
      <span className="ms-auto flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
        {resetsIn ?? ""}
        {credits ? (
          <>
            {resetsIn ? <span aria-hidden>·</span> : null}
            <span
              aria-hidden
              className="inline-flex items-center gap-0.5 font-semibold text-foreground"
            >
              <TicketIcon className="size-3" aria-hidden />
              {credits}
            </span>
            <span className="sr-only">
              {gt`${plural(
                { count: credits },
                {
                  one: part`${{ count: credits }} reset credit banked`,
                  other: part`${{ count: credits }} reset credits banked`,
                },
              )}`}
            </span>
          </>
        ) : null}
      </span>
    </PopoverTrigger>
  );
}

function PoolBar({
  pool,
  palette,
  now,
}: {
  readonly pool: LimitPoolWindow;
  readonly palette: LimitPaletteId;
  readonly now: number;
}) {
  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  const gt = useGT();
  return (
    <div className="@container/pool min-w-0">
      <div
        className="grid gap-x-1 gap-y-1"
        style={{ gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))` }}
      >
        {pool.columns.map((member, position) =>
          member.window ? (
            <PoolSegment
              key={member.account.key}
              account={member.account}
              window={member.window}
              reset={restores.get(member.account.key)}
              refillPercent={member.refillPercent}
              palette={palette}
              customColor={normalizeProviderAccentColor(member.account.accentColor) ?? null}
              now={now}
              index={position + 1}
              showAccountName={pool.columns.length > 1}
            />
          ) : pool.kind === "monthly" && member.account.limits.zeroSpendCap ? (
            <div
              key={member.account.key}
              style={{ gridColumn: position + 1, gridRow: 1 }}
              className="flex h-4 min-w-0 items-center justify-center gap-1.5 overflow-hidden rounded-md border border-dashed border-border text-3xs whitespace-nowrap text-muted-foreground @xl/pool:h-6 @xl/pool:justify-start @xl/pool:px-1.5 @xl/pool:text-2xs"
            >
              <AccountName
                account={member.account}
                className="hidden min-w-0 truncate @xl/pool:inline-flex"
              />
              {gt`$0 cap`}
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}

function PoolWindowCard({
  pool,
  palette,
  now,
  label,
  description,
}: {
  readonly pool: LimitPoolWindow;
  readonly palette: LimitPaletteId;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const m = useMessages();
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  return (
    <div
      data-limit-palette={palette}
      className="usage-limit-palette relative grid items-center gap-x-4 gap-y-1.5 overflow-hidden rounded-xl border border-border/70 bg-card/60 py-2.5 ps-4 pe-3.5 md:grid-cols-[12.5rem_minmax(0,1fr)] dark:border-border/60 dark:bg-card/40"
    >
      <span
        aria-hidden
        className="usage-limit-accent pointer-events-none absolute inset-y-2 start-0 w-0.75 rounded-e-full opacity-95"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        {label !== null ? (
          <span className="text-xs leading-snug font-medium text-foreground">
            {label ?? usageWindowLabel(pool.label, m)}
          </span>
        ) : null}
        <span className="flex items-baseline gap-1.5">
          <span className="usage-limit-pct text-xl leading-tight font-bold tracking-tight tabular-nums">
            {usageLimitDisplayPercent(pool.remainingPercent, showUsed)}%
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>
              {showUsed ? (
                <T context="consumed usage percentage">used</T>
              ) : (
                <T context="remaining usage percentage">left</T>
              )}
            </span>
            {pool.pace ? <PaceIcon pace={pool.pace} iconClassName="size-3" /> : null}
          </span>
        </span>
        {nextRefill && pool.columns.length > 1 ? (
          <span className="text-2xs leading-tight text-muted-foreground tabular-nums">
            <T context="usage limit refill">
              <span className="font-medium text-foreground">
                ↻ +<Var>{nextRefill.restoresPercent}</Var>%
              </span>{" "}
              in <Var>{formatDuration(nextRefill.at - now, m)}</Var>
            </T>
          </span>
        ) : null}
      </div>
      <PoolBar pool={pool} palette={palette} now={now} />
      {description ? (
        <p className="text-2xs text-muted-foreground md:col-span-2">{description}</p>
      ) : null}
    </div>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      Z3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex
      CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/** A provider that already has limit bars keeps its external usage note behind an info button. */
function ExternalUsageInfo({ link }: { readonly link: ExternalUsageLink }) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<Button size="icon-micro" variant="ghost-muted" aria-label={link.label} />}
      >
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        width="md"
        padding="compact"
        aria-label={link.label}
      >
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <p className="text-foreground">
            <ExternalUsageMessage link={link} />
          </p>
          <p className="break-words text-muted-foreground">{link.accounts.join(", ")}</p>
          <span className="-ms-2">
            <ManageUsageButton link={link} />
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function PoolSection({
  pool,
  now,
  links,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly links: readonly ExternalUsageLink[];
}) {
  const sectionPalette = poolLimitPalette(pool.driver);
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const windows = displayLimitWindows(pool);
  const m = useMessages();
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <h2
          data-limit-palette={sectionPalette}
          className="usage-limit-palette flex items-center gap-2 text-xs font-semibold text-foreground"
        >
          <span aria-hidden className="usage-limit-dot size-2 shrink-0 rounded-full" />
          <ProviderInstanceIcon
            driverKind={pool.driver}
            displayName={label}
            indicatorBackground="var(--background)"
            className="size-4"
            iconClassName="size-3.5 text-foreground/85"
          />
          {label}
        </h2>
        {links.map((link) => (
          <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />
        ))}
      </div>
      {windows.map((window) => {
        const details =
          pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
        return (
          <PoolWindowCard
            key={`${window.kind}:${window.id}`}
            pool={window}
            palette={poolLimitPalette(pool.driver, window)}
            now={now}
            label={details?.label}
            description={details?.description}
          />
        );
      })}
      <ResetCreditStrip pool={pool} now={now} />
    </section>
  );
}

/** Every banked credit with its own expiry, so a soon-to-expire one is spent before it lapses. */
function ResetCreditStrip({ pool, now }: { readonly pool: LimitPool; readonly now: number }) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const holders = pool.accounts.filter(
    (account) => (account.limits.resetCredits?.availableCount ?? 0) > 0,
  );
  if (holders.length === 0) return null;
  const count = holders.reduce(
    (total, account) => total + (account.limits.resetCredits?.availableCount ?? 0),
    0,
  );
  const expiries = holders
    .flatMap((account) =>
      resetCreditExpiries(account.limits.resetCredits, now).map((expiry) => ({
        ...expiry,
        account,
      })),
    )
    .toSorted((a, b) => a.at - b.at);
  const [holder] = holders;
  const redeemable = holders.length === 1 && holder?.redeem ? holder : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/60 bg-muted/30 px-3 py-1.5">
      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground tabular-nums">
        <TicketIcon className="size-3" aria-hidden />
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} reset credit`,
            other: part`${{ count }} reset credits`,
          },
        )}`}
      </span>
      {expiries.map((expiry) => (
        <span
          key={`${expiry.account.key}:${expiry.key}`}
          className={cn(
            "inline-flex min-w-0 items-center gap-1.5 rounded-md border bg-card px-1.5 py-0.5 text-2xs text-foreground tabular-nums",
            expiry.tone === "normal" ? "border-border/75" : "border-warning/50",
          )}
        >
          {holders.length > 1 ? <AccountName account={expiry.account} /> : null}
          {expiry.label ? <span className="truncate">{expiry.label}</span> : null}
          <span className="whitespace-nowrap">
            {gt({ context: "when a reset credit expires" })`Expires ${{
              when: formatUpcomingTimestamp(expiry.expiresAt, timestampFormat, now, undefined, m),
            }}`}
          </span>
          <span
            className={cn(
              "text-2xs whitespace-nowrap",
              expiry.tone === "normal" ? "text-muted-foreground" : "font-medium text-warning",
            )}
          >
            {gt({ context: "time before a reset credit expires" })`${{
              duration: formatDuration(expiry.at - now, m),
            }} left`}
          </span>
        </span>
      ))}
      {redeemable?.redeem ? (
        <ResetNowButton
          account={redeemable}
          redeemAt={redeemable.redeem}
          soonest={expiries[0]?.expiresAt}
          now={now}
        />
      ) : null}
    </div>
  );
}

function ResetNowButton({
  account,
  redeemAt,
  soonest,
  now,
}: {
  readonly account: LimitAccount;
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
  readonly soonest: string | undefined;
  readonly now: number;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const credits = account.limits.resetCredits;
  const choices = credits ? resetCreditChoices(credits, redeemAt.input, now, true, m) : [];
  // Resets that refill different limits need their own choice, which the bar popover offers.
  const [choice] = choices.length === 1 ? choices : [];
  if (!choice && !redeem.busy && !redeem.status) return null;
  return (
    <>
      {redeem.busy || redeem.status ? (
        <span role="status" className="ms-auto text-xs text-muted-foreground">
          {redeem.busy ? gt`Using reset credit…` : redeem.status}
        </span>
      ) : null}
      {choice && choice.availableCount > 0 ? (
        <Button
          size="xs"
          variant="outline"
          disabled={redeem.busy || !redeem.canManageProviders}
          className={redeem.busy || redeem.status ? undefined : "ms-auto"}
          onClick={() =>
            redeem.confirm(
              soonest
                ? {
                    ...choice,
                    confirmDescription: gt`This redeems the credit that expires first (${{
                      when: formatUpcomingTimestamp(soonest, timestampFormat, now, undefined, m),
                    }}) and clears the current rate-limit windows. It cannot be undone.`,
                  }
                : choice,
            )
          }
        >
          {gt({ context: "button that spends a reset credit to refill usage" })`Reset now`}
        </Button>
      ) : null}
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
    </>
  );
}

function quotaTone(remaining: number): "error" | "warning" | null {
  if (remaining <= 10) return "error";
  if (remaining <= 20) return "warning";
  return null;
}

function isRedundantAccountLabel(sourceLabel: string, accountLabel: string): boolean {
  const source = sourceLabel.trim().toLowerCase();
  const account = accountLabel.trim().toLowerCase();
  return account.length === 0 || source === account || source.endsWith(` · ${account}`);
}

function HttpQuotaWindowCard({
  sourceLabel,
  accountLabel,
  window,
  now,
}: {
  readonly sourceLabel: string;
  readonly accountLabel: string;
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const tone = quotaTone(remaining);
  const palette = httpQuotaPalette(window);
  const pace = paceOf(window, now);
  const timeLeft = paceRemainingPercent(window, now);
  const [barRef, paceMark] = usePaceMark(timeLeft);
  const windowLabel = usageWindowLabel(window.label, m);
  const resetsIn = formatResetsIn(window, now, m);
  const resetsInShort = formatResetsIn(window, now, m, "in");
  const displayName = accountLabel.trim() || sourceLabel.trim();
  const showSourceVia = !isRedundantAccountLabel(sourceLabel, displayName);
  const barLabel = [
    gt`${{ name: `${displayName} · ${windowLabel}` }}: ${{ remaining }}% left`,
    resetsIn,
    timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div
      data-limit-palette={palette}
      data-limit-tone={tone ?? undefined}
      className="usage-limit-palette relative grid items-center gap-x-4 gap-y-1.5 overflow-hidden rounded-xl border border-border/70 bg-card/60 py-2.5 ps-4 pe-3.5 md:grid-cols-[12.5rem_minmax(0,1fr)] dark:border-border/60 dark:bg-card/40"
    >
      <span
        aria-hidden
        className="usage-limit-accent pointer-events-none absolute inset-y-2 start-0 w-0.75 rounded-e-full opacity-95"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-xs leading-snug font-medium text-foreground">{windowLabel}</span>
        <span className="flex items-baseline gap-1.5">
          <span
            className={cn(
              "text-xl leading-tight font-bold tracking-tight tabular-nums",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : "usage-limit-pct",
            )}
          >
            {remaining}%
          </span>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>
              <T context="remaining usage percentage">left</T>
            </span>
            {pace ? <PaceIcon pace={pace} iconClassName="size-3" /> : null}
          </span>
        </span>
      </div>
      <div className="@container/pool min-w-0">
        <Popover>
          <PopoverTrigger
            openOnHover
            render={
              <button
                ref={barRef}
                type="button"
                style={paceMark?.gappedTrack}
                aria-label={barLabel}
                className={cn(
                  "relative block h-6 w-full min-w-0 cursor-pointer rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[popup-open]:ring-1 data-[popup-open]:ring-inset data-[popup-open]:ring-border",
                  ENERGY_TRACK_CLASS,
                )}
              />
            }
          >
            <div aria-hidden className="absolute inset-0 overflow-hidden rounded-md">
              <div className="usage-limit-track-hatch absolute inset-0" style={paceMark?.gap}>
                {remaining > 0 ? (
                  <div
                    aria-hidden
                    data-limit-bar={palette}
                    className="usage-limit-bar-fill absolute inset-y-0 left-0 rounded-md"
                    style={{ width: `${remaining}%` }}
                  />
                ) : null}
              </div>
            </div>
            {paceMark ? (
              <span
                aria-hidden
                className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
                style={paceMark.tick}
              />
            ) : null}
            {resetsIn ? (
              <div className="relative flex h-full min-w-0 items-center justify-end overflow-hidden rounded-md px-1.5">
                <span className={RESET_PILL_CLASS}>{resetsIn}</span>
              </div>
            ) : null}
          </PopoverTrigger>
          <PopoverPopup side="top" sideOffset={6}>
            <div className="flex w-64 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <span className="inline-flex size-5 shrink-0 items-center justify-center">
                    <GaugeIcon className="size-4 text-foreground/80" aria-hidden />
                  </span>
                  <span className="truncate">{displayName}</span>
                </span>
                <span className="truncate text-muted-foreground">{windowLabel}</span>
              </div>
              <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
                {showSourceVia ? (
                  <Row label={gt({ context: "signed in through a source" })`Via`}>
                    {sourceLabel}
                  </Row>
                ) : null}
                <Row label={gt({ context: "remaining usage" })`Left`}>{remaining}%</Row>
                {window.resetsAt ? (
                  <Row label={gt({ context: "when the usage window resets" })`Resets`}>
                    {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
                    {resetsInShort ? ` · ${resetsInShort}` : ""}
                  </Row>
                ) : null}
                {timeLeft !== null ? (
                  <Row label={gt`Even pace`}>{gt`${{ timeLeft }}% left by now`}</Row>
                ) : null}
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      </div>
    </div>
  );
}

function HttpQuotaSourceSection({
  source,
  now,
}: {
  readonly source: ReturnType<typeof collectHttpQuotaSources>[number];
  readonly now: number;
}) {
  const accounts = (source.quotaAccounts ?? []).filter((account) => account.windows.length > 0);
  if (accounts.length === 0) return null;
  const showAccountHeadings =
    accounts.length > 1 ||
    accounts.some((account) => !isRedundantAccountLabel(source.label, account.label));

  return (
    <section className="flex flex-col gap-2">
      <h2
        data-limit-palette="http-daily"
        className="usage-limit-palette flex items-center gap-2 text-xs font-semibold text-foreground"
      >
        <span aria-hidden className="usage-limit-dot size-2 shrink-0 rounded-full" />
        <span className="inline-flex size-4 shrink-0 items-center justify-center">
          <GaugeIcon className="usage-limit-icon size-3.5" aria-hidden />
        </span>
        {source.label}
      </h2>
      {accounts.map((account) =>
        showAccountHeadings ? (
          <div key={account.id} className="flex flex-col gap-1.5">
            <h3 className="text-2xs font-medium text-muted-foreground">{account.label}</h3>
            {account.windows.map((window) => (
              <HttpQuotaWindowCard
                key={window.id}
                sourceLabel={source.label}
                accountLabel={account.label}
                window={window}
                now={now}
              />
            ))}
          </div>
        ) : (
          <Fragment key={account.id}>
            {account.windows.map((window) => (
              <HttpQuotaWindowCard
                key={window.id}
                sourceLabel={source.label}
                accountLabel={account.label}
                window={window}
                now={now}
              />
            ))}
          </Fragment>
        ),
      )}
    </section>
  );
}

export function UsageLimitsPooled({
  presentations,
  now,
}: {
  readonly presentations: Parameters<typeof collectLimitAccounts>[0];
  readonly now: number;
}) {
  const m = useMessages();
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const quotaSources = collectHttpQuotaSources(presentations);
  const notices = collectLimitNotices(presentations, m);
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const [firstPool, ...remainingPools] = pools;
  const unplacedLinks = externalLinks.filter(
    (link) => !pools.some((pool) => pool.driver === link.driver),
  );
  return (
    <div className="flex flex-col gap-4">
      {pools.length === 0 &&
      notices.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}
      <SegmentPopoverContext value={segmentPopover}>
        {firstPool ? (
          <PoolSection
            key={firstPool.driver}
            pool={firstPool}
            now={now}
            links={externalLinks.filter((link) => link.driver === firstPool.driver)}
          />
        ) : null}
        {quotaSources.map((source) => (
          <HttpQuotaSourceSection key={source.key} source={source} now={now} />
        ))}
        {remainingPools.map((pool) => (
          <PoolSection
            key={pool.driver}
            pool={pool}
            now={now}
            links={externalLinks.filter((link) => link.driver === pool.driver)}
          />
        ))}
      </SegmentPopoverContext>
      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              now={now}
            />
          ) : null
        }
      </Popover>
      {unplacedLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-border/60 px-3 py-2.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-4 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-0.5">
              <h2 className="text-xs font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}
