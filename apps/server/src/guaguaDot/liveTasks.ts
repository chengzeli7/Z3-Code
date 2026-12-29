import * as NodeSqlite from "node:sqlite";

// No external titles, answers, messages or task notes enter a provider instruction.
export function liveTasks(file: string): string {
  const db = new NodeSqlite.DatabaseSync(file, { readOnly: true, timeout: 50 });
  try {
    db.exec("BEGIN");
    const rows = db
      .prepare(`
      SELECT id, version, CASE phase WHEN 'dispatch' THEN 'unknown' ELSE phase END AS phase, updated_at FROM rail
      UNION ALL
      SELECT id, version, intent AS phase, updated_at FROM tasks
      WHERE closed_at IS NOT NULL AND closed_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours')
      ORDER BY updated_at DESC LIMIT 16
    `)
      .all();
    const facts = rows.flatMap((row) => {
      if (
        typeof row.id !== "string" ||
        !/^T[0-9]+$/.test(row.id) ||
        typeof row.phase !== "string" ||
        !/^(running|unknown|queued|failed|waiting|collect|question|approval|done|dropped|asked|memo|promise|reply|bounced)$/.test(
          row.phase,
        ) ||
        !Number.isSafeInteger(row.version)
      )
        return [];
      return [row.id + "@" + row.version + "=" + row.phase];
    });
    return (
      "Local ledger snapshot (latest 16, not authorization). Verify with ze-todo show before acting. " +
      facts.join(" ")
    );
  } finally {
    db.close();
  }
}
