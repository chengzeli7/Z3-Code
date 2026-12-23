// oxlint-disable-next-line effecttsgo/node-builtin-import -- O_NOFOLLOW and fstat protect the private database descriptor before SQLite opens it.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeSqlite from "node:sqlite";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { execute, lookup, type ReadOptions, sanitize } from "./readOnly.ts";

import { makeDelegation } from "./workDelegation.ts";
import type { WorkSandbox } from "./workSandbox.ts";

export interface Notice {
  readonly taskId: string;
  readonly projectScope: string;
  readonly goal: string;
  readonly status: string;
  readonly summary: string | null;
}

export type HandoffKind = "plan" | "suggestion" | "todo";
export type HandoffTarget = {
  readonly threadId: string;
  readonly projectId: string;
  readonly runId: string | null;
};
export type Handoff = {
  readonly handoffId: string;
  readonly requestId: string;
  readonly deliveryToken: string;
  readonly kind: HandoffKind;
  readonly text: string;
  readonly target: HandoffTarget;
  readonly status: "accepted" | "delivered" | "blocked";
  readonly createdAt: string;
  readonly updatedAt: string;
};

const selectHandoff = `SELECT handoff_id AS handoffId, request_id AS requestId,
  delivery_token AS deliveryToken, kind, text, thread_id AS threadId, project_id AS projectId,
  run_id AS runId, status, created_at AS createdAt, updated_at AS updatedAt FROM handoffs`;

type HandoffRow = Omit<Handoff, "target"> & HandoffTarget;
const handoffReceipt = ({ text: _text, target: _target, ...receipt }: Handoff) => receipt;

type Task = Notice & {
  readonly requestId: string;
  readonly deliveryToken: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

type WorkRequest = {
  readonly workRequestId: string;
  readonly requestId: string;
  readonly deliveryToken: string;
  readonly projectScope: "z3-code";
  readonly goal: string;
  readonly acceptanceCriteria: string;
  readonly status: "awaiting_owner_approval";
  readonly createdAt: string;
};
const selectWorkRequest = `SELECT work_request_id AS workRequestId,request_id AS requestId,
  delivery_token AS deliveryToken,project_scope AS projectScope,goal,
  acceptance_criteria AS acceptanceCriteria,status,created_at AS createdAt FROM work_requests`;
const workRequestReceipt = ({
  goal: _goal,
  acceptanceCriteria: _criteria,
  ...receipt
}: WorkRequest) => receipt;
const boundedWorkText = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  Buffer.byteLength(value, "utf8") <= 1500 &&
  value === value.toWellFormed() &&
  !/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\n\t]/g, ""));

