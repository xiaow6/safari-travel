/**
 * Postgres backend: each DBState collection is a table of rows (see
 * db/migrations/0001_init.sql). A commit compares the state after a
 * transaction with what this backend last persisted and writes only the
 * rows that were added, changed or removed, plus the ID counter when it
 * moved, in one database transaction.
 *
 * Generic over DBState: the collection → table mapping (and each table's key
 * field) is read from `safiri_collections`, which migrations fill. A new
 * collection needs a migration, not a code change here.
 */

import { resumeNextId, type CommitStats, type PersistedSnapshot, type PersistenceBackend } from "../backend";
import type { DBState } from "../store";
import { connectPg, StoreStartupError, type SqlClient } from "./client";
import { EXPECTED_SCHEMA_VERSION, STORE_LOCK_KEY } from "./constants";

interface Collection {
  key: keyof DBState;
  table: string;
  keyField: string;
}

interface PersistedRow {
  text: string;
  pos: number;
}

export interface PostgresBackendOptions {
  /** Defaults to EXPECTED_SCHEMA_VERSION; tests override it. */
  expectedSchemaVersion?: number;
  /** End the session on close (default). Import and tests share one session. */
  ownsClient?: boolean;
}

const TABLE_NAME = /^[a-z_][a-z0-9_]{0,50}$/;

export class PostgresBackend implements PersistenceBackend {
  readonly kind = "postgres" as const;
  readonly survivesRestart = true;
  private collections: Collection[] = [];
  /** Per collection: key → serialized row and position, as last committed. */
  private persisted = new Map<keyof DBState, Map<string, PersistedRow>>();
  private persistedNextId = 1;
  private locked = false;
  private opened = false;

  constructor(
    private readonly client: SqlClient,
    private readonly emptyState: () => DBState,
    private readonly options: PostgresBackendOptions = {},
  ) {}

