// Run from the repository root with node apps/server/scripts/guagua-triage.ts.
// Local suggestions only. This does not acknowledge or withdraw workflow cards.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import * as Schema from "effect/Schema";
import {
  feishuSignal,
  linearSignal,
  LinearChange,
  Topic,
  triage,
  type Signal,
} from "../src/guaguaDot/crossSourceTriage.ts";

const decodeCard = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      checkedAtIso: Schema.String,
      changes: Schema.Array(LinearChange),
    }),
  ),
);
const position = Schema.optional(Schema.NullOr(Schema.Number));
const decodeTopic = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      ...Topic.fields,
      threadId: Schema.String,
      latestMessageMs: Schema.Number,
      selfRepliedAtMs: Schema.Number,
      latestMessagePosition: position,
      selfRepliedMessagePosition: position,
      latestThreadMessagePosition: position,
      selfRepliedThreadPosition: position,
    }),
  ),
);

// Same precedence as guagua-feishu's isTopicSelfReplied.
function answered(topic: ReturnType<typeof decodeTopic>) {
  if (
    topic.threadId &&
    topic.selfRepliedThreadPosition != null &&
    topic.latestThreadMessagePosition != null
  )
    return topic.selfRepliedThreadPosition > topic.latestThreadMessagePosition;
  if (topic.selfRepliedMessagePosition != null && topic.latestMessagePosition != null)
    return topic.selfRepliedMessagePosition > topic.latestMessagePosition;
  return topic.selfRepliedAtMs > 0 && topic.selfRepliedAtMs > topic.latestMessageMs;
}

// One SQLite snapshot. Restrict both sides to the current waiting card.
// Neither historical runs nor the Linear cursor are outstanding work.
export function readTriage(path: string) {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON");
    const rows = db
      .prepare(`
      SELECT r.workflow, r.input_json AS payload
      FROM workflow_store a JOIN workflow_runs r ON r.run_id=json_extract(a.value_json,'$.runId')
      WHERE a.key='bot/guagua/linear/active_triage_card_v1'
        AND r.workflow='guagua-linear-triage' AND r.status='waiting'
      UNION ALL
      SELECT r.workflow, t.value_json AS payload
      FROM workflow_store a JOIN workflow_runs r ON r.run_id=json_extract(a.value_json,'$.runId')
      JOIN workflow_store t ON t.key='bot/guagua/feishu/topic_v2/' || substr(a.key,length('bot/guagua/feishu/active/')+1)
      WHERE a.key GLOB 'bot/guagua/feishu/active/*'
        AND r.workflow='guagua-feishu-topic' AND r.status='waiting'
        AND json_extract(a.value_json,'$.phase')='asking'
        AND json_extract(a.value_json,'$.latestMessageId')=json_extract(t.value_json,'$.latestMessageId')
        AND json_extract(a.value_json,'$.messageVersion')=json_extract(t.value_json,'$.messageVersion')
        AND json_extract(a.value_json,'$.handledVersion')<json_extract(t.value_json,'$.messageVersion')
      ORDER BY payload
    `)
      .all();
    const signals: Signal[] = [];
    for (const row of rows) {
      if (row.workflow === "guagua-linear-triage") {
        const card = decodeCard(row.payload);
        for (const change of card.changes) {
          const signal = linearSignal(change, card.checkedAtIso);
          if (signal) signals.push(signal);
        }
      } else {
        const topic = decodeTopic(row.payload);
        const signal = !answered(topic) && feishuSignal(topic);
        if (signal) signals.push(signal);
      }
    }
    return triage(signals);
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  NodeRuntime.runMain(
    Effect.try({
      try: () => {
        if (process.argv.length !== 2) throw new Error("Unexpected arguments");
        return readTriage(`${NodeOS.homedir()}/.z3-code/userdata/statev2.sqlite`);
      },
      // Never print underlying schema errors. They can contain raw chat text.
      catch: () => "Unable to read the local Guagua workflow snapshot.",
    }).pipe(Effect.flatMap((result) => Console.log(JSON.stringify(result, null, 2)))),
  );
}