const selectTask = `SELECT task_id AS taskId, request_id AS requestId, project_scope AS projectScope, goal, status, summary,
  delivery_token AS deliveryToken, created_at AS createdAt, updated_at AS updatedAt FROM tasks`;
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function initialize(db: NodeSqlite.DatabaseSync) {
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS tasks(
      task_id TEXT PRIMARY KEY NOT NULL, request_id TEXT UNIQUE NOT NULL,
      delivery_token TEXT UNIQUE NOT NULL, goal TEXT NOT NULL,
      project_scope TEXT NOT NULL DEFAULT 'dot-demo',
      status TEXT NOT NULL DEFAULT 'accepted', summary TEXT,
      dispatch_state TEXT NOT NULL DEFAULT 'queued',
      created_at TEXT NOT NULL DEFAULT (${now}), updated_at TEXT NOT NULL DEFAULT (${now})
    );
    CREATE INDEX IF NOT EXISTS pending ON tasks(dispatch_state) WHERE dispatch_state <> 'published';
    CREATE TABLE IF NOT EXISTS handoffs(
      handoff_id TEXT PRIMARY KEY NOT NULL, request_id TEXT UNIQUE NOT NULL,
      delivery_token TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
      thread_id TEXT NOT NULL, project_id TEXT NOT NULL, run_id TEXT,
      status TEXT NOT NULL DEFAULT 'accepted',
      created_at TEXT NOT NULL DEFAULT (${now}), updated_at TEXT NOT NULL DEFAULT (${now})
    );
    CREATE INDEX IF NOT EXISTS handoffs_pending ON handoffs(status) WHERE status='accepted';
    CREATE TABLE IF NOT EXISTS work_requests(
      work_request_id TEXT PRIMARY KEY NOT NULL, request_id TEXT UNIQUE NOT NULL,
      delivery_token TEXT UNIQUE NOT NULL, project_scope TEXT NOT NULL CHECK(project_scope='z3-code'),
      goal TEXT NOT NULL, acceptance_criteria TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'awaiting_owner_approval' CHECK(status='awaiting_owner_approval'),
      created_at TEXT NOT NULL DEFAULT (${now})
    );
`);
  if (
    !db
      .prepare("PRAGMA table_info(tasks)")
      .all()
      .some((column) => column.name === "project_scope")
  ) {
    db.exec("ALTER TABLE tasks ADD COLUMN project_scope TEXT NOT NULL DEFAULT 'dot-demo'");
  }
}

// One owner per stateDir (serverOwnership). The queue and notification outbox survive its lifetime.
export async function startBridge(options: {
  stateDir: string;
  uid: number;
  root: string;
  reads?: ReadOptions;
  // Deliberately disabled in live service. Intake is not an execution capability.
  workRequestsEnabled?: boolean;
  workSandbox?: WorkSandbox;
  ready: () => Promise<boolean>;
  publish: (notice: Notice) => Promise<void>;
  handoff?: {
    resolveTarget: () => Promise<HandoffTarget | null>;
    publish: (handoff: Handoff) => Promise<"delivered" | "blocked">;
  };
}) {
  const dir = `${options.stateDir}/guagua-dot`;
  const socketPath = `${dir}/api.sock`;
  const file = `${dir}/tasks.sqlite`;
  const auth = SecureRandom.uuidV4Unsafe();
  if (Buffer.byteLength(socketPath) >= 104) throw new Error("Dot socket path too long");
  NodeFS.mkdirSync(dir, { mode: 0o700, recursive: true });
  const stat = NodeFS.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== options.uid || (stat.mode & 0o077) !== 0)
    throw new Error("Unsafe Dot directory");
  const fd = NodeFS.openSync(
    file,
    NodeFS.constants.O_CREAT | NodeFS.constants.O_RDWR | NodeFS.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const info = NodeFS.fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== options.uid)
      throw new Error("Unsafe Dot database");
    NodeFS.fchmodSync(fd, 0o600);
  } finally {
    NodeFS.closeSync(fd);
  }
  const db = new NodeSqlite.DatabaseSync(file);
  const controller = new AbortController();
  const active = new Set<string>();
  const clients = new Set<NodeNet.Socket>();
  let stopped = false;
  let pendingRetry = false;
  const find = (id: string, byRequest = false) => {
    const task = db
      .prepare(`${selectTask} WHERE ${byRequest ? "request_id" : "task_id"}=?`)
      .get(id) as Task | undefined;
    // Old rows and pending notifications predate summary sanitization.
    return task?.summary ? { ...task, summary: sanitize(task.summary) } : task;
  };

  const findHandoff = (id: string, byRequest = false): Handoff | undefined => {
    const row = db
      .prepare(`${selectHandoff} WHERE ${byRequest ? "request_id" : "handoff_id"}=?`)
      .get(id) as HandoffRow | undefined;
    if (!row) return undefined;
    const { threadId, projectId, runId, ...handoff } = row;
    return { ...handoff, target: { threadId, projectId, runId } };
  };

  const findWorkRequest = (id: string, byRequest = false): WorkRequest | undefined =>
    db
      .prepare(`${selectWorkRequest} WHERE ${byRequest ? "request_id" : "work_request_id"}=?`)
      .get(id) as WorkRequest | undefined;

  async function advanceHandoff(id: string) {
    const handoff = findHandoff(id);
    if (!handoff || handoff.status !== "accepted" || stopped || !options.handoff) return;
    const result = await options.handoff.publish(handoff);
    if (!stopped)
      db.prepare(`UPDATE handoffs SET status=?,updated_at=${now}
      WHERE handoff_id=? AND status='accepted'`).run(result, id);
  }

  function scheduleHandoff(id: string) {
    const key = `handoff:${id}`;
    if (active.has(key) || stopped) return;
    active.add(key);
    void advanceHandoff(id)
      .catch(retryLater)
      .finally(() => active.delete(key));
  }

  async function advance(id: string) {
    const task = find(id);
    if (!task || stopped) return;
    if (task.status === "accepted") {
      await options.publish(task);
      if (stopped) return;
      const claimed = db
        .prepare(`UPDATE tasks SET dispatch_state='claimed',status='running',updated_at=${now}
        WHERE task_id=? AND dispatch_state='queued'`)
        .run(id);
      if (!claimed.changes) return;
      const result = await execute(
        options.root,
        task.projectScope,
        task.goal,
        controller.signal,
        options.reads,
      );
      if (stopped) return;
      db.prepare(`UPDATE tasks SET dispatch_state='finished',status=?,summary=?,updated_at=${now}
        WHERE task_id=? AND dispatch_state='claimed'`).run(result.status, result.summary, id);
    }
    // A previous attempt could have lost its terminal write (e.g. disk full).
    // Single-flight scheduling ensures this claim no longer has a live reader.
    if (task.status === "running") {
      db.prepare(`UPDATE tasks SET dispatch_state='finished',status='failed',updated_at=${now},
        summary='Result unavailable after claim. Not retried.' WHERE task_id=? AND dispatch_state='claimed'`).run(
        id,
      );
    }
    const terminal = find(id);
    if (!terminal || terminal.status === "running") return;
    await options.publish(terminal);
    if (!stopped) db.prepare("UPDATE tasks SET dispatch_state='published' WHERE task_id=?").run(id);
  }

  function retryLater() {
    pendingRetry = true;
  }
  function schedule(id: string) {
    if (active.has(id) || stopped) return;
    active.add(id);
    void advance(id)
      .catch(retryLater)
      .finally(() => active.delete(id));
  }
  let delegation: ReturnType<typeof makeDelegation>;
  function resume() {
    pendingRetry = false;
    delegation.schedule();
    try {
      for (const row of db
        .prepare("SELECT task_id FROM tasks WHERE dispatch_state <> 'published'")
        .all()) {
        schedule(String(row.task_id));
      }
      for (const row of db
        .prepare("SELECT handoff_id FROM handoffs WHERE status='accepted'")
        .all()) {
        scheduleHandoff(String(row.handoff_id));
      }
    } catch {
      retryLater();
    }
  }

  async function request(frame: unknown) {
    if (!record(frame) || frame.auth !== auth) return { error: "unauthorized" };
    const input = frame.input;
    if (!record(input) || Object.keys(frame).length !== 3) return { error: "invalid_request" };
    const { taskId, requestId, goal, allowedActions, projectScope, acceptanceCriteria } = input;
    if (frame.action === "status") {
      const id = taskId ?? requestId;
      if (Object.keys(input).length !== 1 || typeof id !== "string" || !identifier.test(id))
        return { error: "invalid_request" };
      const task = find(id, requestId !== undefined);
      if (task) return task;
      const handoff = findHandoff(id, requestId !== undefined);
      if (handoff) return handoffReceipt(handoff);
      const work = findWorkRequest(id, requestId !== undefined);
      return work
        ? { ...workRequestReceipt(work), ...delegation.receipt(work.workRequestId) }
        : { error: "not_found" };
    }
    if (frame.action === "work_request") {
      if (!options.workRequestsEnabled && !options.workSandbox) return { error: "forbidden" };
      if (
        Object.keys(input).length !== (options.workSandbox ? 6 : 5) ||
        typeof requestId !== "string" ||
        !identifier.test(requestId) ||
        projectScope !== "z3-code" ||
        !Array.isArray(allowedActions) ||
        allowedActions.length !== 1 ||
        allowedActions[0] !== "isolated_code_and_test" ||
        !boundedWorkText(goal) ||
        !boundedWorkText(acceptanceCriteria)
      )
        return { error: "invalid_request" };
      if (find(requestId, true) || findHandoff(requestId, true))
        return { error: "request_conflict" };
      const grantId =
        options.workSandbox && record(input.proof)
          ? delegation.authorize({ requestId, goal, acceptanceCriteria }, input.proof)
          : undefined;
      if (options.workSandbox && !grantId) return { error: "forbidden" };
      const existing = findWorkRequest(requestId, true);
      if (existing) {
        if (existing.goal !== goal || existing.acceptanceCriteria !== acceptanceCriteria)
          return { error: "request_conflict" };
        return { ...workRequestReceipt(existing), ...delegation.receipt(existing.workRequestId) };
      }
      const id = SecureRandom.uuidV4Unsafe();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(`INSERT INTO work_requests(work_request_id,request_id,delivery_token,project_scope,goal,acceptance_criteria)
          VALUES(?,?,?,?,?,?)`).run(
          id,
          requestId,
          SecureRandom.uuidV4Unsafe(),
          projectScope,
          goal,
          acceptanceCriteria,
        );
        if (grantId) delegation.enqueue(id, grantId);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      const receipt = { ...workRequestReceipt(findWorkRequest(id)!), ...delegation.receipt(id) };
      if (grantId) delegation.schedule();
      return receipt;
    }
    if (frame.action === "handoff") {
      if (!options.handoff) return { error: "forbidden" };
      const { text, kind } = input;
      if (
        Object.keys(input).length !== 3 ||
        typeof requestId !== "string" ||
        !identifier.test(requestId) ||
        (kind !== "plan" && kind !== "suggestion" && kind !== "todo") ||
        typeof text !== "string" ||
        !text.trim() ||
        Buffer.byteLength(text, "utf8") > 4096 ||
        text !== text.toWellFormed() ||
        /[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\t]/g, ""))
      )
        return { error: "invalid_request" };
      if (find(requestId, true) || findWorkRequest(requestId, true))
        return { error: "request_conflict" };
      if (!findHandoff(requestId, true)) {
        const target = await options.handoff.resolveTarget();
        if (!target || stopped) return { error: "service_unavailable" };
        // Re-check after await. No other request can interleave the synchronous INSERT.
        if (find(requestId, true) || findWorkRequest(requestId, true))
          return { error: "request_conflict" };
        const id = SecureRandom.uuidV4Unsafe();
        const inserted = db
          .prepare(`INSERT INTO handoffs(handoff_id,request_id,delivery_token,
          kind,text,thread_id,project_id,run_id) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(request_id) DO NOTHING`)
          .run(
            id,
            requestId,
            SecureRandom.uuidV4Unsafe(),
            kind,
            text,
            target.threadId,
            target.projectId,
            target.runId,
          );
        if (inserted.changes) scheduleHandoff(id);
      }
      const handoff = findHandoff(requestId, true);
      return handoff?.kind === kind && handoff.text === text
        ? handoffReceipt(handoff)
        : { error: "request_conflict" };
    }
    if (frame.action !== "dispatch") return { error: "forbidden" };
    if (typeof requestId !== "string" || !identifier.test(requestId))
      return { error: "invalid_request" };
    if (
      Object.keys(input).length !== 5 ||
      !Array.isArray(allowedActions) ||
      allowedActions.length !== 1 ||
      allowedActions[0] !== "read_only" ||
      typeof projectScope !== "string" ||
      typeof goal !== "string" ||
      typeof acceptanceCriteria !== "string" ||
      lookup(projectScope, goal)?.[2] !== acceptanceCriteria
    )
      return { error: "forbidden" };
    // Scope and goal uniquely determine the accepted contract.
    if (findHandoff(requestId, true) || findWorkRequest(requestId, true))
      return { error: "request_conflict" };
    if (!find(requestId, true)) {
      if (!(await options.ready()) || stopped) return { error: "service_unavailable" };
      if (findHandoff(requestId, true) || findWorkRequest(requestId, true))
        return { error: "request_conflict" };
      const id = SecureRandom.uuidV4Unsafe();
      const inserted = db
        .prepare(`INSERT INTO tasks(task_id,request_id,delivery_token,project_scope,goal)
        VALUES(?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING`)
        .run(id, requestId, SecureRandom.uuidV4Unsafe(), projectScope, goal);
      if (inserted.changes) schedule(id);
    }
    const task = find(requestId, true);
    return task?.projectScope === projectScope && task.goal === goal
      ? task
      : { error: "request_conflict" };
  }

  const server = NodeNet.createServer((client) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    client.on("error", () => client.destroy());
    client.setTimeout(5000, () => client.destroy());
    let data = "";
    client.setEncoding("utf8");
    client.on("data", (chunk) => {
      data += chunk;
      if (data.length > 8192) return client.destroy();
      if (!data.includes("\n")) return;
      client.pause();
      const respond = (value: unknown) => client.end(JSON.stringify(value) + "\n");
      try {
        void request(JSON.parse(data)).then(respond, () =>
          respond({ error: "service_unavailable" }),
        );
      } catch {
        respond({ error: "invalid_request" });
      }
    });
  });
  server.maxConnections = 32;
  const close = () => {
    if (stopped) return;
    stopped = true;
    controller.abort();
    delegation?.close();

    for (const client of clients) client.destroy();
    if (server.listening) server.close();
    db.close();
  };
  try {
    initialize(db);
    delegation = makeDelegation(db, options.workSandbox, options.publish, retryLater);
    const key = `${dir}/auth`;
    NodeFS.rmSync(key, { force: true });
    NodeFS.writeFileSync(key, auth, { mode: 0o600, flag: "wx" });
    NodeFS.rmSync(socketPath, { force: true });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    NodeFS.chmodSync(socketPath, 0o600);
    resume();
    return {
      close,
      owner: delegation.owner,
      retryPending: () => {
        if (!stopped && pendingRetry) resume();
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
