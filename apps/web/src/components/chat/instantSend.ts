import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import {
  environmentSession,
  readEnvironmentScope,
  readEnvironmentScopeDenied,
} from "../../state/session";
import type { ChatMessage } from "../../types";

/**
 * A messenger-style send: the bubble lands at once and the message goes out when it can. These
 * are the ones still on their way, kept outside the view so leaving the chat does not hide them.
 */
const outgoing = new Map<ThreadId, ReadonlyArray<ChatMessage>>();
/** Resolves once the last instant send of a thread is through, so a photo keeps its place. */
const lastSend = new Map<ThreadId, Promise<void>>();

export function trackOutgoingMessage(threadId: ThreadId, message: ChatMessage) {
  // The view that made these previews revokes them when it goes.
  const attachments = message.attachments?.map((attachment) => {
    if (!("previewUrl" in attachment) || !attachment.previewUrl?.startsWith("blob:"))
      return attachment;
    const { previewUrl: _revoked, ...rest } = attachment;
    return rest;
  });
  outgoing.set(threadId, [
    ...(outgoing.get(threadId) ?? []),
    attachments ? { ...message, attachments } : message,
  ]);
  const turn = lastSend.get(threadId) ?? null;
  let finish = () => {};
  const sent = new Promise<void>((resolve) => (finish = resolve));
  lastSend.set(threadId, sent);
  return {
    /** Null when nothing sent earlier is still on its way. */
    turn,
    settle: () => {
      const rest = (outgoing.get(threadId) ?? []).filter((entry) => entry.id !== message.id);
      if (rest.length > 0) outgoing.set(threadId, rest);
      else outgoing.delete(threadId);
      if (lastSend.get(threadId) === sent) lastSend.delete(threadId);
      finish();
    },
  };
}

export function outgoingMessages(threadId: ThreadId): ChatMessage[] {
  return [...(outgoing.get(threadId) ?? [])];
}

/** Null while the environment takes messages. Otherwise resolves once it does again. */
export function environmentReconnection(environmentId: EnvironmentId): Promise<void> | null {
  const phase = environmentPresentations.connectionPhaseAtom(environmentId);
  const session = environmentSession.sessionStateAtom(environmentId);
  // A new connection asks again what it may do. Until it has, a command would be refused.
  const ready = () =>
    appAtomRegistry.get(phase) === "connected" &&
    (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      readEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope));
  if (ready()) return null;
  return new Promise((resolve) => {
    const check = () => {
      if (!ready()) return;
      for (const unsubscribe of subscriptions) unsubscribe();
      resolve();
    };
    const subscriptions = [
      appAtomRegistry.subscribe(phase, check),
      appAtomRegistry.subscribe(session, check),
    ];
  });
}
