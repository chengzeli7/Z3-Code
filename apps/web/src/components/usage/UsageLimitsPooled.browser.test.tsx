import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  UsageLimitSourceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  it("names the managed connections it covers", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "Z3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex CLI subscription login to see limits here.",
        ),
      )
      .toBeVisible();
  });
});

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    function account(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
      return {
        ...managedChatGpt(instanceId, instanceId),
        usageLimits: {
          checkedAt,
          windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt }],
        },
      };
    }
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              account("Work", 20, "2026-10-25T17:00:00.000Z"),
              account("Personal", 60, "2026-10-25T18:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    await expect.element(screen.getByText("↻ +30%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("↻ +30% in 30m")).toBeVisible();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:00:00Z")} />,
    );
    await expect.element(screen.getByText(/^↻ \+\d+%$/)).not.toBeInTheDocument();
  });
});

it("lists each pooled reset credit with its own expiry only while credits remain", async () => {
  function presentation(work: readonly string[], personal?: readonly string[]) {
    const account = (name: string, expiries?: readonly string[]): ServerProvider => ({
      ...managedChatGpt(name, name),
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "weekly",
            label: "Weekly",
            kind: "weekly",
            usedPercent: 48,
            resetsAt: "2026-10-29T16:00:00.000Z",
          },
        ],
        ...(expiries === undefined
          ? {}
          : {
              resetCredits: {
                availableCount: expiries.length,
                expiries: expiries.map((expiresAt) => ({ expiresAt })),
              },
            }),
      },
    });
    return new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [account("Work", work), account("Personal", personal)],
          },
        },
      ],
    ]);
  }
  const now = Date.parse(checkedAt);
  const soon = "2026-10-28T16:00:00.000Z";
  const later = "2026-11-20T16:00:00.000Z";
  await using screen = await render(
    <UsageLimitsPooled presentations={presentation([later])} now={now} />,
  );

  await expect.element(screen.getByText("1 reset credit", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("26d 0h left", { exact: true })).toBeVisible();

  await screen.rerender(
    <UsageLimitsPooled presentations={presentation([later], [soon, later])} now={now} />,
  );
  await expect.element(screen.getByText("3 reset credits", { exact: true })).toBeVisible();
  const left = screen.getByText(/^\d+d \d+h left$/);
  expect(left.elements().map((element) => element.textContent)).toEqual([
    "3d 0h left",
    "26d 0h left",
    "26d 0h left",
  ]);
  expect(left.elements()[0]?.className).toContain("text-warning");

  await screen.rerender(<UsageLimitsPooled presentations={presentation([])} now={now} />);
  await expect.element(screen.getByText(/\d+ reset credits?$/)).not.toBeInTheDocument();
  await expect.element(screen.getByText("Weekly", { exact: true })).toBeVisible();
});

