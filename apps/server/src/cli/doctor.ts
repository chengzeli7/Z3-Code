import { DATABASE_COMPACTION_RECOMMENDED_BYTES } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag, GlobalFlag, Prompt } from "effect/cli";

import * as BootService from "../cloud/bootService.ts";
import * as ServerConfig from "../config.ts";
import * as DatabaseMaintenance from "../persistence/DatabaseMaintenance.ts";
import * as AntigravityRetention from "../provider/acp/AntigravityRetention.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { readServerSettingsFileFailure } from "../serverSettings.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import * as CliService from "./service.ts";

const formatBytes = DatabaseMaintenance.formatDatabaseBytes;

const formatElapsed = (nanos: bigint) => {
  const seconds = Number(nanos / 1_000_000_000n);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const COMPACT_STEP_LABELS: Record<DatabaseMaintenance.DatabaseCompactStep, string> = {
  "prune-events": "Removing superseded events",
  vacuum: "Rewriting the database file",
  "rebuild-search": "Rebuilding the search index",
  checkpoint: "Flushing the write-ahead log",
};

// Holding the server lock refuses a server launched mid-repair, such as one started over SSH.
// Lock only: acquireServerOwnership would also refuse the older service doctor just stopped.
const lockServerHome = Effect.fn("runDoctor.lockServerHome")(function* (paths: {
  readonly dbPath: string;
  readonly serverRuntimeStatePath: string;
}) {
  yield* ServerOwnership.holdServerOwnershipLock(paths.serverRuntimeStatePath).pipe(
    Effect.catchTags({
      ServerAlreadyRunningError: Effect.fn("runDoctor.nameServerHolder")(function* (cause) {
        const owner = yield* readPersistedServerRuntimeState(paths.serverRuntimeStatePath).pipe(
          Effect.map(Option.filter((state) => isProcessAlive(state.pid))),
          Effect.orElseSucceed(() => Option.none()),
        );
        return yield* new DatabaseMaintenance.DatabaseInUseError({
          path: paths.dbPath,
          cause,
          ...(Option.isSome(owner) && {
            pid: owner.value.pid,
            serviceManaged: owner.value.serviceManaged === true,
          }),
        });
      }),
    }),
  );
});

const PositiveIntSchema = Schema.Int.check(Schema.isGreaterThan(0));

// The server only logs this and runs on defaults, which hides every custom provider.
const reportSettingsFile = Effect.fn("runDoctor.reportSettingsFile")(function* () {
  const failure = yield* readServerSettingsFileFailure;
  if (Option.isNone(failure)) return;
  yield* Console.log(
    `Settings file rejected: ${failure.value.settingsPath}\n  Z3 Code is using default settings and cannot save changes until this file is fixed:\n  ${failure.value.reason.replaceAll("\n", "\n  ")}`,
  );
});

export const runDoctor = Effect.fn("runDoctor")(function* (
  paths: {
    readonly dbPath: string;
    readonly serverRuntimeStatePath: string;
    readonly stateDir?: string;
    readonly mediaSnapshotsDir?: string;
  },
  options: {
    readonly fix: boolean;
    readonly dryRun: boolean;
    readonly interactive?: boolean;
    readonly antigravityOnly?: boolean;
    readonly antigravityRetainDays?: number;
    readonly antigravityMaxMiB?: number | null;
  },
) {
  const path = yield* Path.Path;
  const databasePath = paths.dbPath;
  const stateDir = paths.stateDir ?? path.dirname(databasePath);
  const mediaSnapshotsDir = paths.mediaSnapshotsDir ?? path.join(stateDir, "media-snapshots");
  const antigravityOnly = options.antigravityOnly === true;
  const maintenance = yield* DatabaseMaintenance.DatabaseMaintenance;

  const status = antigravityOnly ? null : yield* maintenance.inspect(databasePath);
  if (status !== null) {
    yield* Console.log(
      `Database: ${formatBytes(status.databaseBytes)}, ${formatBytes(status.reclaimableBytes)} reclaimable.`,
    );
    const legacyRecords = status.legacyOnlyRecords;
    if (status.legacyDatabaseBytes !== null) {
      yield* Console.log(
        `Database from before 0.1.0: ${formatBytes(status.legacyDatabaseBytes)}, kept for rolling back.`,
      );
      if (legacyRecords === null) {
        yield* Console.log(
          "  Could not check for missing projects or threads. Keep the old database.",
        );
      } else if (legacyRecords.projects > 0 || legacyRecords.threads > 0) {
        yield* Console.log(
          `  The current database is missing legacy records. Projects missing: ${legacyRecords.projects}. Threads missing: ${legacyRecords.threads}. Keep the old database for recovery.`,
        );
      }
    }
  }

  const antigravityInput: AntigravityRetention.AntigravityRetentionInput = {
    stateDir,
    dbPath: databasePath,
    mediaSnapshotsDir,
    policy: {
      retainDays:
        options.antigravityRetainDays ?? AntigravityRetention.DEFAULT_ANTIGRAVITY_RETENTION_DAYS,
      maxBytes:
        options.antigravityMaxMiB !== undefined && options.antigravityMaxMiB !== null
          ? options.antigravityMaxMiB * 1024 * 1024
          : null,
    },
  };
  const antigravityPlan = yield* AntigravityRetention.AntigravityRetention.pipe(
    Effect.flatMap((retention) => retention.inspect(antigravityInput)),
    Effect.provide(AntigravityRetention.layer),
    Effect.result,
  );
  if (antigravityPlan._tag === "Failure") {
    yield* Console.log(
      `Antigravity history: skipped (fail-closed): ${antigravityPlan.failure.reason}`,
    );
  } else if (antigravityPlan.success.summary.profileCount > 0 || antigravityOnly) {
    yield* Console.log(
      AntigravityRetention.formatAntigravityRetentionReport(antigravityPlan.success),
    );
    const reclaimCandidates = antigravityPlan.success.entries.filter(
      (entry) => entry.decision.action === "reclaim",
    );
    if (reclaimCandidates.length > 0 && options.dryRun) {
      yield* Console.log("  Planned Antigravity removals (oldest first, up to 10):");
      for (const candidate of reclaimCandidates.slice(0, 10)) {
        const category =
          candidate.decision.action === "reclaim" ? candidate.decision.category : "unknown";
        yield* Console.log(
          `    - ${candidate.conversationId} (${category}, ${candidate.ageDays.toFixed(1)}d, ${formatBytes(candidate.totalBytes)})`,
        );
      }
      if (reclaimCandidates.length > 10) {
        yield* Console.log(`    ... and ${reclaimCandidates.length - 10} more.`);
      }
    }
  }

  const legacyRecords = status?.legacyOnlyRecords ?? null;
  const antigravitySummary =
    antigravityPlan._tag === "Success" ? antigravityPlan.success.summary : null;
  const antigravityRetainDays =
    antigravityPlan._tag === "Success"
      ? antigravityPlan.success.policy.retainDays
      : AntigravityRetention.DEFAULT_ANTIGRAVITY_RETENTION_DAYS;
  const repairs = [
    ...(status === null || (status.incrementalVacuumEnabled && status.reclaimableBytes === 0)
      ? []
      : [
          {
            id: "database" as const,
            title: "Reclaim database space",
            description: `${
              status.incrementalVacuumEnabled
                ? "Returns unused space to disk."
                : "Returns unused space to disk and turns on automatic shrinking."
            }\n  Rewrites the whole ${formatBytes(status.databaseBytes)} database, which can take more than an hour on a large database or slow disk.\n  Pauses the background service, if installed, while it runs and may need temporary disk space.`,
            recommended:
              !status.incrementalVacuumEnabled ||
              status.reclaimableBytes >= DATABASE_COMPACTION_RECOMMENDED_BYTES,
          },
        ]),
    ...(status === null ||
    status.legacyDatabaseBytes === null ||
    legacyRecords === null ||
    legacyRecords.projects > 0 ||
    legacyRecords.threads > 0
      ? []
      : [
          {
            id: "legacy" as const,
            title: "Delete the database from before 0.1.0",
            description: `Frees ${formatBytes(status.legacyDatabaseBytes)}.\n  Warning: after this, a Z3 Code version before 0.1.0 starts with no threads or settings, so you can no longer roll back.`,
            recommended: false,
          },
        ]),
    ...(antigravitySummary === null || antigravitySummary.reclaimableConversations === 0
      ? []
      : [
          {
            id: "antigravity" as const,
            title: "Clean expired Antigravity history",
            description: `Frees ${formatBytes(antigravitySummary.reclaimableBytes)} across ${antigravitySummary.reclaimableConversations} expired ${antigravitySummary.reclaimableConversations === 1 ? "conversation" : "conversations"}.\n  Protects pinned, active/running, recent (<=${antigravityRetainDays}d), open-file, and unsnapshotted-media sessions.`,
            recommended: true,
          },
        ]),
  ];
  if (repairs.length === 0) {
    yield* Console.log("Nothing to repair.");
    return;
  }
  for (const repair of repairs) {
    yield* Console.log(
      `\n${repair.title}${repair.recommended ? " (recommended)" : ""}\n  ${repair.description}`,
    );
  }
  if (options.dryRun) {
    yield* Console.log("\nDry run: nothing changed.");
    return;
  }
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!options.fix && !interactive) {
    yield* Console.log(
      "\nRun in a terminal to choose repairs, or pass --fix for the recommended ones.",
    );
    return;
  }
  const selected = options.fix
    ? repairs.filter((repair) => repair.recommended).map((repair) => repair.id)
    : yield* Prompt.run(
        Prompt.MultiSelect({
          message: "Choose repairs to run",
          choices: repairs.map((repair) => ({
            title: repair.title + (repair.recommended ? " (recommended)" : ""),
            value: repair.id,
            selected: repair.recommended,
          })),
        }),
      ).pipe(Effect.catchTags({ QuitError: () => Effect.succeed([]) }));
  if (selected.length === 0) {
    yield* Console.log(
      options.fix
        ? "No recommended repairs; nothing changed."
        : "No repairs selected; nothing changed.",
    );
    return;
  }
  if (selected.includes("database") && status !== null) {
    // Check free space before pausing the background service or pruning the event store.
    const shortfall = yield* DatabaseMaintenance.reclaimSpaceShortfall(
      databasePath,
      Math.max(0, status.databaseBytes - status.reclaimableBytes),
    ).pipe(Effect.orElseSucceed(() => null));
    if (shortfall !== null) {
      return yield* new DatabaseMaintenance.DatabaseInsufficientSpaceError({
        path: databasePath,
        directory: shortfall.directory,
        neededBytes: shortfall.neededBytes,
        freeBytes: shortfall.freeBytes,
      });
    }
    const service = yield* BootService.BootService;
    yield* Console.log("\nReclaiming database space. Each step is shown as it starts.");
    const startedAt = yield* Clock.monotonicTimeNanos;
    const reportStep = (step: DatabaseMaintenance.DatabaseCompactStep) =>
      Clock.monotonicTimeNanos.pipe(
        Effect.flatMap((now) =>
          Console.log(`  [${formatElapsed(now - startedAt)}] ${COMPACT_STEP_LABELS[step]}`),
        ),
      );
    // Report the repair before restarting, which can fail independently.
    yield* service.withStopped(
      lockServerHome(paths).pipe(
        Effect.andThen(maintenance.compact(databasePath, reportStep)),
        Effect.tap((result) =>
          Clock.monotonicTimeNanos.pipe(
            Effect.flatMap((now) =>
              Console.log(
                `Done in ${formatElapsed(now - startedAt)}: ${formatBytes(result.beforeBytes)} -> ${formatBytes(result.afterBytes)}, ${result.deletedEventCount} superseded ${result.deletedEventCount === 1 ? "event" : "events"} removed.`,
              ),
            ),
          ),
        ),
        Effect.scoped,
      ),
    );
  }
  if (selected.includes("legacy")) {
    // Only pre-0.1.0 servers use this file; removal refuses while they hold it open.
    yield* maintenance.removeLegacyDatabase(databasePath);
    yield* Console.log("\nDeleted the database from before 0.1.0.");
  }
  if (selected.includes("antigravity")) {
    const applied = yield* AntigravityRetention.AntigravityRetention.pipe(
      Effect.flatMap((retention) =>
        retention.apply({
          ...antigravityInput,
          dryRun: false,
        }),
      ),
      Effect.provide(AntigravityRetention.layer),
    );
    yield* Console.log(
      `\nCleaned Antigravity history: removed ${applied.removedConversations}, reclaimed ${formatBytes(applied.reclaimedBytes)}, skipped ${applied.skippedAtApply}, failed ${applied.failedConversations}.`,
    );
  }
});

