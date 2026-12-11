import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rootImportRule = createOxlintRuleHarness("t3code/no-shared-barrel");
const barrelFileRule = createOxlintRuleHarness("t3code/no-shared-barrel", {
  filename: "packages/shared/src/index.ts",
});

describe("t3code/no-shared-barrel", () => {
  rootImportRule.valid(
    "allows explicit subpath imports from @t3tools/shared",
    `
      import { formatBytes } from "@t3tools/shared/formatBytes";
      export { formatBytes };
    `,
  );

  rootImportRule.invalid(
    "reports root barrel import of @t3tools/shared",
    `import { formatBytes } from "@t3tools/shared";`,
  );

  rootImportRule.invalid(
    "reports relative import of packages/shared/src/index",
    `import { formatBytes } from "../../packages/shared/src/index.ts";`,
  );

  barrelFileRule.invalid(
    "reports creating a packages/shared/src/index.ts barrel file",
    `export { formatBytes } from "./formatBytes.ts";`,
  );
});
