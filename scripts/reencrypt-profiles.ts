/**
 * Re-encrypt protected profile fields under the current data key.
 *
 *   SAFIRI_DATA_KEY=<new> SAFIRI_DATA_KEYS_PREVIOUS=<old> npx tsx scripts/reencrypt-profiles.ts
 *
 * Uses the same store as the application (SAFIRI_DATA_FILE or DATABASE_URL);
 * stop the application first: one process per data file. Prints counts only,
 * never values. Keep the old key in SAFIRI_DATA_KEYS_PREVIOUS until the run
 * reports 0 unreadable values.
 */
import { db } from "../lib/db/store";
import { bootStore, shutdownStore } from "../lib/server/bootstrap";
import { reencryptProfiles } from "../lib/profile/rotate";

async function main() {
  await bootStore();
  if (db.persistence.kind === "memory") throw new Error("SAFIRI_DATA_FILE is :memory:; nothing would be saved.");
  const result = await db.tx(() => reencryptProfiles());
  console.log(`Key ${result.keyId}: ${result.reencrypted} value(s) re-encrypted, ${result.current} already current, ${result.unreadable} unreadable.`);
  if (result.unreadable) process.exitCode = 1;
}

main().then(() => shutdownStore()).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