export const doctorCommand = Command.make("doctor", {
  ...projectLocationFlags,
  fix: Flag.Boolean("fix").pipe(
    Flag.withDescription("Apply the recommended repairs without prompting."),
    Flag.withDefault(false),
  ),
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription("Show the repairs without changing anything, even with --fix."),
    Flag.withDefault(false),
  ),
  antigravityOnly: Flag.Boolean("antigravity-only").pipe(
    Flag.withDescription("Inspect or clean only Antigravity history retention."),
    Flag.withDefault(false),
  ),
  antigravityRetainDays: Flag.Int("antigravity-retain-days").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withDescription(
      `Protect Antigravity conversations updated within this many days (default ${AntigravityRetention.DEFAULT_ANTIGRAVITY_RETENTION_DAYS}).`,
    ),
    Flag.withDefault(AntigravityRetention.DEFAULT_ANTIGRAVITY_RETENTION_DAYS),
  ),
  antigravityMaxMb: Flag.Int("antigravity-max-mb").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withDescription(
      "Optional target retention cap in MiB for Antigravity history (reclaims oldest eligible sessions above this cap while preserving all protected sessions).",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Inspect this Z3 Code data directory and repair it. Pauses and restarts the background service as needed.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel, {
        prepareDirectories: !flags.dryRun,
      });
      yield* reportSettingsFile().pipe(
        Effect.provide(ManagedPolicy.layer.pipe(Layer.provideMerge(ServerConfig.layer(config)))),
      );
      yield* runDoctor(config, {
        fix: flags.fix,
        dryRun: flags.dryRun,
        antigravityOnly: flags.antigravityOnly,
        antigravityRetainDays: flags.antigravityRetainDays,
        antigravityMaxMiB: Option.getOrNull(flags.antigravityMaxMb),
      }).pipe(Effect.provide(Layer.merge(DatabaseMaintenance.layer, CliService.layer(config))));
    }),
  ),
);
