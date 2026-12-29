import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ProcessRunner from "../processRunner.ts";
import {
  makeUpdateManagerLedger,
  readLedger,
  watchBoundThreads,
  watchLedgerMerges,
} from "./ledger.ts";
import { readLedgerDecisions } from "./ledgerWake.ts";
import { makeManagerTodos } from "./todos.ts";

const AT = "2026-12-25T01:00:00.000Z";

// Stands in for the CLI: records each call and answers with what the test left in `reply`.
const makeCli = Effect.gen(function* () {
  const calls = yield* Queue.unbounded<string>();
  const cli: { reply: string | null } = { reply: null };
  const layer = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: ({ args }) =>
      Queue.offer(calls, args.slice(1).join(" ")).pipe(
        Effect.as({
          stdout: cli.reply ?? "",
          stderr: "",
          code: ChildProcessSpawner.ExitCode(cli.reply === null ? 3 : 0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        }),
      ),
  });
  return { calls, cli, layer };
});

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped();
  const dot = home + "/.z3-code-dot";
  for (const name of ["memory", "state"]) {
    yield* fs.makeDirectory(`${dot}/${name}`, { recursive: true });
  }
  yield* fs.writeFileString(dot + "/memory/TODOS.md", "## Working\n- [ ] T9 | Work | Summary | x");
  const file = dot + "/state/ledger.sqlite";
  const schema = yield* fs.readFileString(
    new URL("./ledger.fixture.sql", import.meta.url).pathname,
  );
  const sql = (text: string) => {
    const db = new NodeSqlite.DatabaseSync(file);
    try {
      db.exec(text);
    } finally {
      db.close();
    }
  };
  const task = (id: string, rank: number, intent = "do", extra = "NULL, NULL") =>
    sql(`INSERT INTO tasks (id, project, title, intent, rank, collected_at, intent_at, created_at,
      updated_at, wait_kind, wait_for) VALUES ('${id}', 'Z3', 'Task ${id}', '${intent}', ${rank},
      '${AT}', '${AT}', '${AT}', '${AT}', ${extra})`);
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>, enabled = "1") =>
    effect.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { Z3_GUAGUA_DOT: enabled }),
    );
  return { file, create: () => sql(`${schema}; PRAGMA user_version = 2;`), sql, task, run };
});