  async load(): Promise<PersistedSnapshot> {
    await this.acquireLock();
    try {
      await this.checkSchema();
      const state = this.emptyState();
      for (const collection of this.collections) {
        const rows = (await this.client.query<{ id: string; pos: number; doc: string }>(
          `select id, pos, doc::text as doc from ${quote(collection.table)} order by pos, id`,
        )).rows;
        const persisted = new Map<string, PersistedRow>();
        const items: unknown[] = [];
        for (const row of rows) {
          items.push(JSON.parse(row.doc));
          persisted.set(row.id, { text: row.doc, pos: Number(row.pos) });
        }
        (state[collection.key] as unknown[]) = items;
        this.persisted.set(collection.key, persisted);
      }
      const meta = (await this.client.query<{ value: string }>(
        "select value::text as value from safiri_meta where key = 'next_id'",
      )).rows[0];
      const savedNextId = meta ? JSON.parse(meta.value) : undefined;
      const nextId = resumeNextId(state, savedNextId);
      this.persistedNextId = typeof savedNextId === "number" ? savedNextId : 0;
      this.opened = true;
      return { state, nextId };
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private async acquireLock() {
    if (this.locked) return;
    const [{ ok }] = (await this.client.query<{ ok: boolean }>(
      "select pg_try_advisory_lock($1::bigint) as ok", [STORE_LOCK_KEY],
    )).rows;
    if (!ok) {
      throw new StoreStartupError(
        "Another Safiri process already holds this database (advisory lock taken). Only one application instance may write a database; stop the other instance, import or migration first.",
      );
    }
    this.locked = true;
  }

  private async checkSchema() {
    const expected = this.options.expectedSchemaVersion ?? EXPECTED_SCHEMA_VERSION;
    const [{ present }] = (await this.client.query<{ present: boolean }>(
      "select to_regclass('safiri_meta') is not null and to_regclass('safiri_collections') is not null as present",
    )).rows;
    if (!present) {
      throw new StoreStartupError(
        `The database has no Safiri schema. Run "npm run db:migrate" with the same DATABASE_URL first (expected schema version ${expected}).`,
      );
    }
    const row = (await this.client.query<{ value: string }>(
      "select value::text as value from safiri_meta where key = 'schema_version'",
    )).rows[0];
    const actual = row ? Number(JSON.parse(row.value)) : 0;
    if (actual !== expected) {
      throw new StoreStartupError(actual < expected
        ? `Database schema version is ${actual}, this code needs ${expected}. Back up the database, then run "npm run db:migrate". The application does not migrate by itself.`
        : `Database schema version is ${actual}, newer than this code (${expected}). Deploy the matching code version; do not run older code against a newer schema.`);
    }
    const registered = (await this.client.query<{ collection: string; table_name: string; key_field: string }>(
      "select collection, table_name, key_field from safiri_collections order by collection",
    )).rows;
    const wanted = Object.keys(this.emptyState()) as Array<keyof DBState>;
    const missing = wanted.filter((key) => !registered.some((row) => row.collection === key));
    if (missing.length) {
      throw new StoreStartupError(
        `DBState collections without a table: ${missing.join(", ")}. Add a migration calling safiri_create_collection(...) for each, bump EXPECTED_SCHEMA_VERSION, then run "npm run db:migrate".`,
      );
    }
    const unknown = registered.filter((row) => !wanted.includes(row.collection as keyof DBState));
    if (unknown.length) {
      throw new StoreStartupError(
        `The database has collections this code does not know: ${unknown.map((row) => row.collection).join(", ")}. Their data would be ignored; deploy the matching code version.`,
      );
    }
    for (const row of registered) {
      if (!TABLE_NAME.test(row.table_name)) throw new StoreStartupError(`Invalid table name registered for ${row.collection}.`);
    }
    this.collections = registered.map((row) => ({
      key: row.collection as keyof DBState,
      table: row.table_name,
      keyField: row.key_field,
    }));
  }

  async commit(snapshot: PersistedSnapshot): Promise<CommitStats> {
    if (!this.opened) throw new Error("The Postgres store is not open.");
    if (this.client.broken) throw this.client.broken;
    const stats: CommitStats = { upserted: 0, deleted: 0, repositioned: 0, metaWritten: false, tables: {} };
    const plans = this.collections.map((collection) => planCollection(
      collection,
      (snapshot.state[collection.key] ?? []) as unknown[],
      this.persisted.get(collection.key) ?? new Map(),
    ));
    const changed = plans.filter((plan) => plan.upserts.length || plan.deletes.length);
    const nextIdChanged = snapshot.nextId !== this.persistedNextId;
    if (!changed.length && !nextIdChanged) return stats;

    await this.client.exec("begin");
    try {
      for (const plan of changed) {
        const table = quote(plan.collection.table);
        if (plan.deletes.length) {
          await this.client.query(
            `delete from ${table} where id in (select json_array_elements_text($1::json))`,
            [JSON.stringify(plan.deletes)],
          );
        }
        if (plan.upserts.length) {
          await this.client.query(
            `insert into ${table} (id, pos, doc)
             select r->>0, (r->>1)::double precision, (r->>2)::json from json_array_elements($1::json) as r
             on conflict (id) do update set pos = excluded.pos, doc = excluded.doc, updated_at = now()`,
            [JSON.stringify(plan.upserts.map((row) => [row.key, row.pos, row.text]))],
          );
        }
        stats.upserted += plan.upserts.length;
        stats.deleted += plan.deletes.length;
        stats.repositioned += plan.repositioned;
        stats.tables[plan.collection.table] = { upserted: plan.upserts.length, deleted: plan.deletes.length };
      }
      if (nextIdChanged) {
        await this.client.query(
          `insert into safiri_meta (key, value) values ('next_id', $1::jsonb)
           on conflict (key) do update set value = excluded.value, updated_at = now()`,
          [JSON.stringify(snapshot.nextId)],
        );
        stats.metaWritten = true;
      }
      await this.client.exec("commit");
    } catch (error) {
      await this.client.exec("rollback").catch(() => {});
      throw error;
    }
    // Only now does the database hold these rows; a failed commit leaves the
    // record of what is persisted untouched, matching the rolled-back memory.
    for (const plan of plans) this.persisted.set(plan.collection.key, plan.next);
    this.persistedNextId = snapshot.nextId;
    return stats;
  }

  async close() {
    this.opened = false;
    if (this.locked) {
      this.locked = false;
      await this.client.query("select pg_advisory_unlock($1::bigint)", [STORE_LOCK_KEY]).catch(() => {});
    }
    if (this.options.ownsClient !== false) await this.client.end();
  }

  /** Whether every collection table is empty (import and seeding use this). */
  isEmpty() {
    return [...this.persisted.values()].every((rows) => rows.size === 0);
  }
}

interface Plan {
  collection: Collection;
  upserts: Array<{ key: string; pos: number; text: string }>;
  deletes: string[];
  repositioned: number;
  next: Map<string, PersistedRow>;
}

/**
 * Decide what to write for one collection. Array order is kept with a
 * `pos` per row: rows that stay in order keep their position, new rows get
 * one between their neighbours, and only a re-ordering (or running out of
 * room between two positions) renumbers the whole collection.
 */
function planCollection(collection: Collection, rows: unknown[], persisted: Map<string, PersistedRow>): Plan {
  const keys: string[] = [];
  const texts: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const value = row && typeof row === "object" ? (row as Record<string, unknown>)[collection.keyField] : undefined;
    if (typeof value !== "string" || value === "") {
      throw new Error(`A row in ${collection.key} has no string "${collection.keyField}"; it cannot be stored.`);
    }
    if (seen.has(value)) throw new Error(`Duplicate ${collection.keyField} "${value}" in ${collection.key}; it cannot be stored.`);
    seen.add(value);
    keys.push(value);
    texts.push(JSON.stringify(row));
  }

  let positions = assignPositions(keys, persisted);
  if (!positions) positions = keys.map((_, index) => index + 1);

  const upserts: Plan["upserts"] = [];
  const next = new Map<string, PersistedRow>();
  let repositioned = 0;
  keys.forEach((key, index) => {
    const pos = positions[index];
    const text = texts[index];
    const before = persisted.get(key);
    if (!before || before.text !== text || before.pos !== pos) {
      upserts.push({ key, pos, text });
      if (before && before.text === text) repositioned++;
    }
    next.set(key, { text, pos });
  });
  const deletes = [...persisted.keys()].filter((key) => !seen.has(key));
  return { collection, upserts, deletes, repositioned, next };
}

/** Positions keeping every existing row where it is, or null when a renumber is needed. */
function assignPositions(keys: string[], persisted: Map<string, PersistedRow>): number[] | null {
  const positions: Array<number | undefined> = keys.map((key) => persisted.get(key)?.pos);
  let last = -Infinity;
  for (const pos of positions) {
    if (pos === undefined) continue;
    if (!(pos > last)) return null;
    last = pos;
  }
  let index = 0;
  while (index < keys.length) {
    if (positions[index] !== undefined) { index++; continue; }
    const start = index;
    while (index < keys.length && positions[index] === undefined) index++;
    const count = index - start;
    const low = start > 0 ? positions[start - 1]! : undefined;
    const high = index < keys.length ? positions[index]! : undefined;
    for (let offset = 1; offset <= count; offset++) {
      let pos: number;
      if (low === undefined && high === undefined) pos = offset;
      else if (high === undefined) pos = Math.floor(low!) + offset;
      else if (low === undefined) pos = Math.ceil(high) - (count + 1 - offset);
      else pos = low + ((high - low) * offset) / (count + 1);
      const previous = start + offset - 2 >= 0 ? positions[start + offset - 2] : undefined;
      if (!Number.isFinite(pos) || (previous !== undefined && !(pos > previous)) || (high !== undefined && !(pos < high))) {
        return null;
      }
      positions[start + offset - 1] = pos;
    }
  }
  return positions as number[];
}

function quote(table: string) {
  if (!TABLE_NAME.test(table)) throw new Error(`Invalid table name: ${table}`);
  return `"${table}"`;
}

/** Connect with DATABASE_URL, take the lock, check the schema and load. */
export async function openPostgresBackend(url: string, emptyState: () => DBState, options?: PostgresBackendOptions) {
  const client = await connectPg(url);
  return new PostgresBackend(client, emptyState, options);
}
