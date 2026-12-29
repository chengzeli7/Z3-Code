import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { OpsGroup } from "./guaguaActivity.logic";

export function GuaguaOpsGroup<A>({
  group,
  render,
  environment,
}: {
  group: OpsGroup<A>;
  render: (item: A) => ReactNode;
  environment?: string | null | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(20);
  const title = {
    ledger: gt`Ledger sync`,
    inspection: gt`Scheduled checks`,
    scheduled: gt`Scheduled tasks`,
    continuation: gt`Continuations`,
    handoff: gt`Handoffs`,
  }[group.source];
  const date = new Date(group.latest);
  const time = date.toTimeString().slice(0, 5);
  const stamp = group.today
    ? gt`${{ count: group.today }} today · Latest ${{ time }}`
    : gt`${{ count: group.items.length }} total · Latest ${{ date: date.toLocaleDateString() }} ${{ time }}`;
  return (
    <div data-ops-group={group.source}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-2 text-left text-xs hover:bg-accent/70 focus-visible:outline-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className={expanded ? "size-3 shrink-0 rotate-90" : "size-3 shrink-0"}
        />
        <span className="min-w-0 flex-1 truncate font-medium">
          {title}
          {environment && " · " + environment}
        </span>
        <span className="text-2xs text-muted-foreground tabular-nums">{stamp}</span>
      </button>
      {expanded && (
        <ul className="ps-2">
          {group.items.slice(0, limit).map(render)}
          {group.items.length > limit && (
            <li>
              <button
                type="button"
                className="cursor-pointer px-2 py-1 text-xs hover:underline"
                onClick={() => setLimit(limit + 20)}
              >{gt`Show more`}</button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
