/**
 * Lazy bootstrap. The first time anything hits the API/server side, we seed
 * the store from disk, seeding only an empty demo. Subsequent calls (including
 * Next development hot reloads) reuse the same singleton.
 */

import { db } from "../db/store";
import { seed } from "../seed/seed";
import { resolve } from "node:path";

function dataFile(): string | null {
  const configured = process.env.SAFIRI_DATA_FILE?.trim();
  if (configured === ":memory:") return null;
  if (configured) return resolve(configured);
  // Node's test runner uses isolated in-memory stores by default. Persistence
  // tests can opt into their own temporary path without touching demo data.
  if (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) return null;
  return resolve(process.cwd(), ".local", "safiri-demo.json");
}

export function ensureBooted() {
  if (db.bootstrapped) return;
  if (!db.loaded) db.loadSync(dataFile());
  if (Object.values(db.state).every((table) => table.length === 0)) {
    seed();
  }
  db.flushSync();
  db.bootstrapped = true;
}
