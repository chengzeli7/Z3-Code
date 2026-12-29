import { it as test } from "@effect/vitest";
import { describe, expect, it, vi } from "vite-plus/test";
import { createTitleResolver, feishuPrefix, parseSmartLink } from "@t3tools/shared/smartLinks";
import { makeSmartLinks, metadataArgs } from "./smartLinks.ts";
import { ProcessRunner } from "./processRunner.ts";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";

describe("smart link metadata", () => {
  it.each([
    "http://kaonai.feishu.cn/docx/A",
    "https://other.feishu.cn/wiki/A",
    "https://kaonai.feishu.cn.evil.test/docx/A",
    "https://kaonai.feishu.cn@evil.test/docx/A",
    "https://kaonai.feishu.cn:443/docx/A",
    "https://KAONAI.feishu.cn/docx/A",
    ...[
      "docx/../wiki/A",
      "wiki//evil.test",
      "docx/%2e%2e",
      "docx/A\\B",
      "file/A",
      "docx/A;id",
      "wiki/A\n",
    ].map((path) => feishuPrefix + path),
  ])("never invokes a provider for %s", async (url) => {
    const load = vi.fn(async () => "unexpected");
    expect(await createTitleResolver(load)(url)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it.each([
    ["docx", "docx"],
    ["sheets", "sheet"],
    ["base", "bitable"],
    ["slides", "slides"],
    ["wiki", "wiki"],
  ])("only sends a token for %s", (kind, type) => {
    const link = parseSmartLink(
      feishuPrefix + kind + "/AbCd12?redirect=https://evil.test#fragment",
    )!;
    expect(link.kind).toBe(kind);
    const args = metadataArgs(link);
    expect(args.slice(-4)).toEqual(["--as", "user", "--format", "json"]);
    expect(args.slice(0, -4)).toEqual(
      kind === "wiki"
        ? ["wiki", "spaces", "get_node", "--token", "AbCd12"]
        : [
            "drive",
            "metas",
            "batch_query",
            "--data",
            JSON.stringify({ request_docs: [{ doc_token: "AbCd12", doc_type: type }] }),
          ],
    );
  });

  it("coalesces concurrent links and expires successful and failed results", async () => {
    vi.useFakeTimers();
    try {
      const url = feishuPrefix + "wiki/ABC";
      const load = vi.fn(async () => " Title ").mockRejectedValueOnce(new Error("offline"));
      const resolve = createTitleResolver(load);
      expect(await Promise.all([resolve(url), resolve(url + "#part")])).toEqual([null, null]);
      expect(await resolve(url + "?x")).toBeNull();
      expect(load).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(16000);
      expect(await resolve(url)).toBe("Title");
      expect(await resolve(url + "/")).toBe("Title");
      expect(load).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(300001);
      expect(await resolve(url)).toBe("Title");
      expect(load).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

test.effect("deduplicates backend work and handles invalid CLI output", () =>
  Effect.gen(function* () {
    let calls = 0;
    const run = vi.fn(() =>
      Effect.succeed({
        stdout: ++calls === 1 ? '{"ok":true,"data":{"metas":[{"title":"Notes"}]}}' : "invalid",
        code: ChildProcessSpawner.ExitCode(0),
        stderr: "",
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
    );
    const resolve = yield* makeSmartLinks().pipe(Effect.provideService(ProcessRunner, { run }));
    const url = feishuPrefix + "docx/A";
    expect(
      yield* Effect.all([resolve(url), resolve(url + "?a")], { concurrency: "unbounded" }),
    ).toEqual(["Notes", "Notes"]);
    expect(yield* resolve(url + "#x")).toBe("Notes");
    expect(run).toHaveBeenCalledTimes(1);
    expect(yield* resolve(feishuPrefix + "wiki/B")).toBeNull();
    expect(yield* resolve("https://example.com")).toBeNull();
    expect(run).toHaveBeenCalledTimes(2);
  }),
);
