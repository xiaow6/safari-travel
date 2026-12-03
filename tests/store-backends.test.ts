/**
 * Persistence backend contract tests.
 *
 * One suite runs against every backend that survives a restart:
 *   - json        JSON file in a temporary directory
 *   - pglite      embedded Postgres (PGlite) through the SqlClient interface
 *   - pg-driver   the real `pg` driver, over PGlite's wire-protocol socket
 *   - postgres    a real server, only when SAFIRI_TEST_DATABASE_URL is set
 *                 (runs in a throwaway schema, which is dropped afterwards)
 * Postgres-only properties (changed rows only, append-only audit table,
 * schema version, advisory lock, import) follow the contract suite.
 *
 * No developer needs a local Postgres: PGlite is a dev dependency.
 */

process.env.SAFIRI_DATA_FILE = ":memory:";

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { appendAudit, db, emptyState, newId, verifyAuditChain, type DBState } from "../lib/db/store";
import { JsonFileBackend } from "../lib/db/json-backend";
import { PostgresBackend } from "../lib/db/postgres/backend";
import { connectPg, redact, StoreStartupError, type SqlClient } from "../lib/db/postgres/client";
import { migrate, readMigrations, type Migration } from "../lib/db/postgres/migrate";
import { EXPECTED_SCHEMA_VERSION, STORE_LOCK_KEY } from "../lib/db/postgres/constants";
import { importSnapshot } from "../lib/db/postgres/import";
import { getPersistenceConfig } from "../lib/server/config";
import { seed } from "../lib/seed/seed";
import type { Trip } from "../lib/db/schema";

const migrations = readMigrations();
const temporaryRoot = mkdtempSync(join(tmpdir(), "safiri-store-test-"));
after(() => rmSync(temporaryRoot, { recursive: true, force: true }));

/** PGlite through the SqlClient interface, with an optional injected failure. */
function pgliteClient(pg: PGlite, control: { failOn?: RegExp } = {}): SqlClient {
  return {
    async query(text, params) {
      if (control.failOn?.test(text)) {
        control.failOn = undefined;
        throw new Error("injected storage failure");
      }
      const result = await pg.query(text, params as unknown[] | undefined);
      return { rows: result.rows as never[] };
    },
    async exec(text) {
      await pg.exec(text);
    },
    async end() {},
  };
}

/** Wrap a client so the next statement matching `failOn` throws (a lost write). */
function failing(client: SqlClient, control: { failOn?: RegExp }): SqlClient {
  return {
    get broken() { return client.broken; },
    async query(text, params) {
      if (control.failOn?.test(text)) {
        control.failOn = undefined;
        throw new Error("injected storage failure");
      }
      return client.query(text, params);
    },
    exec: (text) => client.exec(text),
    end: () => client.end(),
  };
}

