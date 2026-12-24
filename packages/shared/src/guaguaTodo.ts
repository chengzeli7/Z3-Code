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
