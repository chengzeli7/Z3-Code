import { defineRule } from "@oxlint/plugins";

const REPOS_IMPORT_PATTERN = /(?:^|\/)\.repos(?:\/|$)/;

const isReposSpecifier = (value: unknown): value is string =>
  typeof value === "string" && REPOS_IMPORT_PATTERN.test(value);

const getLiteralString = (node: unknown): string | undefined => {
  if (typeof node !== "object" || node === null) return undefined;
  if (!("type" in node) || node.type !== "Literal") return undefined;
  if (!("value" in node) || typeof node.value !== "string") return undefined;
  return node.value;
};

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow importing from vendored read-only reference repositories under .repos/.",
    },
  },
  create(context) {
    const report = (node: NonNullable<Parameters<typeof context.report>[0]["node"]>) =>
      context.report({
        node,
        message:
          "Do not import from .repos/. Files under .repos/ are vendored read-only references, not runtime or type dependencies.",
      });

    return {
      ImportDeclaration(node) {
        if (isReposSpecifier(node.source.value)) report(node.source);
      },
      ExportNamedDeclaration(node) {
        if (node.source && isReposSpecifier(node.source.value)) report(node.source);
      },
      ExportAllDeclaration(node) {
        if (isReposSpecifier(node.source.value)) report(node.source);
      },
      ImportExpression(node) {
        const specifier = getLiteralString(node.source);
        if (isReposSpecifier(specifier)) report(node.source);
      },
      CallExpression(node) {
        if (node.callee.type !== "Identifier" || node.callee.name !== "require") return;
        const firstArg = node.arguments[0];
        if (!firstArg) return;
        const specifier = getLiteralString(firstArg);
        if (isReposSpecifier(specifier)) report(firstArg);
      },
    };
  },
});
