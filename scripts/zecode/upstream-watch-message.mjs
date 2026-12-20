import * as NodeBuffer from "node:buffer";
import * as NodeCrypto from "node:crypto";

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
      text = (
        typeof value === "string"
          ? value
          : [value?.markdown, value?.text, value?.content].find(
              (field) => typeof field === "string" && field.trim(),
            )
      )?.trim();
    } catch {
      break;
    }
  }

  if (!text) return null;
  // Quoted prose can contain escapes too. An unterminated string with a
  // JSON escape can be a truncated response envelope.
  if (/^"(?=[^\r\n]*\\["\\/bfnrtu])(?:[^"\\\r\n]|\\.)*\\?$/.test(text)) return null;
  text = text.replace(/\r\n?/g, "\n");
  if (!text.includes("\n")) {
    text = text.replace(/(`+)[^\n]*?\1(?!`)|\b[A-Za-z]:\\[^\s`]+|\\+r\\+n|\\+n|\\+r/g, (part) =>
      part.startsWith("\\") ? "\n" : part,
    );
  }
  text = text.replace(/^[ \t]*`{3,}[^`\n]*$/gm, "").trim();
  const jsonLike = /^(?:\{|\[(?=[\s"{[\d\]]))/;
  const unsupported = /\{\s*"(?:markdown|text|content)"\s*:|<\/?at\b/i;
  if (jsonLike.test(text) || unsupported.test(text)) {
    return null;
  }
  return (
    text
      .replace(/!\[([^\]\n]*)\]\([^\n]*?\)/g, "$1")
      .replace(/^[ \t]*#{1,6}[ \t]+(\S[^\n]*?)(?:[ \t]+#+)?[ \t]*$/gm, (_, heading) => {
        const title = heading.replaceAll("**", "").trim();
        return `\n**${title}**\n`;
      })
      .replace(/^[ \t]*([*-])(?:[ \t]*\1){2,}[ \t]*$/gm, "")
      .replace(/^[ \t]*- +/gm, "- ")
      .replace(/[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim() || null
  );
}

export function reportExcerpt(report, maxBytes) {
  const bytes = NodeBuffer.Buffer.from(report);
  if (bytes.length <= maxBytes) return report;
  const newline = bytes.subarray(0, maxBytes).lastIndexOf(0x0a);
  return newline === -1 ? "" : bytes.toString("utf8", 0, newline + 1);
}

export function describeCommandFailure(result, reason, recipient) {
  const status = result.error?.code ?? result.signal ?? `exit ${result.status}`;
  const details = (recipient ? result.stderr?.replaceAll(recipient, "[redacted]") : result.stderr)
    ?.replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, "[redacted authorization]")
    .replace(
      /\b(?:[\w-]*token|authorization|(?:api|private)[_-]?key|[\w-]*secret|password)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,
      "[redacted credential]",
    )
    .replace(/\b(?:ou_|sk-\w|ya29\.|AIza|[aut]-[a-zA-Z0-9]|eyJ)[\w.-]+/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
  return [String(status), reason, details].filter(Boolean).join(" | ");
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
  return resend
    ? `zecode-resend-${NodeCrypto.randomUUID()}`
    : `zecode-upstream-${reportName}`.slice(0, 50);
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