it.live("places tasks from the ledger's own view and carries questions and live facts", () =>
  Effect.gen(function* () {
    const { file, create, sql, task } = yield* setup;
    create();
    task("T1", 3);
    task("T2", 2, "memo");
    task("T3", 1, "do", "'qa', 'retest'");
    task("T4", 4);
    task("T5", 5, "done");
    sql(`INSERT INTO questions (task_id, question, options_json, recommended, asked_at)
           VALUES ('T4', 'Ship?', '["Yes","No"]', 'Yes', '${AT}');
         INSERT INTO bindings VALUES ('T1', 'thread', 'mcp:a', 'manual', '${AT}', NULL),
           ('T3', 'pr', 'a/b#7', 'auto', '${AT}', NULL);
         INSERT INTO facts (kind, ref, state, url, changed_at, observed_at, error) VALUES
           ('thread', 'mcp:a', 'running', NULL, '${AT}', '${AT}', NULL),
           ('pr', 'a/b#7', 'review', 'https://github.com/a/b/pull/7', '${AT}', '${AT}', 'offline');
         INSERT INTO facts (kind, ref, state, title, detail_json, changed_at, observed_at) VALUES
           ('linear', 'APP-1', 'bounced', 'Crash', '{"status":"In Progress","priority":3,"mine":true,
             "change":{"kind":"bounced","detail":"In Test → In Progress","at":"${AT}"}}', '${AT}', '${AT}'),
           ('linear', 'APP-2', 'todo', 'Quiet', '{"status":"Todo","priority":0,"mine":true,"change":null}',
             '${AT}', '${AT}');
         INSERT INTO meta VALUES ('card:1','{"scope":"production","current":"Paused","impact":"Delay","rationale":"A","consequences":["Ship","Wait"]}');
         INSERT INTO meta VALUES ('order_revision', '4');`);
    const { items, linear, orderRevision } = readLedger(file);
    assert.deepEqual(
      items.map((item) => [item.id, item.group, item.ledger?.phase]),
      [
        ["T3", "waiting", "waiting"],
        ["T2", "memo", "memo"],
        ["T1", "working", "running"],
        ["T4", "decision", "question"],
      ],
    );
    assert.equal(items[2]?.threadId, ThreadId.make("mcp:a"));
    assert.equal(items[0]?.title, "【Z3】Task T3");
    assert.isTrue(items[0]?.ledger?.facts[0]?.stale);
    assert.equal(items[3]?.ledger?.question?.card?.impact, "Delay");
    assert.deepEqual(items[3]?.ledger?.question?.options, ["Yes", "No"]);
    assert.deepEqual(
      linear.map((issue) => [issue.key, issue.kind, issue.urgent]),
      [["APP-1", "bounced", true]],
    );
    assert.equal(orderRevision, 4);
    sql("PRAGMA user_version = 3;");
    assert.deepEqual(readLedger(file).items, items);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("carries what is owed in Feishu, and still reads a ledger from before that", () =>
  Effect.gen(function* () {
    const { file, create, sql, task } = yield* setup;
    create();
    task("T1", 1);
    task("T2", 2);
    sql(`INSERT INTO promises (task_id, owns_task, conv, person, todo, quote, promised_at, due_at,
           ready_at, finding, draft) VALUES
           ('T1', 1, 'c', 'Rian', 'Check the size', 'It looks odd', '${AT}', '2999-01-01', NULL, NULL, NULL),
           ('T2', 1, 'c', 'Sam', 'Check the build', '', '${AT}', '2999-01-01', '2999-01-01', 'Fixed', 'It is fixed');
         INSERT INTO feishu_notes VALUES
           ('om_1', 'know', 'Group', 'Rian', 'Staging is up', NULL, NULL, '${AT}', NULL),
           ('om_2', 'know', 'Group', 'Rian', 'Old news', NULL, NULL, '${AT}', '${AT}');`);
    const { items, feishuNotes } = readLedger(file);
    assert.deepEqual(
      items.map(({ group, ledger }) => [group, ledger?.phase, ledger?.promise?.draft]),
      [
        ["working", "promise", null],
        ["decision", "reply", "It is fixed"],
      ],
    );
    assert.deepEqual(
      feishuNotes.map((note) => note.id),
      ["om_1"],
    );
    // The previous schema had neither table, and its view did not know about promises.
    sql(`DROP VIEW rail; DROP TABLE promises; DROP TABLE feishu_notes;
         CREATE VIEW rail AS SELECT t.*, 'dispatch' AS phase, 'working' AS grp, 0 AS overdue,
           NULL AS question_id, NULL AS fact_changed_at FROM tasks t;
         PRAGMA user_version = 1;`);
    const before = readLedger(file);
    assert.deepEqual(
      before.items.map((item) => item.ledger?.promise),
      [null, null],
    );
    assert.deepEqual(before.feishuNotes, []);
    assert.equal(before.items[0]?.ledger?.phase, "unknown");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("follows the summary until a ledger exists, then only the ledger", () =>
  Effect.gen(function* () {
    const { create, task, sql, run } = yield* setup;
    const stream = yield* run(makeManagerTodos);
    const seen: Array<string | undefined> = [];
    yield* stream.pipe(
      Stream.filter(({ items }) => items === null || items.length > 0),
      Stream.take(4),
      Stream.runForEach(({ items }) =>
        Effect.sync(() => {
          seen.push(items === null ? "unavailable" : (items[0]?.id ?? undefined));
          if (seen.length === 1) {
            create();
            task("T1", 1);
          } else if (seen.length === 2) sql("UPDATE tasks SET rank = 9; PRAGMA user_version = 7;");
          else if (seen.length === 3) sql("UPDATE tasks SET title = 'x'; PRAGMA user_version = 2;");
        }),
      ),
      Effect.timeout("8 seconds"),
    );
    // A ledger from a newer script is reported, never papered over with the summary.
    assert.deepEqual(seen, ["T9", "T1", "unavailable", "T1"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("hands a click to the CLI, reports its verdict and then tells the manager", () =>
  Effect.gen(function* () {
    const { create, run } = yield* setup;
    const { calls, cli, layer } = yield* makeCli;
    const make = (enabled?: string) =>
      run(makeUpdateManagerLedger, enabled).pipe(Effect.provide(layer));
    const input = { action: "done", id: "T1", revision: 2 } as const;
    assert.equal((yield* (yield* make("0"))(input)).status, "unavailable");
    const update = yield* make();
    assert.equal((yield* update(input)).status, "unavailable");
    assert.equal(yield* Queue.size(calls), 0);
    create();
    assert.equal((yield* update(input)).status, "unavailable");
    cli.reply = '{"status":"stale","message":"changed"}';
    assert.deepEqual(yield* update(input), { status: "stale", message: "changed" });
    cli.reply = '{"status":"ok","taskId":"T1"}';
    assert.equal((yield* update(input)).status, "ok");
    const click = 'panel {"action":"done","id":"T1","revision":2}';
    // The reminder runs on its own, so the click does not wait for it.
    assert.deepEqual(yield* Queue.takeN(calls, 4), [click, click, click, "release"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("syncs once per burst, and only for threads a task is bound to", () =>
  Effect.gen(function* () {
    const { create, sql, task, run } = yield* setup;
    const { calls, layer } = yield* makeCli;
    create();
    task("T1", 1);
    sql(`INSERT INTO bindings VALUES ('T1', 'thread', 'mcp:a', 'manual', '${AT}', NULL)`);
    const event = (threadId: string, type = "run.updated") =>
      ({ type, threadId: ThreadId.make(threadId) }) as OrchestrationV2DomainEvent;
    const watch = (...events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
      run(watchBoundThreads(Stream.fromIterable(events))).pipe(Effect.provide(layer));
    yield* watch(event("mcp:other"), event("mcp:a", "message.updated"));
    assert.equal(yield* Queue.size(calls), 0);
    yield* watch(event("mcp:a"), event("mcp:a"), event("mcp:other"), event("mcp:a", "run.created"));
    assert.deepEqual(yield* Queue.takeAll(calls), ["sync-local"]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("forwards confirmed GitHub merges for PR-only tasks, without a thread binding", () =>
  Effect.gen(function* () {
    const { create, sql, task, run, file } = yield* setup;
    const { calls, layer, cli } = yield* makeCli;
    const event = {
      projectId: ProjectId.make("p"),
      host: "github.com",
      repository: "FlowGPT/emochi-android",
      number: 2385,
      mergedAt: AT,
    };
    const watch = (enabled = "1") =>
      run(
        watchLedgerMerges(
          Stream.fromIterable([
            { ...event, host: "gitlab.com" },
            { ...event, repository: "../wrong/repo" },
            { ...event, number: -1 },
            event,
          ]),
        ),
        enabled,
      ).pipe(Effect.provide(layer));
    yield* watch();
    create();
    task("T1", 1);
    sql("PRAGMA user_version = 3;");
    assert.equal(readLedger(file).items.length, 1);
    yield* watch("0");
    assert.equal(yield* Queue.size(calls), 0);
    cli.reply = "{}";
    yield* watch();
    assert.equal(yield* Queue.size(calls), 1);
    assert.equal(
      yield* Queue.take(calls),
      "pr-merged https://github.com/FlowGPT/emochi-android/pull/2385 " + AT,
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("replays only accepted answers for the original bound task, question and pause", () =>
  Effect.gen(function* () {
    const { file, create, sql, task } = yield* setup;
    create();
    task("T353", 1);
    const pause = { parent: "manager", child: "child", run: "run:1", delegate: "agent:1" };
    const decision = { ...pause, questionId: 30, taskId: "T353", question: "Where?", choice: "A" };
    sql(`INSERT INTO bindings VALUES ('T353','thread','child','manual','${AT}',NULL);
      INSERT INTO questions (id,task_id,question,options_json,recommended,asked_at,status,answer,answered_by)
        VALUES (30,'T353','Where?','["A","B"]','A','${AT}','answered','A','chat');
      INSERT INTO meta VALUES ('unrelated','plain text'),('resume:30','${JSON.stringify(decision)}'),
        ('pause:30','${JSON.stringify(pause)}'),('accepted:run:1','30');`);
    assert.deepEqual(readLedgerDecisions(file), [decision]);
    sql("UPDATE questions SET answer='B'");
    assert.deepEqual(readLedgerDecisions(file), []);
    sql("UPDATE questions SET answer='A';UPDATE bindings SET released_at='later'");
    assert.deepEqual(readLedgerDecisions(file), []);
    sql(`UPDATE bindings SET released_at=NULL;
         INSERT INTO questions (task_id,question,options_json,recommended,asked_at)
         VALUES ('T353','Next?','["A","B"]','A','${AT}');`);
    assert.deepEqual(readLedgerDecisions(file), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("never presents a missing observation as dispatchable or a placeholder as a check", () =>
  Effect.gen(function* () {
    const { file, create, sql, task } = yield* setup;
    create();
    task("T446", 1);
    assert.equal(readLedger(file).items[0]?.ledger?.phase, "unknown");
    sql(
      "PRAGMA user_version=4; INSERT INTO bindings VALUES ('T446','thread','mcp:missing','manual','2026-01-01',NULL)",
    );
    const item = readLedger(file).items[0]?.ledger;
    assert.equal(item?.phase, "unknown");
    assert.isTrue(item?.facts[0]?.stale);
    assert.isNull(item?.facts[0]?.observedAt);
    sql(
      `INSERT INTO facts(kind,ref,state,changed_at,observed_at) VALUES('thread','mcp:missing','unknown','${AT}','${AT}')`,
    );
    const placeholder = readLedger(file, Date.parse(AT)).items[0]?.ledger?.facts[0];
    assert.isTrue(placeholder?.stale);
    assert.isNull(placeholder?.observedAt);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live(
  "ages each fact at strictly over two refresh cycles, even when the last read succeeded",
  () =>
    Effect.gen(function* () {
      const { file, create, sql, task } = yield* setup;
      create();
      task("T1", 1);
      const now = Date.parse(AT);
      for (const [kind, period] of [
        ["pr", 300],
        ["build", 50],
        ["thread", 60],
        ["linear", 290],
      ] as const) {
        sql(`DELETE FROM bindings; DELETE FROM facts;
        INSERT INTO bindings VALUES ('T1','${kind}','ref','manual','${AT}',NULL);
        INSERT INTO facts(kind,ref,state,changed_at,observed_at) VALUES('${kind}','ref','running','${AT}','${AT}')`);
        const read = (time: number) => readLedger(file, time).items[0]?.ledger?.facts[0];
        assert.isFalse(read(now + period * 2000)?.stale);
        assert.isTrue(read(now + period * 2000 + 1)?.stale);
        sql("UPDATE facts SET error='offline'");
        assert.isTrue(read(now)?.stale);
        assert.equal(read(now)?.observedAt, AT);
        sql("UPDATE facts SET error=NULL,observed_at='nonsense'");
        assert.isTrue(read(now)?.stale);
        assert.isNull(read(now)?.observedAt);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
