/**
 * Import a JSON-store snapshot into an empty, migrated Postgres database and
 * prove the result: rows identical and in order, audit chain intact, ID
 * counter beyond every existing ID. Used by `npm run db:import`.
 */

import { resumeNextId, type PersistedSnapshot } from "../backend";
import { db, emptyState, verifyAuditChain, type DBState } from "../store";
import { StoreStartupError, type SqlClient } from "./client";
import { PostgresBackend } from "./backend";

export interface ImportReport {
  rows: Record<string, number>;
  total: number;
  auditEntries: number;
  nextId: number;
}

function chainBreak(state: DBState) {
  const saved = db.state;
  try {
    db.state = state;
    return verifyAuditChain();
  } finally {
    db.state = saved;
  }
}

export async function importSnapshot(client: SqlClient, snapshot: PersistedSnapshot): Promise<ImportReport> {
  const sourceBreak = chainBreak(snapshot.state);
  if (sourceBreak !== -1) {
    throw new Error(`The source file's audit chain is broken at entry ${sourceBreak}; nothing was imported.`);
  }
  const target = new PostgresBackend(client, emptyState, { ownsClient: false });
  await target.load();
  try {
    if (!target.isEmpty()) {
      throw new StoreStartupError("The target database already holds Safiri data; import only into an empty, freshly migrated database. Nothing was imported.");
    }
    await target.commit(snapshot);
  } finally {
    await target.close();
  }

  // Read everything back through a fresh backend, as a restarted app would.
  const check = new PostgresBackend(client, emptyState, { ownsClient: false });
  try {
    const loaded = await check.load();
    const rows: Record<string, number> = {};
    for (const key of Object.keys(emptyState()) as Array<keyof DBState>) {
      const expected = JSON.stringify(snapshot.state[key]);
      const actual = JSON.stringify(loaded.state[key]);
      if (expected !== actual) {
        throw new Error(`Verification failed after import: collection ${key} differs from the source. The database is not clean; drop it, migrate again and retry.`);
      }
      rows[key] = loaded.state[key].length;
    }
    const loadedBreak = chainBreak(loaded.state);
    if (loadedBreak !== -1) throw new Error(`Verification failed after import: audit chain broken at entry ${loadedBreak}.`);
    if (loaded.nextId !== snapshot.nextId || loaded.nextId < resumeNextId(loaded.state, undefined)) {
      throw new Error(`Verification failed after import: next ID ${loaded.nextId}, expected ${snapshot.nextId}.`);
    }
    return {
      rows,
      total: Object.values(rows).reduce((sum, count) => sum + count, 0),
      auditEntries: loaded.state.auditLog.length,
      nextId: loaded.nextId,
    };
  } finally {
    await check.close();
  }
}
