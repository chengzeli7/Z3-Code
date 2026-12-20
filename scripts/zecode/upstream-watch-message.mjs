import { randomUUID } from "node:crypto";

export function cleanSummary(output) {
  let text = output?.trim();
  for (let depth = 0; text && depth < 6; depth += 1) {
    const fence = /^(`{3,})(?:json|markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/i.exec(text);
    if (fence) {
      text = fence[2].trim();
      continue;
    }
    if (!/^(?:\{|\[|")/.test(text) || /^\[[^\]\n]+\]\(/.test(text)) break;
    try {
      const value = JSON.parse(text);
      text = (typeof value === "string"
        ? value
        : [value?.markdown, value?.text, value?.content].find(
            (field) => typeof field === "string" && field.trim(),
          ))?.trim();
    } catch {
      break;
    }
  }

  if (!text) return null;
  text = text.replace(/\\+r\\+n|\\+n|\\+r|\r\n?/g, "\n");
  const jsonLike = /^\s*(?:\{|\[(?=[\s"{[\d\]])|")/;
  const unsupported = /\{\s*"(?:markdown|text|content)"\s*:|^\s*`{3,}|<\/?at\b/im;
  if (jsonLike.test(text) || unsupported.test(text)) {
    return null;
  }
  return text
    .replace(/!\[([^\]\n]*)\]\([^\n]*?\)/g, "$1")
    .replace(/^[ \t]*#{1,6}[ \t]+(\S[^\n]*?)(?:[ \t]+#+)?[ \t]*$/gm, (_, heading) => {
      const title = heading.replace(/^\*\*|\*\*$/g, "").trim();
      return `\n**${title}**\n`;
    })
    .replace(/^[ \t]*([*-])(?:[ \t]*\1){2,}[ \t]*$/gm, "")
    .replace(/^[ \t]*- +/gm, "- ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim() || null;
}

export function reportParts(report, tag) {
  const heading = `# T3 Code ${tag} upstream report\n`;
  const separator = "\n\n---\n\n";
  const bodyStart = report.indexOf(`${separator}${heading}`);
  const rawReport = report.startsWith(heading)
    ? report
    : bodyStart === -1
      ? ""
      : report.slice(bodyStart + separator.length);
  const header = rawReport.split("\n\n## Changed areas\n", 1)[0];
  const releaseUrl = /^- Release: (https:\/\/\S+)$/m.exec(header)?.[1];
  const baselineTag = /^- Z3 Code baseline: (v?\d+\.\d+\.\d+) \(/m.exec(header)?.[1];
  const commitCount = /^- Range: (\d+) commits,/m.exec(header)?.[1];
  const overlapCount = /^## Files Z3 Code also customized \((\d+), likely merge conflicts\)$/m.exec(
    rawReport,
  )?.[1];
  if (!releaseUrl || !baselineTag || !commitCount || !overlapCount) {
    throw new Error(`Malformed saved upstream report for ${tag}.`);
  }
  return {
    rawReport,
    releaseUrl,
    baselineTag,
    commitCount,
    overlapCount,
    savedSummary: bodyStart === -1 ? null : cleanSummary(report.slice(0, bodyStart)),
  };
}

export function feishuIdempotencyKey(reportName, resend) {
  return resend ? `zecode-resend-${randomUUID()}` : `zecode-upstream-${reportName}`.slice(0, 50);
}

export function feishuMessageId(result) {
  if (result.status !== 0) return null;
  try {
    const response = JSON.parse(result.stdout);
    const id = response?.data?.message_id;
    return response?.ok === true && typeof id === "string" && /^om_[a-zA-Z0-9]+$/.test(id)
      ? id
      : null;
  } catch {
    return null;
  }
}
