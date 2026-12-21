import type { EnvironmentId, McpHealth, McpHealthInput, McpServerConfig } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type Status = McpHealth | "checking";

export function useMcpHealth(
  environmentId: EnvironmentId,
  input: McpHealthInput,
  config: McpServerConfig | undefined,
  signIn: string,
  check: (
    target: { environmentId: EnvironmentId; input: McpHealthInput },
    signal: AbortSignal,
  ) => Promise<McpHealth | null>,
) {
  const { server, projectId } = input;
  const [revision, setRevision] = useState(0);
  const requested = useRef({ revision, signIn });
  const [last, setLast] = useState<{
    environmentId: EnvironmentId;
    server: string;
    projectId: McpHealthInput["projectId"];
    transport: McpServerConfig["transport"];
    signIn: string;
    revision: number;
    status: McpHealth | null;
  }>();
  const request = useEffectEvent(check);
  const transport = config?.enabled ? config.transport : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the remote probe connection only while this exact server row is mounted.
  useEffect(() => {
    if (!transport) return;
    const controller = new AbortController();
    const refresh = revision !== requested.current.revision || signIn !== requested.current.signIn;
    requested.current = { revision, signIn };
    const target = {
      environmentId,
      input: { server, ...(projectId === undefined ? {} : { projectId }), refresh },
    };
    void request(target, controller.signal).then((status) => {
      if (!controller.signal.aborted)
        setLast({ environmentId, server, projectId, transport, signIn, revision, status });
    });
    return () => controller.abort();
  }, [environmentId, server, projectId, transport, signIn, revision]);
  const status: Status | null = !config?.enabled
    ? null
    : last?.environmentId === environmentId &&
        last.projectId === projectId &&
        last.server === server &&
        last.transport === transport &&
        last.signIn === signIn &&
        last.revision === revision
      ? last.status
      : "checking";
  return { status, refresh: () => setRevision((value) => value + 1) };
}

function healthLabel(status: Status, gt: ReturnType<typeof useGT>) {
  switch (status) {
    case "checking":
      return gt`Checking…`;
    case "available":
      return gt`Available`;
    case "start-failed":
      return gt`Command not found or could not start`;
    case "exited":
      return gt`Server process exited unexpectedly`;
    case "timeout":
      return gt`Health check timed out`;
    case "network":
      return gt`Could not connect to the server`;
    case "http-error":
      return gt`Server returned an HTTP error`;
    case "auth":
      return gt`Authentication required`;
    case "insecure":
      return gt`Cannot check this address securely`;
    case "handshake":
      return gt`MCP handshake failed`;
    case "disabled":
      return gt`Turned off`;
    case "unknown":
      return gt`Health check unavailable`;
  }
}

export function McpHealthBadge({
  status,
  refresh,
  label,
  detail,
}: {
  status: Status;
  refresh: () => void;
  label?: string | undefined;
  detail?: string | undefined;
}) {
  const gt = useGT();
  const message = healthLabel(status, gt);
  const pending = status === "checking";
  const neutral = pending || status === "unknown" || status === "disabled";
  const hint = [message, detail, pending ? null : gt`Check again`].filter(Boolean).join(" · ");
  return (
    <SharedTooltipTrigger
      label={hint}
      render={
        <button
          type="button"
          aria-label={hint}
          aria-busy={pending}
          aria-disabled={pending}
          data-mcp-health={status}
          onClick={() => {
            if (!pending) refresh();
          }}
          className="inline-flex max-w-36 cursor-pointer items-center gap-1.5 rounded-xs text-xs leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-busy:cursor-progress"
        />
      }
    >
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          neutral
            ? "bg-muted-foreground/45"
            : status === "available"
              ? "bg-success"
              : "bg-destructive",
        )}
      />
      <span className="truncate">{status === "available" ? (label ?? message) : message}</span>
    </SharedTooltipTrigger>
  );
}
