import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-repos-import");

describe("t3code/no-repos-import", () => {
  rule.valid(
    "allows normal package and relative imports",
    `
      import * as Effect from "effect/Effect";
      import { formatBytes } from "@t3tools/shared/formatBytes";
      export const prefix = ".repos/effect";
    `,
  );

  rule.invalid(
    "reports static import from .repos/",
    `import { foo } from "../../.repos/effect/packages/effect/src/index.ts";`,
  );

  rule.invalid(
    "reports re-export from .repos/",
    `export * from "../.repos/alchemy-effect/src/index.ts";`,
  );

  rule.invalid(
    "reports dynamic import from .repos/",
    `export const load = () => import("./.repos/effect/mod.ts");`,
  );

  rule.invalid(
    "reports require from .repos/",
    `export const mod = require("../.repos/effect/index.cjs");`,
  );
});
