import { useGT } from "gt-react";
import { CheckIcon, CircleIcon, CircleDotIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { deriveComposerTaskProgress, truncateTaskTitle } from "./ComposerTaskProgress.logic";

export function ComposerTaskProgress({
  progress,
}: {
  progress: NonNullable<ReturnType<typeof deriveComposerTaskProgress>>;
}) {
  const gt = useGT();
  const { plan, index, step, status } = progress;
  const number = gt("Step {step}/{total}", { step: index + 1, total: plan.steps.length });
  const statusLabel =
    status === "blocked"
      ? gt("Blocked", { $context: "task progress" })
      : status === "failed"
        ? gt("Ended unexpectedly")
        : status === "unfinished"
          ? gt("Unfinished", { $context: "task progress" })
          : null;
  const summary =
    statusLabel === null
      ? gt("{number} · {title}", { number, title: step.text })
      : gt("{number} · {status} · {title}", { number, status: statusLabel, title: step.text });
  return (
    <div className="relative z-20 flex h-9 min-w-0 items-start justify-center px-2">
      <Popover key={plan.id}>
        <PopoverTrigger
          aria-label={summary}
          title={gt("Show task steps")}
          className="min-w-0 max-w-full"
          render={<Button variant="glass" size="sm-pill" />}
        >
          <span
            key={step.id}
            aria-hidden
            className={cn(
              "size-[5px] shrink-0 rounded-full",
              status === "running" &&
                "bg-info motion-safe:animate-task-progress-breathe motion-safe:will-change-[opacity]",
              status === "blocked" && "bg-warning",
              status === "failed" && "bg-destructive",
              (status === "pending" || status === "unfinished") && "bg-muted-foreground",
            )}
          />
          <span className="shrink-0 border-r border-border pr-1.5 text-xs text-muted-foreground tabular-nums">
            {number}
          </span>
          {statusLabel !== null && <span className="shrink-0 text-xs">{statusLabel}</span>}
          <span className="truncate text-xs text-foreground/75">
            {truncateTaskTitle(step.text)}
          </span>
        </PopoverTrigger>
        <PopoverPopup
          side="top"
          sideOffset={6}
          width="sm"
          padding="compact"
          aria-label={gt("Task steps")}
        >
          {/* Anchor sr-only step status labels inside the list scroller so they cannot overflow PopoverViewport. */}
          <ol className="relative grid max-h-44 list-none gap-0.5 overflow-auto overscroll-contain text-xs">
            {plan.steps.map((item, itemIndex) => {
              const done = item.status === "completed";
              const current = itemIndex === index;
              const Icon = done ? CheckIcon : current ? CircleDotIcon : CircleIcon;
              const itemStatus = done
                ? gt("Completed", { $context: "task progress" })
                : current && statusLabel !== null
                  ? statusLabel
                  : item.status === "running"
                    ? gt("In progress", { $context: "task progress" })
                    : gt("Pending", { $context: "task progress" });
              return (
                <li
                  key={item.id}
                  aria-current={current ? "step" : undefined}
                  className={cn(
                    "flex items-start gap-2 rounded-md px-1.5 py-1.5",
                    done && "text-muted-foreground",
                    current && "bg-accent text-accent-foreground",
                  )}
                >
                  <Icon
                    aria-hidden
                    className={cn(
                      "mt-px size-3 shrink-0 text-muted-foreground",
                      done && "text-success",
                      current && status === "running" && "text-info",
                      current && status === "blocked" && "text-warning",
                      current && status === "failed" && "text-destructive",
                    )}
                  />
                  <span className="sr-only">{itemStatus}</span>
                  <span className={cn("min-w-0 wrap-break-word", done && "line-through")}>
                    {item.text}
                  </span>
                </li>
              );
            })}
          </ol>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
