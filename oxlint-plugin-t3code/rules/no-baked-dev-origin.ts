import { defineRule } from "@oxlint/plugins";
import * as Option from "effect/Option";

import { getPropertyName } from "../utils.ts";

const BAKED_ORIGIN_ENV_KEYS = new Set(["VITE_HTTP_URL", "VITE_WS_URL"]);

const isUndefinedValue = (node: unknown): boolean => {
  if (typeof node !== "object" || node === null) return false;
  if ("type" in node && node.type === "Identifier" && "name" in node && node.name === "undefined") {
    return true;
  }
  if ("type" in node && node.type === "Literal" && "value" in node && node.value === "") {
    return true;
  }
  return false;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow setting VITE_HTTP_URL or VITE_WS_URL in dev scripts or app code; dev must stay single-origin via Vite proxy.",
    },
  },
  create(context) {
    const report = (node: NonNullable<Parameters<typeof context.report>[0]["node"]>, key: string) =>
      context.report({
        node,
        message: `Do not set ${key} in dev code or scripts. Dev is single-origin through Vite proxy; baking localhost origins breaks remote browsers.`,
      });

    return {
      AssignmentExpression(node) {
        if (node.left.type !== "MemberExpression") return;
        const prop = getPropertyName(node.left.property);
        if (Option.isNone(prop) || !BAKED_ORIGIN_ENV_KEYS.has(prop.value)) return;
        if (isUndefinedValue(node.right)) return;
        report(node, prop.value);
      },
      Property(node) {
        if (node.parent.type !== "ObjectExpression") return;
        const prop = getPropertyName(node.key);
        if (Option.isNone(prop) || !BAKED_ORIGIN_ENV_KEYS.has(prop.value)) return;
        if (isUndefinedValue(node.value)) return;
        report(node, prop.value);
      },
    };
  },
});
