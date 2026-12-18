import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import { describe, expect, it } from "vite-plus/test";

import { readBringToChatLink } from "./bringToChatLink";
import {
  buildGuaguaCardContextRecord,
  resolveGuaguaAutoDismissChoice,
  withGuaguaCardReference,
} from "./guaguaCardQuote";

const ENV_ID = "00000000-0000-4000-8000-000000000001";
const MANAGER_THREAD_ID =
  "mcp:launch:0000000000000000000000000000000000000000000000000000000000000001";

function atollLink(params: Record<string, string>): string {
  const search = new URLSearchParams(params).toString();
  return `t3code-dev://threads/${ENV_ID}/${encodeURIComponent(MANAGER_THREAD_ID)}?${search}`;
}

describe("readBringToChatLink", () => {
  it("turns an Atoll todo deep link into a quote card on the manager thread", () => {
    const appPath = promptLinkAppPath(
      atollLink({
        bring: "atoll-todo",
        bringId: "T081",
        bringTitle: "打通 Atoll 深链",
        bringLabel: "Atoll 待办 · Z3",
        bringStatus: "在途派活 · 开发中",
        bringSummary: "【Z3 Code】打通 Atoll 深链直达桌面端",
      }),
    );
    expect(appPath).not.toBeNull();

    const result = readBringToChatLink(appPath!);

    expect(result.appPath).toBe(`/${ENV_ID}/${encodeURIComponent(MANAGER_THREAD_ID)}`);
    expect(result.threadKey).toBe(`${ENV_ID}:${MANAGER_THREAD_ID}`);
    expect(result.card).toEqual({
      code: "T081",
      cardKind: "other",
      title: "打通 Atoll 深链",
      runId: "atoll",
      questionName: "atoll-todo:T081",
      targetLabel: "Atoll 待办 · Z3",
      statusSummary: "在途派活 · 开发中",
      summary: "【Z3 Code】打通 Atoll 深链直达桌面端",
    });
  });

  it("builds the same guagua-card context the rail's Bring to chat sends, without auto-dismiss", () => {
    const appPath = promptLinkAppPath(
      atollLink({
        bring: "atoll-alert",
        bringId: "z3-1765958400000-abc123",
        bringCode: "完工",
        bringTitle: "✅ 定时器修复已合入",
        bringSummary: "子线程完工，等你验收",
      }),
    );
    const { card } = readBringToChatLink(appPath!);
    expect(card).not.toBeNull();
    expect(card!.cardKind).toBe("alert");
    expect(resolveGuaguaAutoDismissChoice(card!)).toBeNull();

    const record = buildGuaguaCardContextRecord(card!);
    expect(record.kind).toBe("guagua-card");
    expect(record.label).toBe("卡片 完工 · ✅ 定时器修复已合入");
    expect(withGuaguaCardReference("帮我看下", record)).toContain(record.contextId);
  });

  it("reads the exact link external todo sync writes (raw colons in the thread id)", () => {
    const link =
      `t3code-dev://threads/${ENV_ID}/${MANAGER_THREAD_ID}?bring=atoll-todo&bringId=T161` +
      "&bringTitle=%E7%BB%99%E5%91%A8%E6%9C%AB%E7%BB%B4%E6%8A%A4%E8%84%9A%E6%9C%AC%E5%8A%A0%E5%85%A5%E2%80%A6" +
      "&bringCode=T161&bringLabel=Atoll%20%E5%BE%85%E5%8A%9E%20%C2%B7%20Z3%20Dot";
    const appPath = promptLinkAppPath(link);
    expect(appPath).not.toBeNull();
    const result = readBringToChatLink(appPath!);
    expect(result.appPath).toBe(`/${ENV_ID}/${MANAGER_THREAD_ID}`);
    expect(result.threadKey).toBe(`${ENV_ID}:${MANAGER_THREAD_ID}`);
    expect(result.card?.title).toBe("给周末维护脚本加入…");
    expect(result.card?.targetLabel).toBe("Atoll 待办 · Z3 Dot");
  });

  it("leaves links without bring parameters untouched", () => {
    const appPath = `/${ENV_ID}/thread-1?prompt=hello`;
    expect(readBringToChatLink(appPath)).toEqual({ appPath, threadKey: null, card: null });
  });

  it("drops malformed bring parameters but keeps other query parameters", () => {
    const result = readBringToChatLink(
      `/${ENV_ID}/thread-1?prompt=hi&bring=unknown&bringId=T1&bringTitle=x`,
    );
    expect(result).toEqual({
      appPath: `/${ENV_ID}/thread-1?prompt=hi`,
      threadKey: null,
      card: null,
    });

    expect(readBringToChatLink(`/${ENV_ID}/thread-1?bring=atoll-todo&bringId=T1`).card).toBeNull();
    expect(readBringToChatLink(`/new?bring=atoll-todo&bringId=T1&bringTitle=x`).card).toBeNull();
  });

  it("strips hidden characters and bounds field lengths", () => {
    const { card } = readBringToChatLink(
      `/${ENV_ID}/thread-1?${new URLSearchParams({
        bring: "atoll-todo",
        bringId: "T2",
        bringTitle: `a\u200Bb${"x".repeat(400)}`,
      }).toString()}`,
    );
    expect(card?.title.startsWith("abx")).toBe(true);
    expect(card?.title.length).toBe(200);
    expect(card?.title.endsWith("…")).toBe(true);
  });
});
