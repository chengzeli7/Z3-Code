import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const FORBIDDEN_ATTRIBUTION_PATTERNS: ReadonlyArray<{
  readonly label: string;
  readonly pattern: RegExp;
}> = [
  {
    label: "AI co-author trailer",
    pattern:
      /^\s*co-authored-by:\s*.*(?:claude|anthropic|codex|openai|gemini|antigravity|copilot|cursor|chatgpt|gpt-\d|sonnet|opus|haiku|bot\b|noreply@anthropic\.com|noreply@openai\.com)/im,
  },
  {
    label: "AI generation marker",
    pattern:
      /(?:^|\n)\s*(?:generated\s+(?:with|by)|created\s+with|authored\s+by|assisted\s+by|powered\s+by)\s+(?:claude|claude\s+code|codex|openai|gemini|antigravity|cursor|copilot|ai\b|llm\b)/im,
  },
  {
    label: "AI signature badge",
    pattern: /🤖\s*generated\s+with/im,
  },
];

export interface AttributionViolation {
  readonly label: string;
  readonly match: string;
}

export function findAiAttributionViolations(text: string): ReadonlyArray<AttributionViolation> {
  const violations: Array<AttributionViolation> = [];
  for (const rule of FORBIDDEN_ATTRIBUTION_PATTERNS) {
    const matched = text.match(rule.pattern);
    if (matched) {
      violations.push({
        label: rule.label,
        match: matched[0].trim(),
      });
    }
  }
  return violations;
}

const isEntrypoint =
  process.argv[1] !== undefined && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url;

if (isEntrypoint) {
  const targetPath = process.argv[2];
  if (!targetPath) {
    process.stderr.write("Usage: node scripts/check-no-ai-attribution.ts <message-file>\n");
    process.exitCode = 2;
  } else {
    const content = NodeFS.readFileSync(targetPath, "utf8");
    const violations = findAiAttributionViolations(content);
    if (violations.length > 0) {
      for (const violation of violations) {
        process.stderr.write(`Commit message rejected (${violation.label}): ${violation.match}\n`);
      }
      process.exitCode = 1;
    }
  }
}
