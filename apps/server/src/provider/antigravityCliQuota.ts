import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { PtyAdapter } from "@t3tools/shared/PtyAdapter";

const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
const quotaProcess = Semaphore.makeUnsafe(1);
const encodeSettings = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      statusLine: Schema.Struct({ type: Schema.Literal("command"), command: Schema.String }),
    }),
  ),
);

const decodeStatus = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      email: Schema.NonEmptyString,
      quota: Schema.Record(
        Schema.String,
        Schema.Struct({
          remaining_fraction: Schema.optional(Schema.Number),
          reset_time: Schema.optional(Schema.String),
          disabled: Schema.optional(Schema.Boolean),
        }),
      ),
    }),
  ),
);
export type AntigravityCliQuota = Effect.Success<ReturnType<typeof decodeStatus>>;

export const readAntigravityCliQuota = Effect.fn("readAntigravityCliQuota")(
  function* (input: {
    readonly executablePath: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly userHome: string;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const pty = yield* PtyAdapter;
    const onboarding = path.join(
      input.userHome,
      ".gemini",
      "antigravity-cli",
      "cache",
      "onboarding.json",
    );
    if (!(yield* fs.exists(onboarding))) return undefined;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-quota-" });
    const quotaPath = path.join(directory, "status.json");
    const readStatus = fs
      .readFileString(quotaPath)
      .pipe(
        Effect.flatMap(decodeStatus),
        Effect.option,
        Effect.map(
          Option.filter((status) =>
            Object.values(status.quota).some((bucket) => bucket.remaining_fraction !== undefined),
          ),
        ),
        Effect.repeat({ while: Option.isNone, schedule: Schedule.spaced("200 millis") }),
        Effect.map(Option.getOrUndefined),
      );
    // The official status hook emits quota on startup, before any model prompt.
    const partial = shellQuote(path.join(directory, "status.tmp"));
    const command = `/bin/cat > ${partial} && /bin/mv -f ${partial} ${shellQuote(quotaPath)}`;
    const child = yield* Effect.acquireRelease(
      pty.spawn({
        shell: input.executablePath,
        args: [
          "--log-file",
          path.join(directory, "cli.log"),
          "--settings",
          encodeSettings({ statusLine: { type: "command", command } }),
        ],
        cwd: directory,
        cols: 120,
        rows: 40,
        env: {
          ...Object.fromEntries(
            ["PATH", "LANG", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"]
              .map((key) => [key, input.environment[key]] as const)
              .filter((entry) => entry[1] !== undefined),
          ),
          HOME: input.userHome,
          TMPDIR: directory,
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
          BROWSER: "/usr/bin/false",
        },
      }),
      (child) => Effect.sync(() => child.kill()).pipe(Effect.ignoreCause),
    );
    const exited = Effect.callback<undefined>((resume) => {
      const unsubscribe = child.onExit(() => resume(Effect.undefined));
      return Effect.sync(unsubscribe);
    });
    return yield* Effect.raceFirst(readStatus, exited).pipe(
      Effect.timeoutOption("10 seconds"),
      Effect.map(Option.getOrUndefined),
    );
  },
  Effect.scoped,
  quotaProcess.withPermits(1),
);
