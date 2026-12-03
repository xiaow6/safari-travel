/**
 * Node-only server start hook, loaded by instrumentation.ts.
 *
 * With DATABASE_URL the store is opened here: connect, take the
 * single-instance advisory lock, check the schema version, load every row
 * and seed an empty database. Any failure stops the server instead of
 * serving with an empty or wrong store. JSON and memory stores keep their
 * lazy first-request bootstrap, so their behaviour is unchanged.
 */
import { getPersistenceConfig } from "./config";
import { bootStore } from "./bootstrap";
import { redact } from "../db/postgres/client";

function refuse(error: unknown): never {
  const message = redact(error instanceof Error ? error.message : String(error), process.env.DATABASE_URL);
  console.error(`[safiri] Refusing to start: ${message}`);
  process.exit(1);
}

export async function startStore() {
  let kind: string;
  try {
    kind = getPersistenceConfig().kind;
  } catch (error) {
    refuse(error);
  }
  if (kind !== "postgres") return;
  try {
    await bootStore();
    console.log("[safiri] Postgres store opened (schema checked, single-instance lock held).");
  } catch (error) {
    refuse(error);
  }
}
