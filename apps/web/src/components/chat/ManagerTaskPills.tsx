import { useGT } from "gt-react";
import { ClockIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { type ManagerTask, useUnreadStore } from "../../unreadStore";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../ui/tooltip";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

export function ManagerTaskPills({
  threadKey,
  onOpen,
}: {
  threadKey: string;
  onOpen: (task: ManagerTask) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const tasks = useUnreadStore((state) => state.tasks).filter(
    (task) => task.threadKey === threadKey && !task.archived,
  );
  if (!tasks.length) return null;
  const pill = (task: ManagerTask) => (
    <div
      key={task.id}
      data-task-id={task.id}
      className="flex h-6 min-w-24 items-center rounded-full bg-muted/70 text-xs"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-full ps-2.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => {
                setOpen(false);
                onOpen(task);
              }}
            />
          }
        >
          {task.unread ? (
            <span data-task-unread="" className="size-1.5 shrink-0 rounded-full bg-destructive" />
          ) : task.active ? (
            <ClockIcon
              aria-label={gt`In progress`}
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span className="truncate">{task.title}</span>
        </TooltipTrigger>
        <TooltipPopup>{task.title}</TooltipPopup>
      </Tooltip>
      <Button
        variant="ghost-muted"
        size="icon-xs"
        aria-label={gt`Dismiss`}
        title={gt`Dismiss`}
        onClick={() => useUnreadStore.getState().archive(threadKey, task.id)}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  );
  return (
    <nav
      aria-label={gt`Tasks`}
      data-manager-tasks=""
      className="flex min-w-0 shrink-0 items-center gap-1.5 px-3 pb-1.5 sm:px-5"
    >
      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&>div]:max-w-44">
        {tasks.slice(0, 5).map(pill)}
      </div>
      {tasks.length > 5 && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<Button size="micro" variant="ghost-muted" />} title={gt`More`}>
            +{tasks.length - 5}
          </PopoverTrigger>
          <PopoverPopup width="sm" padding="compact" align="end">
            <div className="flex max-h-72 flex-col gap-1 overflow-y-auto [&>div]:shrink-0">
              {tasks.slice(5).map(pill)}
            </div>
          </PopoverPopup>
        </Popover>
      )}
    </nav>
  );
}
