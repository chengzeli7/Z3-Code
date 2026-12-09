import type { McpToolExposureMode } from "@t3tools/provider-core/server/mcpSession";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export const TOOL_SEARCH = "tool_search";
export const TOOL_CALL = "tool_call";

/** What a deferring client lists before it searches. Pi's extension declares the same three. */
const DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  TOOL_SEARCH,
]);

const PROXY_DIRECT_TOOLS: ReadonlySet<string> = new Set([...DIRECT_TOOLS, TOOL_CALL]);

const MAX_RESULTS = 10;
// Antigravity caps inline MCP tool results around 10 KB; stay comfortably under it so JSON schemas never truncate.
const MAX_PROXY_SCHEMA_BYTES = 8_000;
// Sessions that ended are never reported here, so keep only the newest.
const MAX_SESSIONS = 256;

export interface ListedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: unknown;
}

export interface SearchableTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly isEnabled?: () => boolean;
}

export class McpToolExposure extends Context.Service<
  McpToolExposure,
  {
    /** Finds tools for the query and, in dynamic mode, lists them to the session from now on. */
    readonly search: (
      providerSessionId: string,
      query: string,
      options?: { readonly mode?: McpToolExposureMode | undefined },
    ) => Effect.Effect<ReadonlyArray<ListedTool>>;
    readonly isListed: (
      providerSessionId: string,
      tool: string,
      mode?: McpToolExposureMode,
    ) => boolean;
  }
>()("t3/mcp/McpToolExposure") {}

const SEARCH_SYNONYMS: ReadonlyArray<readonly [RegExp, ReadonlyArray<string>]> = [
  [/^(?:remind|reminder|reminders|cron|timer)$|提醒|定时|计划任务/u, ["schedule_task"]],
  [/^(?:pr|prs|mr|pullrequest)$|合并请求|拉取请求/u, ["pull_request"]],
  [
    /^(?:review|approve|approval|approvals)$|审查|审批|待确认/u,
    ["pending_request", "pull_request"],
  ],
  [/^(?:question|questions|ask|answer|respond)$|提问|回答|待回复/u, ["pending_request"]],
  [/^(?:worktree|branch|checkout|git)$|工作树|分支/u, ["worktree", "thread"]],
  [
    /^(?:thread|threads|session|handoff|partner|buddy)$|会话|线程|移交|搭档|子代理/u,
    ["thread", "delegate_task"],
  ],
  [/^(?:preview|browser|page|web|screenshot)$|预览|浏览器|网页/u, ["preview", "html_preview"]],
  [/^(?:device|mobile|ios|android|phone|simulator)$|手机|真机|模拟器|设备/u, ["device"]],
  [/^(?:secret|password|token|pin|sudo|credential)$|密钥|密码|令牌/u, ["request_secret"]],
  [/^(?:ci|checks|logs|rerun)$|构建|日志|重跑/u, ["ci_logs", "ci_rerun"]],
];

function expandSearchTerms(query: string): ReadonlyArray<string> {
  const lowered = query.toLowerCase();
  const rawTerms = lowered.split(/[^a-z0-9_\u4e00-\u9fff]+/u).filter(Boolean);
  const terms = new Set(rawTerms);
  for (const [pattern, expansions] of SEARCH_SYNONYMS) {
    if (pattern.test(lowered) || rawTerms.some((term) => pattern.test(term))) {
      for (const expansion of expansions) terms.add(expansion);
    }
  }
  return [...terms];
}

const score = (
  tool: Pick<SearchableTool, "name" | "description">,
  terms: ReadonlyArray<string>,
) => {
  const name = tool.name.toLowerCase();
  const description = tool.description.toLowerCase();
  let total = 0;
  for (const term of terms) {
    if (term === name) total += 100;
    else if (name.includes(term)) total += 3;
    else if (description.includes(term)) total += 1;
  }
  return total;
};

const utf8Bytes = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};

export const make = (
  tools: () => ReadonlyArray<SearchableTool>,
  announceListChanged: () => Effect.Effect<void>,
) => {
  const loaded = new Map<string, Set<string>>();
  const load = (providerSessionId: string, names: ReadonlyArray<string>) => {
    const listed = loaded.get(providerSessionId) ?? new Set<string>();
    loaded.delete(providerSessionId);
    loaded.set(providerSessionId, listed);
    for (const name of names) listed.add(name);
    for (const oldest of loaded.keys()) {
      if (loaded.size <= MAX_SESSIONS) break;
      loaded.delete(oldest);
    }
  };
  return McpToolExposure.of({
    search: Effect.fn("McpToolExposure.search")(function* (providerSessionId, query, options) {
      const terms = expandSearchTerms(query);
      const found = tools()
        .filter(
          (tool) =>
            tool.name !== TOOL_SEARCH &&
            tool.name !== TOOL_CALL &&
            (tool.isEnabled === undefined || tool.isEnabled()),
        )
        .map((tool) => ({ tool, score: score(tool, terms) }))
        .filter((match) => match.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_RESULTS)
        .map((match) => match.tool);
      if (options?.mode === "deferred-proxy") {
        const results: Array<ListedTool> = [];
        for (const tool of found) {
          const withSchema: ListedTool = {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          };
          if (utf8Bytes({ tools: [...results, withSchema] }) <= MAX_PROXY_SCHEMA_BYTES) {
            results.push(withSchema);
            continue;
          }
          const compact: ListedTool = { name: tool.name, description: tool.description };
          if (utf8Bytes({ tools: [...results, compact] }) <= MAX_PROXY_SCHEMA_BYTES) {
            results.push(compact);
            continue;
          }
          if (results.length === 0) {
            results.push({
              name: tool.name,
              description: `${tool.description.slice(0, 200)} (Truncated: exceeds response budget.)`,
            });
          }
          break;
        }
        return results;
      }
      if (found.length > 0) {
        load(
          providerSessionId,
          found.map((tool) => tool.name),
        );
        yield* announceListChanged();
      }
      return found.map(({ name, description }) => ({ name, description }));
    }),
    isListed: (providerSessionId, tool, mode = "deferred") =>
      mode === "deferred-proxy"
        ? PROXY_DIRECT_TOOLS.has(tool)
        : DIRECT_TOOLS.has(tool) || loaded.get(providerSessionId)?.has(tool) === true,
  });
};
