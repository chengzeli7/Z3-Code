// Strip bindings before assigning positional status and title fields in either ledger.
export function parseTodoFields(body: string) {
  let target: string | undefined;
  const fields: string[] = [];
  for (const column of body.trim().split(/\s+\|\s+|\|(?=\s*threadId:)/)) {
    const field = column.trim();
    const binding = /(?:^|\s)threadId:\s*(\S*)/.exec(field);
    if (!binding) {
      fields.push(field);
      continue;
    }
    if (binding[1]) target = binding[1];
    const visible = field.slice(0, binding.index).trimEnd();
    if (visible) fields.push(visible);
  }
  return { fields, target };
}

// Require a standalone ID, brackets or a separator so "T3 Code" remains a name.
// Keep the marker syntax in sync with Dot's dispatch preflight.
const ledgerMarker =
  /^[【[]?(T\d+)(?:-R\d+)?(?:[】\]](?:[ \t]*[·:：])?|[ \t]*(?:$|[\r\n·:：]|-[ \t]))/i;

export function managerLedgerMarker(value: string | null | undefined) {
  const match = value && ledgerMarker.exec(value);
  return match ? { id: match[1]!.toUpperCase(), length: match[0].length } : undefined;
}

// A receipt can outlive its child thread. Older delegates used a truncated copy
// of the prompt as their title, including the coordinator's first line.
export function managerTaskTitle(value: string | null | undefined, prompt?: string) {
  const line = value
    ?.trim()
    .split(/[\r\n\u2028\u2029]/, 1)[0]
    ?.trim();
  if (!line || /@pipeline\b/i.test(line)) return undefined;
  const name = line.replace(ledgerMarker, "").trim();
  if (
    !name ||
    /^(?:thread|command|node|run|task|mcp)(?::|%3a)(?!\s)|^background stage:|^original brief:/i.test(
      name,
    ) ||
    /^(?:[a-f\d]{16,64}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(name) ||
    (prompt !== undefined &&
      line.length > 48 &&
      (line.length > 96 || line.endsWith("...") || prompt.trimStart().startsWith(line)))
  )
    return undefined;
  return name;
}

// Only an explicitly labelled heading is a name. Never promote an instruction.
export function managerBriefTitle(prompt: string) {
  const brief = prompt
    .trimStart()
    .replace(/^@pipeline [^\r\n]*[\r\n]+/i, "")
    .trimStart();
  const name = /^(?:任务标题|任务名称|标题|title)[ \t]*[:：][ \t]*([^\r\n]+)/i.exec(brief)?.[1];
  return name && name.length <= 48 ? managerTaskTitle(name) : undefined;
}
