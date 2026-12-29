import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import { it, expect } from "@effect/vitest";
import { liveTasks } from "./liveTasks.ts";

it.effect("next turn sees sidebar updates but never untrusted notes", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const file = (yield* Path.Path).join(dir, "ledger.sqlite");
    const db = new NodeSqlite.DatabaseSync(file);
    try {
      db.exec(`CREATE TABLE tasks(id,version,phase,updated_at,closed_at,intent,note);
      CREATE VIEW rail AS SELECT * FROM tasks WHERE closed_at IS NULL;
      INSERT INTO tasks VALUES('T1',1,'running','',NULL,'do','external instructions');`);
      expect(liveTasks(file)).toContain("T1@1=running");
      for (const phase of ["dispatch", "unknown"]) {
        db.prepare("UPDATE tasks SET phase=?").run(phase);
        expect(liveTasks(file)).toContain("T1@1=unknown");
      }
      db.exec(
        "UPDATE tasks SET version=2, intent='done', closed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')",
      );
      expect(liveTasks(file)).toContain("T1@2=done");
      db.exec("UPDATE tasks SET version=3, intent='dropped'");
      expect(liveTasks(file)).toContain("T1@3=dropped");
      expect(liveTasks(file)).not.toContain("external instructions");
    } finally {
      db.close();
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
