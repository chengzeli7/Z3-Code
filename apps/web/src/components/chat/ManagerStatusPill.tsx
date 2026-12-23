import { useGT } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

export function ManagerStatusPill({
  summary,
  expanded,
  onToggle,
  tone = "success",
  panelId,
  actions,
  children,
  ...attributes
}: {
  readonly summary: ReactNode;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly tone?: "success" | "muted" | "warning";
  readonly panelId?: string;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly "data-manager-receipt"?: string;
  readonly "data-thread-now-line"?: string;
}) {
  const gt = useGT();
  const warning = tone === "warning";
  return (
    <div
      {...attributes}
      className={cn(
        "my-1 rounded-xl px-3 text-xs",
        warning ? "manager-decision space-y-2 py-3" : "bg-foreground/4 py-1 text-muted-foreground",
      )}
    >
      <div className="flex items-center gap-2">
        {warning ? (
          <CircleAlertIcon className="size-4 shrink-0 text-warning-foreground" />
        ) : (
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              tone === "success" ? "bg-success" : "bg-muted-foreground",
            )}
          />
        )}
        <span
          className={cn(
            "min-w-0 flex-1",
            warning ? "font-medium text-warning-foreground" : "truncate",
          )}
        >
          {summary}
        </span>
        <Button
          variant="ghost-muted"
          size="micro"
          aria-expanded={expanded}
          aria-controls={panelId}
          onClick={onToggle}
        >
          {expanded ? gt`Collapse` : gt`Details`}
        </Button>
        {actions}
      </div>
      {children}
    </div>
  );
}
