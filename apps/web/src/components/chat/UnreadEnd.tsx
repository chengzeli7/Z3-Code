import { useUnreadStore } from "../../unreadStore";
import { observeReadEnd } from "./readDwell";

export function UnreadEnd({
  threadKey,
  messageId,
  cardId,
  bottomInset,
}: {
  threadKey: string;
  messageId?: string;
  cardId?: string;
  bottomInset?: number;
}) {
  const task = useUnreadStore((state) =>
    state.tasks.find(
      (item) =>
        item.threadKey === threadKey &&
        item.unread &&
        (cardId ? item.id === cardId : item.messageId === messageId),
    ),
  );
  if (!task) return null;
  return (
    <span
      aria-hidden="true"
      data-unread-end={task.id}
      className="block h-px w-full -mt-px"
      ref={(node) => {
        if (!node) return;
        return observeReadEnd(
          node,
          () => useUnreadStore.getState().read(threadKey, task.id),
          bottomInset,
        );
      }}
    />
  );
}
