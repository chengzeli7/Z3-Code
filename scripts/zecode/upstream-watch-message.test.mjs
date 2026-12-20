import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

import {
  cleanSummary,
  describeCommandFailure,
  feishuIdempotencyKey,
  feishuMessageId,
  reportExcerpt,
  reportParts,
} from "./upstream-watch-message.mjs";

const markdown = "建议挑选更新。\n\n**建议更新**\n\n- 修复长线程卡顿。";

describe("cleanSummary", () => {
  it("plain Markdown passes through unchanged", () => {
    expect(cleanSummary(markdown)).toBe(markdown);
  });

  it("unwraps each supported JSON field and skips empty fields", () => {
    for (const field of ["markdown", "text", "content"]) {
      const output = JSON.stringify({ markdown: "", [field]: markdown });
      expect(cleanSummary(output)).toBe(markdown);
    }
  });

  it("unwraps fenced and string-encoded JSON", () => {
    const fenced = "```json\n" + JSON.stringify({ markdown }) + "\n```";
    expect(cleanSummary(fenced)).toBe(markdown);
    expect(cleanSummary(JSON.stringify(fenced))).toBe(markdown);
  });

  it("normalizes real line breaks and converts headings to spaced bold text", () => {
    const input = "  # 结论\r\n建议挑选更新。\r\n\n\n### **建议更新** ###\n  - 修复长线程卡顿。  ";
    const expected = "**结论**\n\n" + markdown;
    expect(cleanSummary(input)).toBe(expected);
    expect(cleanSummary(expected)).toBe(expected);
  });

  it("expands escaped single-line output while preserving code spans and paths", () => {
    const code = "`\\r\\n` 与 `C:\\new`，也可用 C:\\release";
    const input = `结论\\n\\n### 建议更新\\r\\n- 保留 ${code}`;
    const expected = `结论\n\n**建议更新**\n\n- 保留 ${code}`;
    expect(cleanSummary(input)).toBe(expected);
    expect(cleanSummary(expected)).toBe(expected);
    expect(cleanSummary(JSON.stringify({ markdown: input }))).toBe(expected);
  });

  it("keeps partial heading emphasis balanced and accepts quoted Chinese prose", () => {
    const conclusion = '"全量更新" 是本版最稳妥的选择';
    expect(cleanSummary(`${conclusion}\n### **建议更新**（必看）`)).toBe(
      `${conclusion}\n\n**建议更新（必看）**`,
    );
    const quotedPath = '"C:\\new" 是新的目录';
    expect(cleanSummary(quotedPath)).toBe(quotedPath);
  });

  it("preserves command examples while removing code fences", () => {
    expect(
      cleanSummary("**下一步**\n\n```sh\nnode sync.mjs --tag v0.1.17\n```\n\n同步后验证。"),
    ).toBe("**下一步**\n\nnode sync.mjs --tag v0.1.17\n\n同步后验证。");
  });

  it("retains image alt text, removes separators, and rejects mention tags", () => {
    expect(cleanSummary("概览\n\n---\n\n![改动分布](https://example.com/report.png)")).toBe(
      "概览\n\n改动分布",
    );
    expect(cleanSummary('请 <at user_id="all">所有人</at> 阅读。')).toBeNull();
  });

  it("rejects malformed or unsupported JSON instead of delivering it", () => {
    for (const output of [
      '{"markdown":"截断',
      '"截断的 JSON\\n下一行',
      '{"answer":"其他信封"}',
      '[{"markdown":"数组"}]',
      '解释\n{"content":"裸露外壳"}',
      "```json\n{\n```",
      " ",
    ]) {
      expect(cleanSummary(output)).toBeNull();
    }
  });
});