describe("UsageLimitsPooled HTTP quota sources", () => {
  it("renders standalone HTTP quota windows as pooled-style cards without duplicating identical headings", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("http-custom-router"),
                kind: "http" as const,
                label: "Custom Router",
                checkedAt,
                accounts: [],
                quotaAccounts: [
                  {
                    id: "custom-router",
                    label: "Custom Router",
                    windows: [
                      {
                        id: "daily",
                        kind: "other" as const,
                        label: "今日 $12/$200",
                        usedPercent: 6,
                        resetsAt: "2026-10-25T20:00:00.000Z",
                      },
                      {
                        id: "weekly",
                        kind: "weekly" as const,
                        label: "本周 $920/$1000",
                        usedPercent: 92,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);

    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    expect(screen.getByText("Custom Router", { exact: true }).elements()).toHaveLength(1);
    await expect.element(screen.getByText("今日 $12/$200", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("94%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("resets in 4h 0m", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("本周 $920/$1000", { exact: true })).toBeVisible();
    const lowPercent = screen.getByText("8%", { exact: true });
    await expect.element(lowPercent).toBeVisible();
    expect(lowPercent.element().className).toContain("text-error-foreground");
    await expect
      .element(
        screen.getByRole("button", {
          name: /Custom Router · 今日 \$12\/\$200: 94% left, resets in 4h 0m/,
        }),
      )
      .toBeVisible();
  });

  it("shows account subheadings when an HTTP quota source reports multiple accounts", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("http-team"),
                kind: "http" as const,
                label: "Team Quotas",
                checkedAt,
                accounts: [],
                quotaAccounts: [
                  {
                    id: "alpha",
                    label: "Alpha",
                    windows: [
                      { id: "daily", kind: "other" as const, label: "Daily", usedPercent: 85 },
                    ],
                  },
                  {
                    id: "beta",
                    label: "Beta",
                    windows: [
                      { id: "weekly", kind: "weekly" as const, label: "Weekly", usedPercent: 20 },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);

    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect.element(screen.getByRole("heading", { name: "Team Quotas" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Alpha" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Beta" })).toBeVisible();
    const warningPercent = screen.getByText("15%", { exact: true });
    await expect.element(warningPercent).toBeVisible();
    expect(warningPercent.element().className).toContain("text-warning-foreground");
  });

  it("keeps a single HTTP quota environment unprefixed between provider pools", async () => {
    const providerWithWindow = (
      instanceId: string,
      driver: "codex" | "antigravity",
      windowId: string,
    ): ServerProvider => ({
      ...managedChatGpt(instanceId, instanceId),
      driver: ProviderDriverKind.make(driver),
      usageLimits: {
        checkedAt,
        windows: [{ id: windowId, kind: "weekly", label: "Weekly", usedPercent: 25 }],
      },
    });
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Z3 Code" } },
          serverConfig: {
            providers: [
              providerWithWindow("codex", "codex", "weekly"),
              providerWithWindow("antigravity", "antigravity", "gemini-weekly"),
            ],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("http-custom-router"),
                kind: "http" as const,
                label: "Kaon Router",
                checkedAt,
                accounts: [],
                quotaAccounts: [
                  {
                    id: "custom-router",
                    label: "Kaon Router",
                    windows: [
                      {
                        id: "daily",
                        kind: "other" as const,
                        label: "今日 $12/$200",
                        usedPercent: 6,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
      [
        EnvironmentId.make("air"),
        {
          entry: { target: { label: "Air" } },
          serverConfig: { providers: [], usageLimitSources: [] },
        },
      ],
    ]);

    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    const headings = screen
      .getByRole("heading", { level: 2 })
      .elements()
      .map((element) => element.textContent?.trim());
    expect(headings).toEqual(["Codex", "Kaon Router", "Antigravity"]);
  });

  it("assigns distinct vibrant energy-bar palettes by provider, Antigravity model family, and HTTP quota window", async () => {
    const codex: ServerProvider = {
      ...managedChatGpt("codex", "Codex"),
      driver: ProviderDriverKind.make("codex"),
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 6,
            resetsAt: "2026-10-30T16:00:00.000Z",
          },
        ],
      },
    };
    const antigravity: ServerProvider = {
      ...managedChatGpt("antigravity", "Antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 2,
            resetsAt: "2026-10-25T20:27:00.000Z",
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT models · 5-hour",
            usedPercent: 47,
            resetsAt: "2026-10-25T17:40:00.000Z",
          },
        ],
      },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [codex, antigravity],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("http-custom-router"),
                kind: "http" as const,
                label: "Custom Router",
                checkedAt,
                accounts: [],
                quotaAccounts: [
                  {
                    id: "custom-router",
                    label: "Custom Router",
                    windows: [
                      {
                        id: "daily",
                        kind: "other" as const,
                        label: "今日 $0.16 / $200",
                        usedPercent: 0,
                        resetsAt: "2026-10-26T00:00:00.000Z",
                      },
                      {
                        id: "weekly",
                        kind: "weekly" as const,
                        label: "本周 $0.57 / $1000",
                        usedPercent: 1,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);

    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    const groupPalettes = Array.from(
      screen.container.querySelectorAll<HTMLElement>("h2[data-limit-palette]"),
    ).map((element) => element.dataset.limitPalette);
    expect(groupPalettes).toEqual(["codex", "http-daily", "antigravity-gemini"]);

    const cardPalettes = Array.from(
      screen.container.querySelectorAll<HTMLElement>("div[data-limit-palette]"),
    ).map((element) => element.dataset.limitPalette);
    expect(cardPalettes).toEqual([
      "codex",
      "http-daily",
      "http-weekly",
      "antigravity-gemini",
      "antigravity-claude-gpt",
    ]);

    const barGradients = new Map(
      Array.from(screen.container.querySelectorAll<HTMLElement>("[data-limit-bar]")).map(
        (element) => [element.dataset.limitBar, getComputedStyle(element).backgroundImage],
      ),
    );
    expect(barGradients.get("codex")).toContain("linear-gradient");
    expect(barGradients.get("http-daily")).toContain("linear-gradient");
    expect(barGradients.get("http-weekly")).toContain("linear-gradient");
    expect(barGradients.get("antigravity-gemini")).toContain("linear-gradient");
    expect(barGradients.get("antigravity-claude-gpt")).toContain("linear-gradient");
    expect(barGradients.get("antigravity-gemini")).not.toBe(
      barGradients.get("antigravity-claude-gpt"),
    );
    expect(barGradients.get("http-daily")).not.toBe(barGradients.get("http-weekly"));
    expect(barGradients.get("codex")).not.toBe(barGradients.get("antigravity-gemini"));
  });
});
