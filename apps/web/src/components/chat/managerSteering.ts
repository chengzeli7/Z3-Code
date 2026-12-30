import type { ModelSelection } from "@t3tools/contracts";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import { modelSelectionsEqual } from "@t3tools/shared/model";

export type ManagerSteering =
  | "queue"
  | {
      readonly modelSelection: ModelSelection;
      readonly acceptsAttachments: boolean;
      readonly pending: boolean;
    };

/** Check both the visible draft and the final submission, including idle auto sends. */
export function managerDraftCanSteer(
  steering: ManagerSteering,
  selection: ModelSelection,
  text: string,
  hasAttachments: boolean,
  freshContext: boolean,
) {
  return (
    steering !== "queue" &&
    modelSelectionsEqual(steering.modelSelection, selection) &&
    !freshContext &&
    (hasAttachments ? steering.acceptsAttachments : !isSlashCommand({ text, attachments: [] }))
  );
}