it("normal sends reuse their existing key and explicit resends get distinct keys", () => {
  const report = "v0.1.17.md";
  const regularKey = feishuIdempotencyKey(report, false);
  expect(regularKey).toBe("zecode-upstream-v0.1.17.md");
  expect(feishuIdempotencyKey(report, false)).toBe(regularKey);
  const longReportName = `v0.1.17-${"extra".repeat(20)}.md`;
  expect(feishuIdempotencyKey(longReportName, false)).toBe(
    `zecode-upstream-${longReportName}`.slice(0, 50),
  );
  const resendKey = feishuIdempotencyKey(report, true);
  expect(resendKey).toHaveLength(50);
  expect(resendKey).not.toBe(regularKey);
  expect(resendKey).not.toBe(feishuIdempotencyKey(report, true));
});

it("resend loads the original report metadata and approved summary", () => {
  const rawReport = [
    "# T3 Code v0.1.17 upstream report",
    "",
    "- Release: https://github.com/pingdotgg/t3code/releases/tag/v0.1.17",
    "- Published: 2026-12-19T03:06:50Z",
    "- Z3 Code baseline: v0.1.16 (64fe9a63cd)",
    "- Range: 2562 commits, 34198 files changed",
    "",
    "## Changed areas",
    "- apps/server: 1358 files",
    "",
    "## Files Z3 Code also customized (732, likely merge conflicts)",
    "- apps/server/package.json",
  ].join("\n");
  const parts = reportParts(`${markdown}\n\n---\n\n${rawReport}`, "v0.1.17");
  expect(parts.rawReport).toBe(rawReport);
  expect(parts.savedSummary).toBe(markdown);
  expect(parts.baselineTag).toBe("v0.1.16");
  expect(parts.commitCount).toBe("2562");
  expect(parts.overlapCount).toBe("732");
  expect(reportParts(rawReport, "v0.1.17").savedSummary).toBeNull();
  expect(() => reportParts(rawReport, "v0.1.18")).toThrow(/Malformed/);
});

it("only records a successful Feishu receipt with a message ID", () => {
  const stdout = JSON.stringify({ ok: true, data: { message_id: "om_example123" } });
  expect(feishuMessageId({ status: 0, stdout })).toBe("om_example123");
  expect(feishuMessageId({ status: 1, stdout })).toBeNull();
  expect(feishuMessageId({ status: 0, stdout: '{"ok":true,"data":{}}' })).toBeNull();
  expect(
    feishuMessageId({ status: 0, stdout: '{"ok":true,"data":{"message_id":"oc_example123"}}' }),
  ).toBeNull();
});

it("truncates reports at the last complete UTF-8 line in the byte budget", () => {
  const report = "标题\n中文摘要\n尾行";
  expect(reportExcerpt(report, 9)).toBe("标题\n");
  expect(reportExcerpt(report, 6)).toBe("");
  expect(reportExcerpt(report, 100)).toBe(report);
});

it("preserves bounded diagnostics without credentials or recipient IDs", () => {
  const stderr = `Login expired (code 401), Authorization: Bearer sample-session; "access_token":"example-value"
    Authorization: Basic example-base64; recipient ou_example and configured account personal-recipient. ${"X".repeat(500)}`;
  const diagnostic = describeCommandFailure({ status: 1, stderr }, undefined, "personal-recipient");
  expect(diagnostic).toContain("exit 1");
  expect(diagnostic).toContain("Login expired (code 401)");
  expect(diagnostic).not.toMatch(
    /sample-session|example-value|example-base64|ou_example|personal-recipient/,
  );
  expect(diagnostic.split(" | ").at(-1)).toHaveLength(400);
  expect(describeCommandFailure({ status: 0 }, "Missing receipt.")).toBe(
    "exit 0 | Missing receipt.",
  );
  expect(describeCommandFailure({ error: { code: "ETIMEDOUT" } })).toBe("ETIMEDOUT");
});

it.each(["--force", "--resend"])("requires an explicit tag for %s", (flag) => {
  const script = NodeURL.fileURLToPath(new URL("./upstream-watch.mjs", import.meta.url));
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [script, flag, "--dry-run", "--no-summary"],
    {
      encoding: "utf8",
      timeout: 3000,
    },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("--resend and --force require --tag.");
});
