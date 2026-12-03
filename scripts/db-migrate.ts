/**
 * Apply pending SQL migrations from db/migrations to DATABASE_URL.
 *
 *   DATABASE_URL=postgres://… npm run db:migrate
 *
 * Refuses while the application (or an import) holds the store lock. Back up
 * a production database before running it. The connection string is never
 * printed.
 */
import { connectPg, redact } from "../lib/db/postgres/client";
import { migrate, readMigrations } from "../lib/db/postgres/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../lib/db/postgres/constants";
import { getPersistenceConfig } from "../lib/server/config";

async function main() {
  const config = getPersistenceConfig();
  if (config.kind !== "postgres") throw new Error("Set DATABASE_URL to the database to migrate.");
  const migrations = readMigrations();
  if (migrations.length !== EXPECTED_SCHEMA_VERSION) {
    throw new Error(`db/migrations has ${migrations.length} migrations but EXPECTED_SCHEMA_VERSION is ${EXPECTED_SCHEMA_VERSION}.`);
  }
  const client = await connectPg(config.url);
  try {
    const result = await migrate(client, migrations, (line) => console.log(line));
    console.log(result.applied.length
      ? `Schema version ${result.from} → ${result.to}.`
      : `Schema is up to date (version ${result.to}).`);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(redact(error instanceof Error ? error.message : String(error), process.env.DATABASE_URL));
  process.exit(1);
});
