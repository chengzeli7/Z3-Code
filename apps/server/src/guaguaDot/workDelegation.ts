// oxlint-disable-next-line effecttsgo/node-builtin-import -- Verify a detached Ed25519 signature without importing any signing secret.
import * as NodeCrypto from "node:crypto";
import type * as NodeSqlite from "node:sqlite";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type { Notice } from "./bridge.ts";
import { runIsolatedWork, sandboxId, type WorkSandbox } from "./workSandbox.ts";

type Grant = { id: string; publicKey: string; policy: string };
type Work = { requestId: string; goal: string; acceptanceCriteria: string };
type Job = Work & { taskId: string; grantId: string; status: string; published: number };

export function workStatement(id: string, intent: string, expires: number, work: Work) {
  return Buffer.from(
    JSON.stringify([
      "dot-work-v1",
      id,
      "work_request",
      "z3-code",
      "isolated_code_and_test",
      intent,
      expires,
      work.requestId,
      work.goal,
      work.acceptanceCriteria,
    ]),
  );
}

export function makeDelegation(
  db: NodeSqlite.DatabaseSync,
  sandbox: WorkSandbox | undefined,
  publish: (notice: Notice) => Promise<void>,
  retry: () => void,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_grant(
      slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL, publicKey TEXT NOT NULL, policy TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS work_jobs(
      taskId TEXT PRIMARY KEY, grantId TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'accepted',
      published INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS work_pending ON work_jobs(published) WHERE published=0;
    UPDATE work_jobs SET status='interrupted' WHERE status='running';
  `);
  const policyOf = (candidate: WorkSandbox) => {
    try {
      return sandboxId(candidate);
    } catch {
      return undefined;
    }
  };
  // Missing provisioning disables only execution. The old inbox must remain reachable.
  const config = sandbox && policyOf(sandbox) ? Object.freeze({ ...sandbox }) : undefined;
  const current = () =>
    stopped
      ? undefined
      : (db.prepare("SELECT id,publicKey,policy FROM work_grant").get() as Grant | undefined);
  let lifetime = new AbortController();
  let stopped = false;
  let busy = false;

  // In-process owner capability only. Never expose these methods through the socket.
  const revoke = () => {
    if (stopped) return;
    db.exec("DELETE FROM work_grant");
    lifetime.abort();
    lifetime = new AbortController();
    schedule();
  };
  const grant = (publicKey: string) => {
    if (!config || stopped) throw new Error("No offline executor");
    const key = NodeCrypto.createPublicKey(publicKey);
    if (
      key.asymmetricKeyType !== "ed25519" ||
      key.export({ type: "spki", format: "pem" }) !== publicKey
    )
      throw new Error("Invalid Dot public key");
    const policy = sandboxId(config);
    const id = SecureRandom.uuidV4Unsafe();
    revoke();
    db.prepare("INSERT INTO work_grant VALUES(1,?,?,?)").run(id, publicKey, policy);
    return id;
  };

  const authorize = (work: Work, proof: Record<string, unknown>) => {
    const active = current();
    const { intent, expires, signature } = proof;
    const now = Number(db.prepare("SELECT unixepoch() AS seconds").get()?.seconds);
    if (
      !config ||
      !active ||
      Object.keys(proof).length !== 3 ||
      (intent !== "开工" && intent !== "交给小米粥做") ||
      typeof expires !== "number" ||
      !Number.isSafeInteger(expires) ||
      expires <= now ||
      expires > now + 90 ||
      typeof signature !== "string" ||
      !/^[\w-]{86}$/.test(signature) ||
      !NodeCrypto.verify(
        null,
        workStatement(active.id, intent, expires, work),
        active.publicKey,
        Buffer.from(signature, "base64url"),
      ) ||
      policyOf(config) !== active.policy
    )
      return;
    return active.id;
  };
  const receipt = (id: string) =>
    db.prepare("SELECT taskId,status FROM work_jobs WHERE taskId=?").get(id);
  const enqueue = (id: string, grantId: string) => {
    db.prepare("INSERT INTO work_jobs(taskId,grantId) VALUES(?,?)").run(id, grantId);
  };

  // Serialize execution. An ambiguous claim after interruption is terminal, never relaunched.
  async function drain() {
    try {
      while (!stopped) {
        const job = db
          .prepare(`SELECT j.*, w.request_id AS requestId,w.goal,w.acceptance_criteria AS acceptanceCriteria
        FROM work_jobs j JOIN work_requests w ON w.work_request_id=j.taskId
        WHERE j.published=0 ORDER BY j.rowid LIMIT 1`)
          .get() as Job | undefined;
        if (!job) return;
        const { taskId, grantId } = job;
        const notice = {
          taskId,
          projectScope: "z3-code",
          goal: "隔离修改与本地测试",
          summary: null,
        };
        if (job.status === "accepted") {
          const signal = lifetime.signal;
          await publish({ ...notice, status: "accepted" });
          if (stopped) return;
          let status = "cancelled";
          try {
            const active = current();
            if (
              !signal.aborted &&
              active?.id === grantId &&
              config &&
              active.policy === sandboxId(config)
            ) {
              db.prepare("UPDATE work_jobs SET status='running' WHERE taskId=?").run(taskId);
              await runIsolatedWork(config, job, signal, active.policy);
              status = "completed";
            }
          } catch {
            status = signal.aborted ? "cancelled" : "failed";
          }
          if (stopped) return;
          db.prepare("UPDATE work_jobs SET status=? WHERE taskId=?").run(status, taskId);
          continue;
        }
        await publish({
          ...notice,
          status: job.status,
          summary: job.status === "completed" ? "隔离修改与本地校验通过" : "未确认完成，未自动重试",
        });
        if (!stopped) db.prepare("UPDATE work_jobs SET published=1 WHERE taskId=?").run(taskId);
      }
    } finally {
      busy = false;
    }
  }
  function schedule() {
    if (busy || stopped) return;
    busy = true;
    void drain().catch(retry);
  }
  return {
    authorize,
    enqueue,
    receipt,
    schedule,
    owner: {
      grant,
      revoke,
      current,
      get available() {
        return !stopped && !!config && !!policyOf(config);
      },
    },
    close: () => {
      stopped = true;
      lifetime.abort();
    },
  };
}
