/**
 * JSON-file backend: the whole state is one file, rewritten atomically
 * (temporary file + rename) after every transaction. Writes are queued so
 * two flushes never interleave. Behaviour is unchanged from the original
 * store; it only moved behind the backend interface.
 */

import { promises as fs, readFileSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { resumeNextId, type PersistedSnapshot, type PersistenceBackend } from "./backend";
import type { DBState } from "./store";

export class JsonFileBackend implements PersistenceBackend {
  readonly kind = "file" as const;
  readonly survivesRestart = true;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(readonly file: string, private readonly emptyState: () => DBState) {}

  async load() {
    await this.writeQueue.catch(() => {});
    return this.loadSync();
  }

  /** Synchronous restore, used by the lazy bootstrap. Null when the file does not exist. */
  loadSync(): PersistedSnapshot | null {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return null;
    }
    return parseDataFile(text, this.emptyState);
  }

  /** Used only during bootstrap, before any asynchronous transaction runs. */
  persistSync(snapshot: PersistedSnapshot) {
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(temporary, serialize(snapshot), { mode: 0o600 });
      renameSync(temporary, this.file);
    } finally {
      try { unlinkSync(temporary); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  }

  /** Serialize state to disk. Multiple flushes are queued to avoid corruption. */
  flush(snapshot: PersistedSnapshot): Promise<void> {
    const file = this.file;
    const text = serialize(snapshot);
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
      await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 });
      try {
        await fs.writeFile(temporary, text, { mode: 0o600 });
        await fs.rename(temporary, file);
      } finally {
        await fs.unlink(temporary).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
    });
    return this.writeQueue;
  }

  commit(snapshot: PersistedSnapshot) {
    return this.flush(snapshot);
  }

  async close() {
    await this.writeQueue.catch(() => {});
  }
}

function serialize(snapshot: PersistedSnapshot) {
  return JSON.stringify({ ...snapshot.state, _meta: { version: 1, nextId: snapshot.nextId } });
}

/** Parse a Safiri JSON data file (also used by `npm run db:import`). */
export function parseDataFile(text: string, emptyState: () => DBState): PersistedSnapshot {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid Safiri data file; existing data has not been changed.");
  }
  const saved = parsed as Record<string, unknown>;
  const restored = emptyState();
  // These tables existed in the first demo format. Missing newer tables
  // are added without reseeding or discarding existing records.
  for (const key of Object.keys(restored) as Array<keyof DBState>) {
    const value = saved[key];
    if (value === undefined && !["organizations", "users", "trips"].includes(key)) continue;
    if (!Array.isArray(value)) {
      throw new Error(`Invalid Safiri data table: ${key}. Existing data has not been changed.`);
    }
    Object.assign(restored, { [key]: value });
  }
  const metadata = saved._meta as { nextId?: unknown } | undefined;
  return { state: restored, nextId: resumeNextId(restored, metadata?.nextId) };
}
