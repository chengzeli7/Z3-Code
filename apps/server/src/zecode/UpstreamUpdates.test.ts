import { describe, expect, it } from "@effect/vitest";

import { isNewerVersion, summaryFromWatchReport } from "./UpstreamUpdates.ts";

describe("isNewerVersion", () => {
  it("compares stable versions part by part", () => {
    expect(isNewerVersion("v0.1.14", "0.1.13")).toBe(true);
    expect(isNewerVersion("v0.2.0", "0.1.13")).toBe(true);
    expect(isNewerVersion("v0.1.13", "0.1.13")).toBe(false);
    expect(isNewerVersion("v0.1.9", "0.1.13")).toBe(false);
  });

  it("never offers a version it cannot parse", () => {
    expect(isNewerVersion("v0.1.14-nightly.1", "0.1.13")).toBe(false);
    expect(isNewerVersion("v0.1.14", "0.1.13-dev")).toBe(false);
  });
});

describe("summaryFromWatchReport", () => {
  it("keeps the summary above the raw report", () => {
    expect(
      summaryFromWatchReport("# 更新建议\n\n- 修复\n\n---\n\n# T3 Code v0.1.14 upstream report"),
    ).toBe("# 更新建议\n\n- 修复");
  });

  it("has no summary when the report starts with the raw report", () => {
    expect(summaryFromWatchReport("# T3 Code v0.1.14 upstream report\n\n- Release: x")).toBeNull();
  });
});
