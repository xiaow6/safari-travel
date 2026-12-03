/**
 * Import a Safiri JSON data file into an empty, migrated Postgres database.
 *
 *   DATABASE_URL=postgres://… npm run db:import -- .local/safiri-demo.json
 *
 * Stop the application first (the store lock is taken). Refuses unless every
 * collection table is empty. Everything is written in one transaction, then
 * read back and checked: same rows byte for byte and in order, an intact
 * audit hash chain, and the ID counter beyond every existing ID.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { emptyState } from "../lib/db/store";
import { parseDataFile } from "../lib/db/json-backend";
import { connectPg, redact } from "../lib/db/postgres/client";
import { importSnapshot } from "../lib/db/postgres/import";
import { getPersistenceConfig } from "../lib/server/config";

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0].startsWith("-")) {
    console.error("Usage: npm run db:import -- <safiri-data.json>");
    process.exit(2);
  }
  const config = getPersistenceConfig();
  if (config.kind !== "postgres") throw new Error("Set DATABASE_URL (and not SAFIRI_DATA_FILE) to the database to import into.");
  const file = resolve(args[0]);
  const snapshot = parseDataFile(readFileSync(file, "utf8"), emptyState);

  const client = await connectPg(config.url);
  try {
    const report = await importSnapshot(client, snapshot);
    for (const [table, count] of Object.entries(report.rows)) console.log(`  ${table.padEnd(22)} ${count}`);
    console.log(`Imported ${report.total} rows from ${args[0]}. Audit chain intact (${report.auditEntries} entries). Next ID ${report.nextId}.`);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(redact(error instanceof Error ? error.message : String(error), process.env.DATABASE_URL));
  process.exit(1);
});
