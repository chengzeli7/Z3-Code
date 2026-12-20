import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanSummary,
  feishuIdempotencyKey,
  feishuMessageId,
  reportParts,
} from "./upstream-watch-message.mjs";

const markdown = "建议挑选更新。\n\n**建议更新**\n\n- 修复长线程卡顿。";

test("plain Markdown passes through unchanged", () => {
  assert.equal(cleanSummary(markdown), markdown);
});

test("unwraps each supported JSON field and skips empty fields", () => {
  for (const field of ["markdown", "text", "content"]) {
    const output = JSON.stringify({ markdown: "", [field]: markdown });
    assert.equal(cleanSummary(output), markdown);
  }
});

test("unwraps fenced and string-encoded JSON", () => {
  const fenced = "```json\n" + JSON.stringify({ markdown }) + "\n```";
  assert.equal(cleanSummary(fenced), markdown);
  assert.equal(cleanSummary(JSON.stringify(fenced)), markdown);
});

test("normalizes escaped line breaks and converts headings to spaced bold text", () => {
  const input = "  # 结论\r\n建议挑选更新。\\r\\n\\n\\n### **建议更新** ###\n  - 修复长线程卡顿。  ";
  const expected = "**结论**\n\n" + markdown;
  assert.equal(cleanSummary(input), expected);
  assert.equal(cleanSummary(expected), expected);
});

test("rejects malformed or unsupported JSON instead of delivering it", () => {
  for (const output of [
    '{"markdown":"截断',
    '{"answer":"其他信封"}',
    '[{"markdown":"数组"}]',
    '解释\n{"content":"裸露外壳"}',
    "```json\n{\n```",
    " ",
  ]) {
    assert.equal(cleanSummary(output), null);
  }
});

test("normal sends reuse their existing key and explicit resends get distinct keys", () => {
  const report = "v0.1.17.md";
  const regularKey = feishuIdempotencyKey(report, false);
  assert.equal(regularKey, "zecode-upstream-v0.1.17.md");
  assert.equal(feishuIdempotencyKey(report, false), regularKey);
  const resendKey = feishuIdempotencyKey(report, true);
  assert.ok(resendKey.length <= 50);
  assert.notEqual(resendKey, regularKey);
  assert.notEqual(resendKey, feishuIdempotencyKey(report, true));
});

test("resend loads the original report metadata and approved summary", () => {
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
  assert.equal(parts.rawReport, rawReport);
  assert.equal(parts.savedSummary, markdown);
  assert.equal(parts.baselineTag, "v0.1.16");
  assert.equal(parts.commitCount, "2562");
  assert.equal(parts.overlapCount, "732");
  assert.equal(reportParts(rawReport, "v0.1.17").savedSummary, null);
  assert.throws(() => reportParts(rawReport, "v0.1.18"), /Malformed/);
});

test("only records a successful Feishu receipt with a message ID", () => {
  const stdout = JSON.stringify({ ok: true, data: { message_id: "om_example123" } });
  assert.equal(feishuMessageId({ status: 0, stdout }), "om_example123");
  assert.equal(feishuMessageId({ status: 1, stdout }), null);
  assert.equal(feishuMessageId({ status: 0, stdout: '{"ok":true,"data":{}}' }), null);
});
