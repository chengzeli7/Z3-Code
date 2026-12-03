import type { OrchestrationSquadId } from "@t3tools/contracts";
import { ORCHESTRATION_SQUADS, getOrchestrationSquad } from "@t3tools/shared/orchestrationSquads";
import { msg, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { memo, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

const SQUAD_COPY = {
  off: {
    subtitle: msg("Single model"),
    tag: msg("Default"),
    limit: msg("Direct"),
    description: msg(
      "Handles the turn directly with the selected model without subagent delegation. Best for quick questions and small edits.",
    ),
    quotaSummary: msg("Primary model only"),
    roles: [msg("Plans, edits, and replies directly")],
  },
  sancai: {
    subtitle: msg("Daily loop"),
    tag: msg("Daily"),
    limit: msg("Up to 2 rounds"),
    description: msg(
      "Everyday development loop: Neon leads and handles routine or UI changes, then Sol (XHigh Ultrafast) independently reviews the diff.",
    ),
    quotaSummary: msg("Mostly Gemini · Low GPT · 0 Claude"),
    roles: [
      msg("Scopes work and handles UI or routine edits"),
      msg("Reviews git diff and edge cases at xhigh speed"),
      msg("Clears findings and delivers summary"),
    ],
  },
  plan_exec: {
    subtitle: msg("Plan → Execute → Verify"),
    tag: msg("Fast"),
    limit: msg("1-pass verify"),
    description: msg(
      "Neon drafts an explicit execution plan first, Sol (XHigh Ultrafast) implements and tests swiftly along the plan, and Neon verifies the final diff.",
    ),
    quotaSummary: msg("Gemini + GPT · 0 Claude"),
    roles: [
      msg("Maps files and drafts concrete execution plan"),
      msg("Executes plan at xhigh speed and runs targeted tests"),
      msg("Verifies diff and test evidence against plan"),
    ],
  },
  xuanjia: {
    subtitle: msg("0-blocking audit"),
    tag: msg("High-risk"),
    limit: msg("Up to 3 rounds"),
    description: msg(
      "For high-risk changes and releases: Sol (XHigh Ultrafast) implements, then Astra (High Fast) and Opus 5.5 (1 round cap) audit until zero blocking issues remain.",
    ),
    quotaSummary: msg("Tri-pool · Claude capped at 1 round"),
    roles: [
      msg("Defines scope and acceptance criteria"),
      msg("Implements changes and runs targeted tests"),
      msg("Heterogeneous audit (Astra Fast + Opus 1 round)"),
    ],
  },
  arch_design: {
    subtitle: msg("Architecture & contracts"),
    tag: msg("Claude"),
    limit: msg("Claude 1 round"),
    description: msg(
      "For complex refactors and new module design: Opus 5.5 (High, 1 round cap) sets contracts and boundaries, Sol (XHigh Ultrafast) builds, and Astra (High Fast) audits.",
    ),
    quotaSummary: msg("Claude 1 round · GPT build & audit"),
    roles: [
      msg("Designs module boundaries, contracts, and risks"),
      msg("Implements along contracts and adds tests"),
      msg("Audits edge cases and regressions independently"),
    ],
  },
  liangyi: {
    subtitle: msg("Dual diagnosis"),
    tag: msg("Parallel"),
    limit: msg("Blind"),
    description: msg(
      "For stubborn OOMs, deadlocks, and state bugs: Carbon and Astra (High Fast) diagnose independently in parallel, Neon adjudicates, and Sol (XHigh Ultrafast) fixes.",
    ),
    quotaSummary: msg("Gemini + GPT · 0 Claude"),
    roles: [
      msg("Diagnose root cause independently in parallel"),
      msg("Cross-check evidence and confirm root cause"),
      msg("Apply minimal fix and add regression test"),
    ],
  },
  xingchi: {
    subtitle: msg("Parallel batch"),
    tag: msg("N×"),
    limit: msg("Multi-agent"),
    description: msg(
      "For batch bug fixes, unit tests, and mechanical refactors: Neon splits non-overlapping slices, Hydrogen workers run in parallel, and Sol (XHigh Ultrafast) reviews.",
    ),
    quotaSummary: msg("Gemini parallel · Minimal GPT"),
    roles: [
      msg("Splits work into non-overlapping slices"),
      msg("Executes slices in parallel at high speed"),
      msg("Reviews combined diff before handoff"),
    ],
  },
  tiangong: {
    subtitle: msg("Frontend craft"),
    tag: msg("0 GPT"),
    limit: msg("Dual polish"),
    description: msg(
      "For UI redesigns and interaction polish: Neon owns layout and styling, Claude (AGY Opus or Sonnet High) refines components and state, with zero GPT quota usage.",
    ),
    quotaSummary: msg("Gemini + Claude · 0 GPT"),
    roles: [
      msg("Designs layout and implements styles"),
      msg("Refines component boundaries and interaction state"),
      msg("Verifies light, dark, and narrow layouts"),
    ],
  },
  zhaodan: {
    subtitle: msg("Full-repo audit"),
    tag: msg("Read-only"),
    limit: msg("No edits"),
    description: msg(
      "For pre-release sweeps, privacy checks, or memory audits: Carbon scans the full repo in 1M context, Astra (High Fast) filters false positives, and Neon authors the report.",
    ),
    quotaSummary: msg("Gemini + GPT · 0 Claude"),
    roles: [
      msg("Scans full repository for risks in 1M context"),
      msg("Verifies call sites to filter false positives"),
      msg("Authors prioritized report with file locations"),
    ],
  },
  chunqiu: {
    subtitle: msg("Docs & Feishu"),
    tag: msg("Neon"),
    limit: msg("Neon authors"),
    description: msg(
      "For specs, PRDs, integration guides, and Feishu docs: verifies ground-truth code facts first, then Neon writes and formats the final document.",
    ),
    quotaSummary: msg("Mostly Gemini · Minimal GPT"),
    roles: [
      msg("Verifies source code, APIs, and config facts"),
      msg("Writes prose, diagrams, and clean layout"),
      msg("Reads back and delivers final document"),
    ],
  },
} as const;

function SquadIcon({
  squadId,
  className,
}: {
  readonly squadId: OrchestrationSquadId;
  readonly className?: string;
}) {
  const shared = {
    width: 15,
    height: 15,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
    className: cn("shrink-0", className),
  };

  switch (squadId) {
    case "off":
      return (
        <svg {...shared}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
        </svg>
      );
    case "sancai":
      return (
        <svg {...shared}>
          <circle cx="12" cy="5" r="2.2" />
          <circle cx="5.5" cy="18" r="2.2" />
          <circle cx="18.5" cy="18" r="2.2" />
          <path d="M10.8 7 6.7 15.8M13.2 7l4.1 8.8M7.8 18h8.4" />
        </svg>
      );
    case "plan_exec":
      return (
        <svg {...shared}>
          <path d="M13 2.5 5 13.5h6l-1 8 9-11h-6l0-8Z" />
        </svg>
      );
    case "xuanjia":
      return (
        <svg {...shared}>
          <path d="M12 3 4.5 6.2v5.4c0 4.9 3.2 8.2 7.5 9.6 4.3-1.4 7.5-4.7 7.5-9.6V6.2L12 3Z" />
          <path d="m8.8 12.2 2.2 2.2 4.4-4.6" />
        </svg>
      );
    case "arch_design":
      return (
        <svg {...shared}>
          <path d="M12 3 3.5 7.5 12 12l8.5-4.5L12 3Z" />
          <path d="M3.5 12 12 16.5 20.5 12" />
          <path d="M3.5 16.5 12 21l8.5-4.5" />
        </svg>
      );
    case "liangyi":
      return (
        <svg {...shared}>
          <circle cx="5" cy="12" r="2" />
          <circle cx="19" cy="6.5" r="2" />
          <circle cx="19" cy="17.5" r="2" />
          <path d="M7 11.2c3.2-1.4 5.2-4.7 10-4.7M7 12.8c3.2 1.4 5.2 4.7 10 4.7" />
        </svg>
      );
    case "xingchi":
      return (
        <svg {...shared}>
          <path d="M4 12h15M15 8l4 4-4 4" />
          <path d="M6 6h9M12 3.5 15 6l-3 2.5" />
          <path d="M6 18h9M12 15.5 15 18l-3 2.5" />
        </svg>
      );
    case "tiangong":
      return (
        <svg {...shared}>
          <path d="M12 3 14.4 9.6 21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z" />
          <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case "zhaodan":
      return (
        <svg {...shared}>
          <path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
          <circle cx="12" cy="12" r="2.6" />
        </svg>
      );
    case "chunqiu":
      return (
        <svg {...shared}>
          <path d="M19.5 4.5a3.5 3.5 0 0 0-5 0L6 13l-1.5 6.5L11 18l8.5-8.5a3.5 3.5 0 0 0 0-5Z" />
          <path d="M13 6l5 5" />
        </svg>
      );
  }
}

export const ComposerSquadPicker = memo(function ComposerSquadPicker(props: {
  readonly squadId: OrchestrationSquadId;
  readonly onSquadChange: (squadId: OrchestrationSquadId) => void;
  readonly size?: ComposerControlSize;
  readonly shortcutLabel?: string | null;
  readonly disabled?: boolean;
  readonly hidden?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const size = props.size ?? "sm";
  const floatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const [hoveredSquadId, setHoveredSquadId] = useState<OrchestrationSquadId | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const activeSquad = getOrchestrationSquad(props.squadId);
  const activeCopy = SQUAD_COPY[activeSquad.id] ?? SQUAD_COPY.off;
  const previewSquad = getOrchestrationSquad(hoveredSquadId ?? props.squadId);
  const previewCopy = SQUAD_COPY[previewSquad.id] ?? SQUAD_COPY.off;
  const isArmed = props.squadId !== "off";

  const tooltipLabel = props.shortcutLabel
    ? `${activeSquad.name} · ${m(activeCopy.subtitle)} (${props.shortcutLabel})`
    : `${activeSquad.name} · ${m(activeCopy.subtitle)}`;

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    setHoveredSquadId(null);
  };

  const handleSelect = (nextId: OrchestrationSquadId) => {
    props.onSquadChange(nextId);
    setHoveredSquadId(null);
    setOpen(false);
  };

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
    );
    const currentIndex = items.findIndex((item) => item === document.activeElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = currentIndex < 0 ? 0 : (currentIndex + delta + items.length) % items.length;
    const nextItem = items[nextIndex];
    if (!nextItem) return;
    event.preventDefault();
    nextItem.focus();
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ComposerControl
                  data-composer-shortcut="composer.squad"
                  data-composer-squad-picker="true"
                  data-orchestration-squad={props.squadId}
                  disabled={props.disabled}
                  size={size}
                  className={cn(
                    "w-7 shrink-0 px-0",
                    size === "xs" && "sm:w-6",
                    isArmed
                      ? "text-foreground hover:text-foreground [&_svg]:text-foreground!"
                      : "text-muted-foreground hover:text-foreground",
                    open && "bg-accent text-foreground",
                  )}
                  aria-label={gt("Orchestration mode: {mode}", { mode: activeSquad.name })}
                />
              }
            />
          }
        >
          <SquadIcon squadId={props.squadId} className={size === "xs" ? "size-3.5" : "size-4"} />
        </TooltipTrigger>
        <TooltipPopup side="top">{tooltipLabel}</TooltipPopup>
      </Tooltip>

      <PopoverPopup
        side="top"
        align="end"
        padding="none"
        width="auto"
        touchBackdrop
        initialFocus={() =>
          listRef.current?.querySelector<HTMLButtonElement>(
            '[role="menuitemradio"][aria-checked="true"]',
          ) ?? true
        }
        {...floatingLayerProps}
      >
        <div
          className="grid w-[min(17rem,calc(100vw-2rem))] overflow-hidden sm:w-[34.5rem] sm:grid-cols-[12.25rem_minmax(0,1fr)]"
          data-squad-picker-popup="true"
        >
          <div
            ref={listRef}
            role="menu"
            aria-label={gt("Select orchestration mode")}
            onKeyDown={handleListKeyDown}
            className="flex flex-col gap-0.5 p-1.5 sm:border-r sm:border-border"
          >
            <div className="flex items-center justify-between px-2 pt-1 pb-1.5 text-2xs font-medium text-muted-foreground">
              <span>{gt("Select mode")}</span>
              {props.shortcutLabel ? (
                <span className="font-mono text-2xs opacity-70">{props.shortcutLabel}</span>
              ) : null}
            </div>

            {ORCHESTRATION_SQUADS.map((squad, index) => {
              const selected = squad.id === props.squadId;
              const previewing = squad.id === previewSquad.id;
              const copy = SQUAD_COPY[squad.id] ?? SQUAD_COPY.off;
              return (
                <div key={squad.id} className="contents">
                  {index === 1 ? <div className="mx-1 my-1 h-px bg-border" /> : null}
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    data-squad-option={squad.id}
                    onPointerEnter={() => setHoveredSquadId(squad.id)}
                    onFocus={() => setHoveredSquadId(squad.id)}
                    onClick={() => handleSelect(squad.id)}
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-foreground outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      selected
                        ? "bg-foreground/10"
                        : previewing
                          ? "bg-foreground/5"
                          : "hover:bg-foreground/5",
                    )}
                  >
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <SquadIcon
                        squadId={squad.id}
                        className={cn(
                          "size-3.5",
                          selected || previewing ? "text-foreground" : "text-muted-foreground",
                        )}
                      />
                      <span className="truncate">{squad.name}</span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1.5">
                      <span className="rounded bg-foreground/5 px-1.5 py-0.5 text-2xs font-normal text-muted-foreground">
                        {m(copy.tag)}
                      </span>
                      <span className="inline-flex w-3 items-center justify-center">
                        {selected ? <CheckIcon aria-hidden="true" className="size-3" /> : null}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>

          <div
            data-squad-preview={previewSquad.id}
            className="hidden min-w-0 flex-col justify-between gap-2.5 bg-muted/25 px-3.5 py-3 sm:flex"
          >
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/5 text-foreground">
                    <SquadIcon squadId={previewSquad.id} className="size-3.5" />
                  </span>
                  <span className="truncate text-sm font-semibold text-foreground">
                    {previewSquad.name} · {m(previewCopy.subtitle)}
                  </span>
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {m(previewCopy.limit)}
                </span>
              </div>

              <p className="text-xs leading-relaxed text-muted-foreground">
                {m(previewCopy.description)}
              </p>

              <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-card px-2.5 py-2">
                {previewSquad.flow.map((step, index) => (
                  <div
                    key={`${previewSquad.id}-${step.step}-${step.model ?? "active"}`}
                    className="flex min-w-0 items-center gap-2 text-xs"
                  >
                    <span className="w-5 shrink-0 font-mono text-2xs text-muted-foreground">
                      {step.parallel ? (
                        <span className="rounded bg-foreground/10 px-1 text-foreground">
                          {step.step}
                        </span>
                      ) : (
                        step.step
                      )}
                    </span>
                    <span className="shrink-0 font-medium text-foreground">
                      {step.model === null ? gt("Active model") : step.model}
                    </span>
                    <span className="truncate text-2xs text-muted-foreground">
                      {m(previewCopy.roles[index] ?? previewCopy.roles[0])}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-border pt-2 text-2xs text-muted-foreground">
              <div className="flex items-center justify-between gap-2">
                <span>{gt("Quota split")}</span>
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <span className="size-1.5 rounded-full bg-foreground/70" aria-hidden="true" />
                  <span>{m(previewCopy.quotaSummary)}</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
});
