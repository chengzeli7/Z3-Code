import * as NodeOS from "node:os";

import {
  ServerCheckUpstreamUpdateError,
  type ServerCheckUpstreamUpdateResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { HttpClient, HttpClientResponse } from "effect/http";

import packageJson from "../../package.json" with { type: "json" };
import * as ProcessRunner from "../processRunner.ts";

const LATEST_RELEASE_URL = "https://api.github.com/repos/pingdotgg/t3code/releases/latest";

const Release = Schema.Struct({
  tag_name: Schema.String,
  html_url: Schema.String,
  published_at: Schema.NullOr(Schema.String),
  body: Schema.NullOr(Schema.String),
  draft: Schema.Boolean,
  prerelease: Schema.Boolean,
});
const decodeRelease = Schema.decodeUnknownEffect(Release);

const parseVersion = (version: string) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

/** Whether `latest` is a newer stable version than `current`; unparseable versions never are. */
export const isNewerVersion = (latest: string, current: string) => {
  const next = parseVersion(latest);
  const now = parseVersion(current);
  if (!next || !now) return false;
  for (let index = 0; index < 3; index += 1) {
    if (next[index] !== now[index]) return next[index]! > now[index]!;
  }
  return false;
};

/** The Chinese summary that `scripts/zecode/upstream-watch.mjs` puts above the raw report. */
export const summaryFromWatchReport = (report: string) => {
  if (report.startsWith("# T3 Code ")) return null;
  const end = report.indexOf("\n\n---\n\n");
  const summary = (end === -1 ? report : report.slice(0, end)).trim();
  return summary.length > 0 ? summary : null;
};

const notesPrompt = (tag: string, current: string, body: string) =>
  `T3 Code 发布了官方稳定版 ${tag}，Z3 Code（T3 Code 的私人 fork）当前版本是 ${current}。
请把下面的英文发布说明整理成简体中文的更新说明，Markdown 格式，800 字以内：
- 第一行用一句话概括这一版的重点。
- 然后按「新功能」「问题修复」「性能与体验」「其他」分节，每节用列表，每条一行，合并同类项，保留 PR 编号（如 #12345）。
- 没有内容的小节省略。只根据发布说明写，不要编造。不要输出任何额外的开场白或结尾。

${body.slice(0, 120_000)}`;

/** Z3 Code checks T3 Code's stable releases so the user can start a sync from Settings. */
export class UpstreamUpdates extends Context.Service<
  UpstreamUpdates,
  {
    readonly check: Effect.Effect<ServerCheckUpstreamUpdateResult, ServerCheckUpstreamUpdateError>;
  }
>()("t3/zecode/UpstreamUpdates") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const processes = yield* ProcessRunner.ProcessRunner;
  const watchDir = path.join(NodeOS.homedir(), ".ze-code", "upstream-watch");
  // One summary at a time: a second click waits for the first and then reads its cache.
  const summarizing = yield* Semaphore.make(1);

  const readOptional = (file: string) =>
    fs.readFileString(file).pipe(Effect.option, Effect.map(Option.getOrNull));

  // Running from source, this file sits at apps/server/src/zecode; packaged builds have no checkout.
  const repositoryRoot = Effect.gen(function* () {
    const root = path.resolve(import.meta.dirname, "../../../..");
    const pinned = yield* fs.exists(path.join(root, ".zecode", "upstream.json"));
    return pinned ? root : null;
  }).pipe(Effect.orElseSucceed(() => null));

  const summarize = Effect.fn("UpstreamUpdates.summarize")(function* (tag: string, body: string) {
    const cachePath = path.join(watchDir, "notes", `${tag}.md`);
    const cached = yield* readOptional(cachePath);
    if (cached !== null) return cached;
    const report = yield* readOptional(path.join(watchDir, "reports", `${tag}.md`));
    const fromReport = report === null ? null : summaryFromWatchReport(report);
    if (fromReport !== null) return fromReport;
    if (body.trim().length === 0) return null;
    const output = yield* processes.run({
      command: "claude",
      args: ["-p", "--tools", "", "--output-format", "text"],
      cwd: NodeOS.tmpdir(),
      stdin: notesPrompt(tag, packageJson.version, body),
      timeout: "5 minutes",
    });
    const notes = output.code === 0 ? output.stdout.trim() : "";
    if (notes.length === 0) return null;
    yield* fs.makeDirectory(path.dirname(cachePath), { recursive: true });
    yield* fs.writeFileString(cachePath, `${notes}\n`);
    return notes;
  });

  const check = Effect.gen(function* () {
    const release = yield* http
      .get(LATEST_RELEASE_URL, { headers: { accept: "application/vnd.github+json" } })
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.flatMap(decodeRelease),
        Effect.timeout("15 seconds"),
        Effect.mapError((cause) => new ServerCheckUpstreamUpdateError({ cause })),
      );
    const updateAvailable =
      !release.draft &&
      !release.prerelease &&
      isNewerVersion(release.tag_name, packageJson.version);
    const notes = updateAvailable
      ? yield* summarizing
          .withPermits(1)(summarize(release.tag_name, release.body ?? ""))
          .pipe(Effect.catchCause(() => Effect.succeed(null)))
      : null;
    return {
      currentVersion: packageJson.version,
      latestTag: release.tag_name,
      updateAvailable,
      releaseUrl: release.html_url,
      publishedAt: release.published_at,
      notes,
      repositoryRoot: yield* repositoryRoot,
    };
  }).pipe(Effect.withSpan("UpstreamUpdates.check"));

  return UpstreamUpdates.of({ check });
});

export const layer = Layer.effect(UpstreamUpdates, make);
