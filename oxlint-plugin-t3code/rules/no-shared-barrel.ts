import { defineRule } from "@oxlint/plugins";

const SHARED_BARREL_FILE_PATTERN =
  /(?:^|[/\\])packages[/\\]shared[/\\]src[/\\]index\.[cm]?[jt]sx?$/;
const SHARED_BARREL_IMPORT_PATTERN = /(?:^|\/)packages\/shared\/src\/index(?:\.[cm]?[jt]sx?)?$/;

const isForbiddenImport = (value: unknown): boolean =>
  typeof value === "string" &&
  (value === "@t3tools/shared" || SHARED_BARREL_IMPORT_PATTERN.test(value));

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow root barrel files or root barrel imports for packages/shared; use explicit subpath exports.",
    },
  },
  create(context) {
    const filename = context.filename ?? "";

    return {
      Program(node) {
        if (!SHARED_BARREL_FILE_PATTERN.test(filename)) return;
        context.report({
          node,
          message:
            "packages/shared must not define a root src/index barrel. Export individual modules via package.json subpaths instead.",
        });
      },
      ImportDeclaration(node) {
        if (!isForbiddenImport(node.source.value)) return;
        context.report({
          node: node.source,
          message:
            "Import from an explicit @t3tools/shared/* subpath instead of a packages/shared root barrel.",
        });
      },
      ExportAllDeclaration(node) {
        if (!isForbiddenImport(node.source.value)) return;
        context.report({
          node: node.source,
          message:
            "Re-export from an explicit @t3tools/shared/* subpath instead of a packages/shared root barrel.",
        });
      },
    };
  },
});
