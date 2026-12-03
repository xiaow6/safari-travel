/**
 * Store bootstrap.
 *
 * JSON file / memory: lazy and synchronous. The first time anything hits the
 * API/server side, we restore the store from disk, seeding only an empty
 * demo. Subsequent calls (including Next development hot reloads) reuse the
 * same singleton.
 *
 * Postgres (DATABASE_URL): loading is asynchronous, so it happens once at
 * server start in `instrumentation.ts` (and in scripts via `bootStore()`),
 * before any request is served. `ensureBooted()` then only confirms it.
 */

import { db, emptyState } from "../db/store";
import { seed } from "../seed/seed";
import { getPersistenceConfig } from "./config";
import { resolve } from "node:path";

function dataFile(): string | null {
  const config = getPersistenceConfig();
  if (config.kind === "memory") return null;
  if (config.kind === "file") return resolve(config.path);
  if (config.kind === "postgres") throw new Error("dataFile() is not used with DATABASE_URL.");
  // Node's test runner uses isolated in-memory stores by default. Persistence
  // tests can opt into their own temporary path without touching demo data.
  if (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) return null;
  return resolve(process.cwd(), ".local", "safiri-demo.json");
}

const isEmpty = () => Object.values(db.state).every((table) => table.length === 0);

export function ensureBooted() {
  if (db.bootstrapped) return;
  if (getPersistenceConfig().kind === "postgres") {
    throw new Error(
      "The Postgres store was not opened in this process. The server opens it at start (instrumentation.ts); scripts must await bootStore() first.",
    );
  }
  if (!db.loaded) db.loadSync(dataFile());
  if (isEmpty()) {
    seed();
  }
  db.flushSync();
  db.bootstrapped = true;
}

const globalBoot = globalThis as typeof globalThis & { safiriBoot?: Promise<void> };

/**
 * Open the configured store and seed an empty one. Works for every backend;
 * with Postgres it connects, takes the single-instance lock, checks the
 * schema version and loads all rows. Safe to call more than once.
 */
export function bootStore(): Promise<void> {
  if (db.bootstrapped) return Promise.resolve();
  const config = getPersistenceConfig();
  if (config.kind !== "postgres") {
    try {
      ensureBooted();
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error);
    }
  }
  globalBoot.safiriBoot ??= (async () => {
    const { openPostgresBackend } = await import("../db/postgres/backend");
    const backend = await openPostgresBackend(config.url, emptyState);
    await db.open(backend);
    if (isEmpty()) {
      seed();
      // seed() fills db.state outside a transaction; this commits all of it.
      await db.flush();
    }
    db.bootstrapped = true;
  })().catch(async (error) => {
    globalBoot.safiriBoot = undefined;
    await db.close().catch(() => {});
    throw error;
  });
  return globalBoot.safiriBoot;
}

/** Close the store (scripts call this so the process can exit). */
export async function shutdownStore() {
  globalBoot.safiriBoot = undefined;
  await db.close();
}
