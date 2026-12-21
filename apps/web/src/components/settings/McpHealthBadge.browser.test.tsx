import { EnvironmentId, ProjectId, type McpHealth, type McpServerConfig } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { McpHealthBadge, useMcpHealth } from "./McpHealthBadge";
import "~/index.css";

it("checks the selected environment, ignores a late response and retries by keyboard-accessible button", async () => {
  const projectId = ProjectId.make("project");
  const config: McpServerConfig = {
    enabled: true,
    transport: { type: "stdio", command: "fixture", args: [], env: [] },
  };
  const first = Promise.withResolvers<McpHealth>();
  const second = Promise.withResolvers<McpHealth>();
  const check = vi
    .fn<Parameters<typeof useMcpHealth>[4]>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue("available");
  function Row({ environment }: { environment: string }) {
    const { status, refresh } = useMcpHealth(
      EnvironmentId.make(environment),
      { server: "fixture", projectId },
      config,
      "no-sign-in",
      check,
    );
    return status && <McpHealthBadge status={status} refresh={refresh} label="Local" />;
  }
  await using screen = await render(<Row environment="one" />);
  const badge = () => document.querySelector<HTMLButtonElement>("[data-mcp-health]")!;
  expect(badge().dataset.mcpHealth).toBe("checking");
  await screen.rerender(<Row environment="two" />);
  expect(check.mock.calls[0]?.[1].aborted).toBe(true);
  await act(async () => second.resolve("handshake"));
  await act(async () => first.resolve("available"));
  expect(badge().dataset.mcpHealth).toBe("handshake");
  expect(badge().querySelector(".bg-destructive")).not.toBeNull();
  expect(badge().ariaLabel).toContain("MCP");
  expect(badge().textContent).toContain("MCP");
  await act(async () => badge().click());
  expect(check.mock.calls.at(-1)?.[0]).toEqual({
    environmentId: "two",
    input: { server: "fixture", projectId, refresh: true },
  });
  expect(badge().querySelector(".bg-success")).not.toBeNull();
  expect(badge().textContent).toBe("Local");
  check.mockResolvedValueOnce(null);
  await screen.rerender(<Row environment="older-host" />);
  expect(check.mock.calls.at(-1)?.[0].input.refresh).toBe(false);
  expect(document.querySelector("[data-mcp-health]")).toBeNull();
});
