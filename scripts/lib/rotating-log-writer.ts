// @effect-diagnostics nodeBuiltinImport:off - Manages native file descriptors and inode reopen checks for bounded log rotation.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export const DEFAULT_ROTATING_LOG_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_ROTATING_LOG_MAX_FILES = 3;
export const DEFAULT_ROTATING_LOG_STAT_INTERVAL_MS = 1_000;
export const DEFAULT_ROTATING_LOG_MAX_PENDING_BYTES = 8 * 1024 * 1024;

export interface RotatingLogWriterOptions {
  readonly filePath: string;
  readonly maxBytes?: number | undefined;
  readonly maxFiles?: number | undefined;
  readonly statCheckIntervalMs?: number | undefined;
  readonly maxPendingBytes?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface RotatingLogWriter {
  readonly write: (chunk: string | Uint8Array) => void;
  readonly flush: () => Promise<void>;
  readonly close: () => Promise<void>;
}

const isNotFoundError = (cause: unknown): boolean =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";

async function pruneOverflowBackups(filePath: string, maxFiles: number): Promise<void> {
  const dir = NodePath.dirname(filePath);
  const baseName = NodePath.basename(filePath);
  const entries = await NodeFSP.readdir(dir).catch(() => [] as Array<string>);
  for (const entry of entries) {
    if (!entry.startsWith(`${baseName}.`)) continue;
    const suffixText = entry.slice(baseName.length + 1);
    const suffix = Number(suffixText);
    if (!Number.isInteger(suffix) || String(suffix) !== suffixText || suffix <= maxFiles) {
      continue;
    }
    await NodeFSP.rm(NodePath.join(dir, entry), { force: true }).catch(() => undefined);
  }
}

async function rotateLogFiles(filePath: string, maxFiles: number): Promise<void> {
  const backup = (index: number) => `${filePath}.${index}`;
  await NodeFSP.rm(backup(maxFiles), { force: true }).catch(() => undefined);
  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    try {
      await NodeFSP.rename(backup(index), backup(index + 1));
    } catch (cause) {
      if (!isNotFoundError(cause)) throw cause;
    }
  }
  try {
    await NodeFSP.rename(filePath, backup(1));
  } catch (cause) {
    if (!isNotFoundError(cause)) throw cause;
  }
  await pruneOverflowBackups(filePath, maxFiles);
}

async function writeBufferFully(handle: NodeFSP.FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
    if (bytesWritten <= 0) {
      throw new Error("Short write while appending to rotating log file.");
    }
    offset += bytesWritten;
  }
}

/**
 * Writer-owned bounded rotating log sink that reopens its file handle after
 * size rotation or external unlink/rename/truncation without crashing callers.
 */
export function createRotatingLogWriter(options: RotatingLogWriterOptions): RotatingLogWriter {
  const maxBytes = options.maxBytes ?? DEFAULT_ROTATING_LOG_MAX_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_ROTATING_LOG_MAX_FILES;
  const statCheckIntervalMs = options.statCheckIntervalMs ?? DEFAULT_ROTATING_LOG_STAT_INTERVAL_MS;
  const maxPendingBytes = options.maxPendingBytes ?? DEFAULT_ROTATING_LOG_MAX_PENDING_BYTES;
  const now = options.now ?? Date.now;

  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError(`maxBytes must be a positive integer (received ${String(maxBytes)})`);
  }
  if (!Number.isInteger(maxFiles) || maxFiles < 1) {
    throw new RangeError(`maxFiles must be a positive integer (received ${String(maxFiles)})`);
  }
  if (statCheckIntervalMs < 0) {
    throw new RangeError(
      `statCheckIntervalMs must be >= 0 (received ${String(statCheckIntervalMs)})`,
    );
  }
  if (maxPendingBytes < 1) {
    throw new RangeError(`maxPendingBytes must be >= 1 (received ${String(maxPendingBytes)})`);
  }

  const filePath = options.filePath;
  const openFlags =
    NodeFS.constants.O_WRONLY | NodeFS.constants.O_CREAT | NodeFS.constants.O_APPEND;

  let handle: NodeFSP.FileHandle | null = null;
  let openedIno: number | null = null;
  let currentSize = 0;
  let lastStatCheckMs = 0;
  let pending: Array<Buffer> = [];
  let pendingBytes = 0;
  let draining = false;
  let closed = false;
  let drainPromise: Promise<void> = Promise.resolve();

  const closeHandleQuietly = async (): Promise<void> => {
    const active = handle;
    handle = null;
    openedIno = null;
    if (active !== null) {
      await active.close().catch(() => undefined);
    }
  };

  const openHandle = async (timestampMs: number): Promise<NodeFSP.FileHandle> => {
    await NodeFSP.mkdir(NodePath.dirname(filePath), { recursive: true });
    const opened = await NodeFSP.open(filePath, openFlags, 0o600);
    const stats = await opened.stat();
    handle = opened;
    openedIno = stats.ino;
    currentSize = stats.size;
    lastStatCheckMs = timestampMs;
    return opened;
  };

  const ensureReadyHandle = async (nextBytes: number): Promise<NodeFSP.FileHandle> => {
    const timestampMs = now();
    if (handle === null) {
      await openHandle(timestampMs);
    } else if (
      timestampMs - lastStatCheckMs >= statCheckIntervalMs ||
      (currentSize > 0 && currentSize + nextBytes > maxBytes)
    ) {
      lastStatCheckMs = timestampMs;
      const pathStats = await NodeFSP.stat(filePath).catch(() => null);
      if (pathStats === null || pathStats.ino !== openedIno) {
        await closeHandleQuietly();
        await openHandle(timestampMs);
      } else {
        currentSize = pathStats.size;
      }
    }

    if (currentSize > 0 && currentSize + nextBytes > maxBytes) {
      await closeHandleQuietly();
      await rotateLogFiles(filePath, maxFiles);
      await openHandle(timestampMs);
    }

    return handle ?? (await openHandle(timestampMs));
  };

  const drainLoop = async (): Promise<void> => {
    draining = true;
    try {
      while (pending.length > 0) {
        const chunk = pending.shift()!;
        pendingBytes -= chunk.length;
        try {
          const target = await ensureReadyHandle(chunk.length);
          await writeBufferFully(target, chunk);
          currentSize += chunk.length;
        } catch {
          await closeHandleQuietly();
        }
      }
    } finally {
      draining = false;
    }
  };

  const scheduleDrain = (): void => {
    if (draining || pending.length === 0) return;
    drainPromise = drainLoop();
  };

  const write = (chunk: string | Uint8Array): void => {
    if (closed) return;
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk);
    if (buffer.length === 0) return;
    if (pendingBytes + buffer.length > maxPendingBytes) {
      return;
    }
    pending.push(buffer);
    pendingBytes += buffer.length;
    scheduleDrain();
  };

  const flush = async (): Promise<void> => {
    for (;;) {
      scheduleDrain();
      if (!draining && pending.length === 0) break;
      await drainPromise;
    }
  };

  const close = async (): Promise<void> => {
    closed = true;
    await flush();
    await closeHandleQuietly();
  };

  return { write, flush, close };
}