interface Harness {
  name: string;
  /** Open (or re-open, as after a process restart) the store on this backend. */
  open(): Promise<void>;
  /** Close the store and drop the in-memory state, as a process exit would. */
  restart(): Promise<void>;
  /** Make the next durable write fail. */
  breakNextWrite(): void;
  dispose(): Promise<void>;
  /** Present on Postgres harnesses: run SQL on the same database. */
  sql?: (text: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;
  backend?: () => PostgresBackend;
}

function jsonHarness(): Harness {
  const dir = mkdtempSync(join(temporaryRoot, "json-"));
  const file = join(dir, "store.json");
  let broken = false;
  return {
    name: "json",
    async open() {
      db.reset();
      db.loadSync(file);
      db.bootstrapped = true;
    },
    async restart() {
      if (broken) { chmodSync(dir, 0o700); broken = false; }
      await db.close();
      db.reset();
      await this.open();
    },
    breakNextWrite() {
      chmodSync(dir, 0o500);
      broken = true;
      // Restored by the test through restart(); see the rollback test.
    },
    async dispose() {
      if (broken) chmodSync(dir, 0o700);
      await db.close();
    },
  };
}

async function freshPglite(dataDir?: string) {
  const pg = await PGlite.create(dataDir);
  await migrate(pgliteClient(pg), migrations);
  return pg;
}

function pgliteHarness(): Harness {
  const dataDir = mkdtempSync(join(temporaryRoot, "pglite-"));
  let pg: PGlite;
  const control: { failOn?: RegExp } = {};
  let backend: PostgresBackend;
  return {
    name: "pglite",
    async open() {
      pg ??= await freshPglite(dataDir);
      db.reset();
      backend = new PostgresBackend(pgliteClient(pg, control), emptyState);
      await db.open(backend);
      db.bootstrapped = true;
    },
    async restart() {
      await db.close();
      db.reset();
      // A real restart: close the embedded server and reopen its data directory.
      await pg.close();
      pg = await PGlite.create(dataDir);
      await this.open();
    },
    breakNextWrite() { control.failOn = /^\s*insert into "/; },
    async dispose() {
      await db.close();
      await pg?.close();
    },
    sql: async (text, params) => (await pg.query(text, params)).rows as Array<Record<string, unknown>>,
    backend: () => backend,
  };
}

function pgDriverHarness(): Harness {
  const dataDir = mkdtempSync(join(temporaryRoot, "pgsocket-"));
  let pg: PGlite;
  let server: PGLiteSocketServer;
  let url: string;
  const control: { failOn?: RegExp } = {};
  let backend: PostgresBackend;
  return {
    name: "pg-driver",
    async open() {
      if (!pg) {
        pg = await freshPglite(dataDir);
        server = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
        await server.start();
        url = `postgres://postgres:not-a-secret@${server.getServerConn()}/postgres?sslmode=disable`;
      }
      db.reset();
      backend = new PostgresBackend(failing(await connectPg(url), control), emptyState);
      await db.open(backend);
      db.bootstrapped = true;
    },
    async restart() {
      await db.close(); // ends the pg session
      db.reset();
      await this.open();
    },
    breakNextWrite() { control.failOn = /^\s*insert into "/; },
    async dispose() {
      await db.close();
      await server?.stop();
      await pg?.close();
    },
    sql: async (text, params) => (await pg.query(text, params)).rows as Array<Record<string, unknown>>,
    backend: () => backend,
  };
}

const realUrl = process.env.SAFIRI_TEST_DATABASE_URL;

/** A real Postgres server: everything happens in a throwaway schema. */
function realPostgresHarness(url: string): Harness {
  const schema = `safiri_test_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const options = { options: `-c search_path=${schema}` };
  let admin: SqlClient;
  const control: { failOn?: RegExp } = {};
  let backend: PostgresBackend;
  return {
    name: "postgres",
    async open() {
      if (!admin) {
        admin = await connectPg(url, options);
        await admin.exec(`create schema ${schema}`);
        await migrate(admin, migrations);
      }
      db.reset();
      backend = new PostgresBackend(failing(await connectPg(url, options), control), emptyState);
      await db.open(backend);
      db.bootstrapped = true;
    },
    async restart() {
      await db.close();
      db.reset();
      await this.open();
    },
    breakNextWrite() { control.failOn = /^\s*insert into "/; },
    async dispose() {
      await db.close();
      if (admin) {
        await admin.exec(`drop schema ${schema} cascade`);
        await admin.end();
      }
    },
    sql: async (text, params) => (await admin.query(text, params)).rows,
    backend: () => backend,
  };
}

const harnesses: Array<() => Harness> = [jsonHarness, pgliteHarness, pgDriverHarness];
if (realUrl) harnesses.push(() => realPostgresHarness(realUrl));

function trip(id: string, orgId = "ORG-test"): Trip {
  return { id, orgId, destination: `City ${id}`, stage: "draft" } as unknown as Trip;
}

const audit = (action: string) => appendAudit({
  orgId: "ORG-test",
  actorId: "SYSTEM",
  actorKind: "system",
  action,
  subjectKind: "trip",
  subjectId: "T",
  payload: { nested: { b: 2, a: 1 }, list: [3, 1, 2] },
} as Parameters<typeof appendAudit>[0]);

const plain = (state: DBState) => JSON.parse(JSON.stringify(state)) as DBState;

for (const make of harnesses) {
  describe(`store contract: ${make().name}`, () => {
    let h: Harness;
    before(async () => {
      h = make();
      await h.open();
    });
    after(async () => {
      await h.dispose();
    });

    test("stores and restores the full demo seed (first: seeding resets the store)", async () => {
      seed();
      await db.flush();
      const expected = JSON.stringify(db.state);
      const nextId = db.nextId;
      await h.restart();
      assert.equal(JSON.stringify(db.state), expected);
      assert.equal(db.nextId, nextId);
      assert.equal(verifyAuditChain(), -1);
      assert.ok(db.state.users.length > 1000, "seed has the large user directory");
    });

    test("commits a transaction and restores it after a restart", async () => {
      await db.tx(() => {
        db.state.organizations.push({ id: "ORG-test", name: "Test Org", country: "ZA", bbeeRating: 1 } as never);
        db.state.trips.push(trip(newId("TRIP")), trip(newId("TRIP")));
        db.state.collectionSessions.push({ token: "tok-1", tripId: "TRIP-000001", travellerId: "U1", status: "pending", createdAt: "x", updatedAt: "x" });
        db.state.credentials.push({ userId: "U1", passwordHash: "scrypt$x", updatedAt: "x" });
        audit("test:first");
      });
      const expected = plain(db.state);
      const expectedNextId = db.nextId;
      await h.restart();
      assert.deepEqual(plain(db.state), expected);
      assert.equal(JSON.stringify(db.state), JSON.stringify(expected), "rows keep their exact serialization and key order");
      assert.equal(db.nextId, expectedNextId);
    });

    test("rolls memory back when the transaction function throws", async () => {
      const before = JSON.stringify(db.state);
      const nextId = db.nextId;
      await assert.rejects(db.tx(() => {
        db.state.trips.push(trip(newId("TRIP")));
        audit("test:never");
        throw new Error("business rule failed");
      }), /business rule failed/);
      assert.equal(JSON.stringify(db.state), before);
      assert.equal(db.nextId, nextId, "a failed transaction does not consume IDs");
      await h.restart();
      assert.equal(JSON.stringify(db.state), before);
      assert.equal(db.nextId, nextId);
    });

    test("rolls memory back when the durable write fails, then recovers", async () => {
      const before = JSON.stringify(db.state);
      const nextId = db.nextId;
      h.breakNextWrite();
      await assert.rejects(db.tx(() => {
        db.state.trips.push(trip(newId("TRIP")));
        audit("test:lost");
      }));
      assert.equal(JSON.stringify(db.state), before, "memory rolled back after the storage failure");
      assert.equal(db.nextId, nextId);
      await h.restart();
      assert.equal(JSON.stringify(db.state), before, "nothing of the failed transaction was stored");
      await db.tx(() => {
        db.state.trips.push(trip(newId("TRIP")));
        audit("test:after-failure");
      });
      const expected = JSON.stringify(db.state);
      await h.restart();
      assert.equal(JSON.stringify(db.state), expected);
      assert.equal(verifyAuditChain(), -1);
    });

    test("resumes the ID sequence after a restart", async () => {
      let last = "";
      await db.tx(() => {
        for (let i = 0; i < 5; i++) last = newId("RCPT");
      });
      const after = db.nextId;
      await h.restart();
      assert.equal(db.nextId, after);
      const next = newId("X");
      assert.ok(Number(next.split("-")[1]) > Number(last.split("-")[1]), `${next} follows ${last}`);
      db.nextId--; // give the probe back
    });

    test("keeps order through unshift, filter and in-place re-sorting", async () => {
      await db.tx(() => {
        db.state.trips.unshift(trip("TRIP-first"));
        db.state.trips.splice(2, 0, trip("TRIP-middle-a"), trip("TRIP-middle-b"));
        db.state.trips.push(trip("TRIP-last"));
      });
      await db.tx(() => {
        db.state.trips = db.state.trips.filter((row) => row.id !== "TRIP-middle-a");
      });
      let expected = db.state.trips.map((row) => row.id);
      await h.restart();
      assert.deepEqual(db.state.trips.map((row) => row.id), expected);
      await db.tx(() => {
        db.state.trips.sort((a, b) => b.id.localeCompare(a.id));
      });
      expected = db.state.trips.map((row) => row.id);
      await h.restart();
      assert.deepEqual(db.state.trips.map((row) => row.id), expected);
    });

    test("serializes concurrent transactions", async () => {
      await db.tx(() => {
        db.state.organizations.push({ id: "ORG-counter", name: "0", country: "ZA", bbeeRating: 1 } as never);
      });
      const counter = () => db.state.organizations.find((row) => row.id === "ORG-counter")!;
      const order: number[] = [];
      await Promise.all(Array.from({ length: 20 }, (_, i) => db.tx(async () => {
        const seen = Number(counter().name);
        order.push(i);
        await new Promise((resolve) => setTimeout(resolve, (i * 7) % 5));
        counter().name = String(seen + 1); // lost update if two bodies overlapped
        audit(`test:concurrent-${i}`);
      })));
      assert.equal(counter().name, "20");
      assert.deepEqual(order, Array.from({ length: 20 }, (_, i) => i), "bodies ran one at a time, in order");
      assert.equal(verifyAuditChain(), -1);
      const expected = JSON.stringify(db.state);
      await h.restart();
      assert.equal(JSON.stringify(db.state), expected);
    });

    test("verifies the audit hash chain after a restart", async () => {
      const count = db.state.auditLog.length;
      assert.ok(count > 20);
      await h.restart();
      assert.equal(db.state.auditLog.length, count);
      assert.equal(verifyAuditChain(), -1);
    });

    if (make().name !== "json") {
      test("writes only the rows a transaction changed", async () => {
        const sql = h.sql!;
        const xmins = async (table: string) => new Map(
          (await sql(`select id, xmin::text as x from ${table}`)).map((row) => [row.id as string, row.x as string]),
        );
        const usersBefore = await xmins("users");
        const tripsBefore = await xmins("trips");
        const auditBefore = await xmins("audit_log");
        const target = db.state.trips[0];
        const goner = db.state.trips[db.state.trips.length - 1];
        await db.tx(() => {
          target.destination = `${target.destination} (edited)`;
          db.state.trips = db.state.trips.filter((row) => row !== goner);
          db.state.receipts.push({ id: newId("RCPT"), tripId: target.id, vendor: "V", amountZar: 1, vatZar: 0, date: "2026-09-15", category: "meals", status: "matched" });
          audit("test:one-change");
        });
        const stats = db.lastCommit!;
        assert.deepEqual(
          { upserted: stats.upserted, deleted: stats.deleted, meta: stats.metaWritten },
          { upserted: 3, deleted: 1, meta: true },
          "one trip updated, one receipt and one audit entry inserted, one trip deleted",
        );
        const usersAfter = await xmins("users");
        assert.equal(usersAfter.size, usersBefore.size);
        assert.ok([...usersAfter].every(([id, x]) => usersBefore.get(id) === x), "no user row was rewritten");
        const tripsAfter = await xmins("trips");
        const rewritten = [...tripsAfter].filter(([id, x]) => tripsBefore.get(id) !== x).map(([id]) => id);
        assert.deepEqual(rewritten, [target.id]);
        assert.ok(!tripsAfter.has(goner.id));
        const auditAfter = await xmins("audit_log");
        assert.equal(auditAfter.size, auditBefore.size + 1);
        assert.ok([...auditBefore].every(([id, x]) => auditAfter.get(id) === x), "no audit row was rewritten");

        await db.tx(() => undefined);
        assert.deepEqual(db.lastCommit, { upserted: 0, deleted: 0, repositioned: 0, metaWritten: false, tables: {} }, "an empty transaction writes nothing");
      });

      test("the audit table rejects UPDATE, DELETE and TRUNCATE", async () => {
        const sql = h.sql!;
        await assert.rejects(sql("update audit_log set doc = '{}'::json"), /append-only: UPDATE/);
        await assert.rejects(sql("delete from audit_log"), /append-only: DELETE/);
        await assert.rejects(sql("truncate audit_log"), /append-only: TRUNCATE/);
        const before = JSON.stringify(db.state);
        await assert.rejects(db.tx(() => {
          db.state.auditLog[0].action = "rewritten history";
        }), /append-only/);
        assert.equal(JSON.stringify(db.state), before, "the application cannot rewrite audit history either");
        await h.restart();
        assert.equal(verifyAuditChain(), -1);
      });
    }
  });
}

describe("postgres schema, lock and import (PGlite)", () => {
  test("EXPECTED_SCHEMA_VERSION matches the newest migration file", () => {
    assert.equal(migrations.length, EXPECTED_SCHEMA_VERSION);
    assert.equal(migrations[migrations.length - 1].version, EXPECTED_SCHEMA_VERSION);
  });

  test("every DBState collection has a table in the migrations", async () => {
    const pg = await freshPglite();
    try {
      const rows = (await pg.query<{ collection: string }>("select collection from safiri_collections")).rows.map((row) => row.collection).sort();
      assert.deepEqual(rows, Object.keys(emptyState()).sort());
    } finally { await pg.close(); }
  });

  test("refuses to start on an unmigrated database or a different schema version", async () => {
    const pg = await PGlite.create();
    try {
      await assert.rejects(new PostgresBackend(pgliteClient(pg), emptyState).load(), (error: Error) =>
        error instanceof StoreStartupError && /npm run db:migrate/.test(error.message));
      await migrate(pgliteClient(pg), migrations);
      await assert.rejects(new PostgresBackend(pgliteClient(pg), emptyState, { expectedSchemaVersion: EXPECTED_SCHEMA_VERSION + 1 }).load(),
        new RegExp(`schema version is ${EXPECTED_SCHEMA_VERSION}, this code needs ${EXPECTED_SCHEMA_VERSION + 1}.*db:migrate.*does not migrate by itself`));
      await pg.query("update safiri_meta set value = '99' where key = 'schema_version'");
      await assert.rejects(new PostgresBackend(pgliteClient(pg), emptyState).load(), /schema version is 99, newer than this code/);
      await pg.query("update safiri_meta set value = $1 where key = 'schema_version'", [JSON.stringify(EXPECTED_SCHEMA_VERSION)]);
      await pg.query("delete from safiri_collections where collection = 'authSessions'");
      await assert.rejects(new PostgresBackend(pgliteClient(pg), emptyState).load(), /without a table: authSessions.*safiri_create_collection/);
    } finally { await pg.close(); }
  });

  test("migrations are idempotent and refuse an edited migration", async () => {
    const pg = await freshPglite();
    try {
      const again = await migrate(pgliteClient(pg), migrations);
      assert.deepEqual(again.applied, []);
      const edited: Migration[] = migrations.map((migration) => ({ ...migration, checksum: "0".repeat(64) }));
      await assert.rejects(migrate(pgliteClient(pg), edited), /changed after it was applied/);
      await assert.rejects(migrate(pgliteClient(pg), []), /which this code does not have/);
    } finally { await pg.close(); }
  });

  test("seeds once into an empty database and does not reseed after a restart", async () => {
    const pg = await freshPglite();
    try {
      const backend = new PostgresBackend(pgliteClient(pg), emptyState, { ownsClient: false });
      await db.open(backend);
      assert.ok(backend.isEmpty());
      seed();
      await db.flush();
      const firstWrite = db.lastCommit!;
      assert.equal(firstWrite.upserted, Object.values(db.state).reduce((sum, rows) => sum + rows.length, 0));
      await db.tx(() => { audit("test:after-seed"); });
      const expected = JSON.stringify(db.state);
      await db.close();
      db.reset();
      const reopened = new PostgresBackend(pgliteClient(pg), emptyState, { ownsClient: false });
      await db.open(reopened);
      assert.ok(!reopened.isEmpty());
      assert.equal(JSON.stringify(db.state), expected);
      await db.close();
    } finally { await pg.close(); }
  });

  test("imports a JSON data file into an empty database and verifies it", async () => {
    db.reset();
    seed();
    await db.tx(() => {
      db.state.trips.push(trip(newId("TRIP")));
      audit("test:before-export");
    });
    const file = join(temporaryRoot, "export.json");
    const exporter = new JsonFileBackend(file, emptyState);
    await exporter.flush({ state: db.state, nextId: db.nextId });
    const snapshot = exporter.loadSync()!;
    assert.equal(snapshot.nextId, db.nextId);

    const pg = await freshPglite();
    try {
      const report = await importSnapshot(pgliteClient(pg), snapshot);
      assert.equal(report.nextId, snapshot.nextId);
      assert.equal(report.auditEntries, snapshot.state.auditLog.length);
      assert.equal(report.rows.users, snapshot.state.users.length);
      await assert.rejects(importSnapshot(pgliteClient(pg), snapshot), /already holds Safiri data/);

      const backend = new PostgresBackend(pgliteClient(pg), emptyState, { ownsClient: false });
      await db.open(backend);
      assert.equal(JSON.stringify(db.state), JSON.stringify(snapshot.state));
      assert.equal(verifyAuditChain(), -1);
      assert.equal(db.nextId, snapshot.nextId);
      await db.close();
    } finally { await pg.close(); }

    const tampered = JSON.parse(readFileSync(file, "utf8"));
    tampered.auditLog[1].action = "edited";
    writeFileSync(file, JSON.stringify(tampered));
    const broken = new JsonFileBackend(file, emptyState).loadSync()!;
    const empty = await freshPglite();
    try {
      await assert.rejects(importSnapshot(pgliteClient(empty), broken), /audit chain is broken at entry 1; nothing was imported/);
      const rows = (await empty.query<{ n: number }>("select count(*)::int as n from trips")).rows[0];
      assert.equal(rows.n, 0);
    } finally { await empty.close(); }
  });
});

describe("postgres configuration", () => {
  const saved = { url: process.env.DATABASE_URL, file: process.env.SAFIRI_DATA_FILE };
  after(() => {
    if (saved.url === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved.url;
    if (saved.file === undefined) delete process.env.SAFIRI_DATA_FILE; else process.env.SAFIRI_DATA_FILE = saved.file;
  });
  const secret = "s3cr3t-Pa55word";

  test("selects the store strictly and never echoes the connection string", () => {
    const set = (url?: string, file?: string) => {
      if (url === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = url;
      if (file === undefined) delete process.env.SAFIRI_DATA_FILE; else process.env.SAFIRI_DATA_FILE = file;
      return getPersistenceConfig;
    };
    assert.deepEqual(set(`postgres://app:${secret}@db.internal:5432/safiri`)(), { kind: "postgres", url: `postgres://app:${secret}@db.internal:5432/safiri` });
    assert.deepEqual(set(undefined, ":memory:")(), { kind: "memory" });
    assert.deepEqual(set(undefined, "data/x.json")(), { kind: "file", path: "data/x.json" });
    assert.deepEqual(set("", "  ")(), { kind: "default" });
    for (const [url, file, pattern] of [
      [`postgres://app:${secret}@db:5432/safiri`, "x.json", /Both DATABASE_URL and SAFIRI_DATA_FILE/],
      [`mysql://app:${secret}@db/safiri`, undefined, /not a valid postgres/],
      [`postgres://app:${secret}@db:5432`, undefined, /must name a database/],
      [` postgres://app:${secret}@db/safiri`, undefined, /not a valid postgres/],
      ["not a url", undefined, /not a valid postgres/],
    ] as const) {
      assert.throws(set(url, file), (error: Error) => pattern.test(error.message) && !error.message.includes(secret) && !error.message.includes("app:"));
    }
  });

  test("redacts URLs and passwords from driver messages", () => {
    const url = `postgresql://app:${encodeURIComponent("p@ss/word!")}@db:5432/safiri`;
    const message = redact(`failed for ${url} with p@ss/word! and postgres://x:y@h/d`, url);
    assert.ok(!message.includes("p@ss"));
    assert.ok(!message.includes("x:y"));
    assert.match(message, /\[DATABASE_URL\]/);
  });

  test("connection failures do not reveal the password", async () => {
    const url = `postgres://app:${secret}@127.0.0.1:1/safiri?connect_timeout=2`;
    await assert.rejects(connectPg(url), (error: Error) =>
      error instanceof StoreStartupError && !error.message.includes(secret) && /Cannot connect to Postgres/.test(error.message));
  });
});

if (realUrl) {
  describe("real postgres: single-instance lock", () => {
    test("a second process cannot open the same database", async () => {
      const first = await connectPg(realUrl);
      const second = await connectPg(realUrl);
      try {
        const take = async (client: SqlClient) => (await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1::bigint) as ok", [STORE_LOCK_KEY])).rows[0].ok;
        assert.equal(await take(first), true);
        await assert.rejects(new PostgresBackend(second, emptyState, { ownsClient: false }).load(), /already holds this database/);
        await assert.rejects(migrate(second, migrations), /holds the Safiri store lock/);
        await first.query("select pg_advisory_unlock($1::bigint)", [STORE_LOCK_KEY]);
        assert.equal(await take(second), true, "free again once the first session lets go");
        await second.query("select pg_advisory_unlock($1::bigint)", [STORE_LOCK_KEY]);
      } finally {
        await first.end();
        await second.end();
      }
    });
  });
}
