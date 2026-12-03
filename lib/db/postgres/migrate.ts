/**
 * Versioned SQL migrations from `db/migrations/NNNN_name.sql`. Each pending
 * migration runs in its own transaction together with its history row and
 * the schema version in `safiri_meta`. Applied files may not change: their
 * SHA-256 is recorded and checked on every run.
 */

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { StoreStartupError, type SqlClient } from "./client";
import { STORE_LOCK_KEY } from "./constants";

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export const MIGRATIONS_DIR = resolve(process.cwd(), "db", "migrations");

export function readMigrations(dir = MIGRATIONS_DIR): Migration[] {
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
  const migrations = files.map((file) => {
    const match = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(file);
    if (!match) throw new Error(`Migration file name must look like 0001_name.sql: ${file}`);
    const sql = readFileSync(resolve(dir, file), "utf8");
    return {
      version: Number(match[1]),
      name: match[2],
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
  });
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(`Migrations must be numbered 0001, 0002, … without gaps; found ${String(migration.version).padStart(4, "0")} at position ${index + 1}.`);
    }
  });
  return migrations;
}

export interface MigrateResult {
  from: number;
  to: number;
  applied: string[];
}

/**
 * Bring the database to the newest migration. Refuses while the application
 * (or another migration) holds the store lock, and refuses when an applied
 * migration's file has changed or the database is newer than this code.
 */
export async function migrate(client: SqlClient, migrations: Migration[], log: (line: string) => void = () => {}): Promise<MigrateResult> {
  const [{ ok }] = (await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1::bigint) as ok", [STORE_LOCK_KEY])).rows;
  if (!ok) {
    throw new StoreStartupError("Another process holds the Safiri store lock (the application, an import or a migration). Stop it before migrating.");
  }
  try {
    await client.exec(`create table if not exists safiri_schema_migrations (
      version integer primary key,
      name text not null,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`);
    const applied = (await client.query<{ version: number; name: string; checksum: string }>(
      "select version, name, checksum from safiri_schema_migrations order by version",
    )).rows;
    for (const row of applied) {
      const file = migrations.find((migration) => migration.version === row.version);
      if (!file) {
        throw new StoreStartupError(`The database has migration ${row.version} (${row.name}), which this code does not have. It was written by a newer version; do not run older code against it.`);
      }
      if (file.checksum !== row.checksum) {
        throw new StoreStartupError(`Migration ${String(row.version).padStart(4, "0")}_${row.name}.sql changed after it was applied. Never edit an applied migration; add a new one.`);
      }
    }
    const from = applied.length ? applied[applied.length - 1].version : 0;
    const done: string[] = [];
    for (const migration of migrations.filter((candidate) => candidate.version > from)) {
      const label = `${String(migration.version).padStart(4, "0")}_${migration.name}`;
      await client.exec("begin");
      try {
        await client.exec(migration.sql);
        await client.query(
          "insert into safiri_schema_migrations (version, name, checksum) values ($1, $2, $3)",
          [migration.version, migration.name, migration.checksum],
        );
        await client.query(
          `insert into safiri_meta (key, value) values ('schema_version', $1::jsonb)
           on conflict (key) do update set value = excluded.value, updated_at = now()`,
          [JSON.stringify(migration.version)],
        );
        await client.exec("commit");
      } catch (error) {
        await client.exec("rollback").catch(() => {});
        throw new Error(`Migration ${label} failed and was rolled back: ${(error as Error).message}`);
      }
      done.push(label);
      log(`applied ${label}`);
    }
    return { from, to: migrations.length ? migrations[migrations.length - 1].version : from, applied: done };
  } finally {
    await client.query("select pg_advisory_unlock($1::bigint)", [STORE_LOCK_KEY]).catch(() => {});
  }
}
