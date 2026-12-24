import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { readTriage } from "./guagua-triage.ts";

it.effect("projects only current waiting cards without mutating SQLite or leaking content", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const path = root + "/state.sqlite";
    expect(() => readTriage(path)).toThrow();
    expect(yield* fs.exists(path)).toBe(false);
    const db = new NodeSqlite.DatabaseSync(path);
    try {
      db.exec(`
        CREATE TABLE workflow_runs(run_id TEXT PRIMARY KEY,workflow TEXT,status TEXT,input_json TEXT);
        CREATE TABLE workflow_store(key TEXT PRIMARY KEY,value_json TEXT);
      `);
      const run = db.prepare("INSERT INTO workflow_runs VALUES (?,?,?,?)");
      const store = db.prepare("INSERT INTO workflow_store VALUES (?,?)");
      const changes = [
        { key: "APP-7", title: "sensitive title", state: "Todo", changeKind: "high_priority_bug" },
      ];
      run.run(
        "linear",
        "guagua-linear-triage",
        "waiting",
        JSON.stringify({ checkedAtIso: "2026-12-23T15:09:00Z", changes }),
      );
      store.run("bot/guagua/linear/active_triage_card_v1", JSON.stringify({ runId: "linear" }));
      const active = {
        latestMessageId: "message",
        messageVersion: 2,
        handledVersion: 0,
        phase: "asking",
      };
      const topic = {
        ...active,
        chatId: "secret",
        chatType: "group",
        kind: "at_me",
        threadId: "thread",
        latestMessageMs: 10,
        selfRepliedAtMs: 0,
        messages: [{ messageId: "message", content: "APP-7 crash confidential" }],
      };
      function add(id: string, state = {}, fields = {}, status = "waiting") {
        run.run(id, "guagua-feishu-topic", status, "{}");
        store.run(
          "bot/guagua/feishu/active/" + id,
          JSON.stringify({ ...active, runId: id, ...state }),
        );
        store.run(
          "bot/guagua/feishu/topic_v2/" + id,
          JSON.stringify({ ...topic, chatId: id, topicKey: id, ...fields }),
        );
      }
      add(
        "current",
        {},
        { selfRepliedAtMs: 11, latestThreadMessagePosition: 5, selfRepliedThreadPosition: 4 },
      );
      add("old", { messageVersion: 1 });
      add("replaced", { latestMessageId: "other" });
      add("handled", { handledVersion: 2 });
      add("sending", { phase: "sending" });
      add("answered", {}, { selfRepliedAtMs: 11 });
      add("stopped", {}, {}, "stopped");
      const before = yield* fs.readFile(path);
      const result = readTriage(path);
      expect(result).toEqual({
        invalid: 0,
        repeated: 0,
        ignored: 0,
        folded: 1,
        suggestions: [
          { issue: "APP-7", sources: ["feishu", "linear"], proposals: ["investigate"], hints: [] },
        ],
      });
      expect(readTriage(path)).toEqual(result);
      expect(yield* fs.readFile(path)).toEqual(before);
      db.prepare("UPDATE workflow_runs SET input_json=? WHERE run_id='linear'").run(
        JSON.stringify({ checkedAtIso: "2026-12-23T15:09:00Z", changes: [null, ...changes] }),
      );
      expect(readTriage(path)).toEqual({ ...result, invalid: 1 });
      add("invalid", {}, { threadId: null });
      db.exec("UPDATE workflow_runs SET input_json=NULL WHERE run_id='linear'");
      expect(readTriage(path)).toEqual({
        invalid: 2,
        repeated: 0,
        ignored: 0,
        folded: 0,
        suggestions: [
          { issue: "APP-7", sources: ["feishu"], proposals: ["investigate"], hints: [] },
        ],
      });
      db.exec(
        "UPDATE workflow_store SET value_json='broken' WHERE key='bot/guagua/feishu/topic_v2/invalid'",
      );
      expect(readTriage(path)).toMatchObject({ invalid: 2, suggestions: [{ issue: "APP-7" }] });
      db.exec("UPDATE workflow_runs SET status='completed'");
      expect(readTriage(path).suggestions).toEqual([]);
    } finally {
      db.close();
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
