/**
 * Persistence backends for the in-memory store (`lib/db/store.ts`).
 *
 * The application reads and writes `db.state` synchronously; a backend only
 * decides where that state is restored from at start and how the outcome of
 * one `db.tx` is made durable. Implementations: memory (nothing persisted),
 * JSON file (`json-backend.ts`) and Postgres (`postgres/backend.ts`).
 */

import type { DBState } from "./store";

export interface PersistedSnapshot {
  state: DBState;
  nextId: number;
}

/** What one commit wrote. Rows are counted per table; meta is the ID counter. */
export interface CommitStats {
  upserted: number;
  deleted: number;
  /** Rows whose only change was their position (re-ordering a collection). */
  repositioned: number;
  metaWritten: boolean;
  tables: Record<string, { upserted: number; deleted: number }>;
}

export interface PersistenceBackend {
  readonly kind: "memory" | "file" | "postgres";
  readonly survivesRestart: boolean;
  /** Restore everything; null when nothing has been saved yet. */
  load(): Promise<PersistedSnapshot | null>;
  /**
   * Make the state after one successful `db.tx` durable, atomically. The
   * backend decides what to write (the whole file, or only changed rows). A
   * rejection makes the store roll its memory back to before the transaction.
   */
  commit(snapshot: PersistedSnapshot): Promise<CommitStats | void>;
  /** Release connections, locks and pending writes. */
  close(): Promise<void>;
}

export class MemoryBackend implements PersistenceBackend {
  readonly kind = "memory" as const;
  readonly survivesRestart = false;
  async load() { return null; }
  async commit() {}
  async close() {}
}

/**
 * Old data has no counter, or a counter behind its rows. Resume beyond every
 * numeric ID so a restart can never reuse a trip, receipt, task or run ID.
 */
export function resumeNextId(state: DBState, saved: unknown): number {
  const largestId = (Object.values(state) as Array<Array<Record<string, unknown>>>).flat().reduce((max, row) => {
    const id = row && "id" in row ? String(row.id) : "";
    const suffix = /^[^-]+-(\d{6,})$/.exec(id)?.[1];
    return suffix ? Math.max(max, Number(suffix)) : max;
  }, 0);
  const savedNextId = typeof saved === "number" && Number.isSafeInteger(saved) ? saved : 1;
  return Math.max(largestId + 1, savedNextId, 1);
}
