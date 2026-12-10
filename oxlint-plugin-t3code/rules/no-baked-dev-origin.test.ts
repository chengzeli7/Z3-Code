import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-baked-dev-origin");

describe("t3code/no-baked-dev-origin", () => {
  rule.valid(
    "allows reading or clearing VITE_HTTP_URL and VITE_WS_URL",
    `
      const url = import.meta.env.VITE_HTTP_URL?.trim();
      const env: Record<string, string | undefined> = { VITE_HTTP_URL: undefined, VITE_WS_URL: "" };
      delete env.VITE_HTTP_URL;
      export { url, env };
    `,
  );

  rule.invalid(
    "reports assigning VITE_HTTP_URL",
    `
      const env: Record<string, string> = {};
      env.VITE_HTTP_URL = "http://127.0.0.1:13773";
    `,
  );

  rule.invalid(
    "reports baking VITE_WS_URL into an env object",
    `export const env = { VITE_WS_URL: "ws://127.0.0.1:13773" };`,
  );
});
