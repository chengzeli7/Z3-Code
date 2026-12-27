import { describe, expect, it } from "vite-plus/test";
import {
  formatAppDisplayName,
  resolveServerBackedAppDisplayName,
  resolveWebAppStageLabel,
  resolveWindowTitle,
} from "./branding.logic";

describe("Z3 Code branding", () => {
  it.each([
    [undefined, false, "Beta", "Z3 Code"],
    [undefined, true, "Dev", "Z3 Code"],
    ["latest", false, "Latest", "Z3 Code"],
    ["nightly", false, "Nightly", "Z3 Code (Nightly)"],
  ] as const)(
    "keeps the channel for %s (development=%s)",
    (hostedAppChannel, development, stage, name) => {
      const stageLabel = resolveWebAppStageLabel({ hostedAppChannel, development });
      expect(stageLabel).toBe(stage);
      const appDisplayName = formatAppDisplayName({ baseName: "Z3 Code", stageLabel });
      expect(appDisplayName).toBe(name);
      expect(
        resolveWindowTitle({
          appDisplayName,
          projectTitle: null,
          threadTitle: "Beta notes",
          desktop: false,
        }),
      ).toBe(`Beta notes - ${name}`);
    },
  );

  it("preserves a nightly server override on a release client", () => {
    expect(
      resolveServerBackedAppDisplayName({
        baseName: "Z3 Code",
        fallbackDisplayName: "Z3 Code",
        fallbackStageLabel: "Beta",
        primaryServerVersion: "0.1.17-nightly.20261227.1",
      }),
    ).toBe("Z3 Code (Nightly)");
  });
});
