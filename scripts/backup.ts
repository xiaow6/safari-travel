/**
 * Back up and restore a Safiri store together with its receipt documents.
 *
 *   npm run backup  -- [--out <dir>] [--online]
 *   npm run restore -- <backup dir> [--force]
 *
 * The store is whatever the application is configured with: Postgres
 * (DATABASE_URL) or the JSON file (SAFIRI_DATA_FILE, default
 * .local/safiri-demo.json). Receipt documents are files outside the store
 * (SAFIRI_RECEIPT_FILE_DIR, default .local/receipt-files); both are saved
 * and restored together.
 *
 * A backup is a directory `safiri-backup-<UTC time>` (mode 0700) holding
 *   manifest.json   what was saved: store kind, schema version, row counts,
 *                   the last audit hash, every receipt file with its sha256;
 *   database.dump   Postgres: pg_dump --format=custom (pg_dump 17 or newer);
 *   data.json       JSON file mode: the data file;
 *   receipts/       the receipt documents, same layout as the directory.
 * It contains personal data and password hashes: keep it like the database.
 *
 * Postgres and the advisory lock. The application holds the store lock
 * (lib/db/postgres/constants.ts) while it runs. Backup takes the same lock,
 * so the database and the receipt files are saved at one consistent point
 * with nothing writing; it refuses while the application runs. `--online`
 * skips the lock: pg_dump still saves a consistent snapshot of the
 * database, but receipt files are copied afterwards, so a document added or
 * removed in between may differ (the manifest lists what was referenced).
 * Restore always takes the lock (stop the application first), refuses a
 * database that already holds rows unless --force, and replaces the schema
 * with the dump's (pg_restore --clean --if-exists).
 *
 * After a restore the store is opened as the application would open it and
 * checked: audit hash chain intact, row counts and last audit hash as in the
 * manifest, every referenced receipt document present with its sha256.
 *
 * The data key. Protected profile fields (document number, date of birth,
 * emergency contact) are stored encrypted under SAFIRI_DATA_KEY
 * (lib/profile/crypto.ts). A backup holds only the ciphertext: it neither
 * needs nor contains the key, and is unreadable in those fields without it.
 * Keep the key separately (a password manager or secret store, not next to
 * the backups). The manifest lists the key ids (a hash prefix that names a
 * key without revealing it) the stored values were encrypted under; after a
 * restore one value per key id is read with the configured keys
 * (SAFIRI_DATA_KEY, SAFIRI_DATA_KEYS_PREVIOUS) and a warning names any key
 * id that cannot be read. No value is printed.
 *
 * pg_dump / pg_restore: from PATH, or the commands in SAFIRI_PG_DUMP /
 * SAFIRI_PG_RESTORE (split on spaces, e.g. "docker exec -i -e PGPASSWORD
 * db pg_dump"). The connection is passed as PG* environment variables,
 * never on the command line; the URL and password are never printed.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

export class UsageError extends Error {}

const FORMAT = "safiri-backup";
const FORMAT_VERSION = 1;
const RECEIPT_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Manifest {
  format: typeof FORMAT;
  version: number;
  createdAt: string;
  store: "postgres" | "json";
  /** Postgres schema version (safiri_meta) at backup; null for the JSON file. */
  schemaVersion: number | null;
  online: boolean;
  counts: Record<string, number>;
  audit: { entries: number; lastHash: string | null };
  receiptFiles: Array<{ key: string; size: number; sha256: string }>;
  /** Referenced by a receipt but absent from the directory at backup time. */
  missingReceiptFiles: string[];
  /** In the directory but referenced by no receipt (saved anyway). */
  unreferencedReceiptFiles: number;
  /** Protected profile values by the id of the data key they are encrypted under (absent in older backups). */
  protectedValues?: { byKeyId: Record<string, number> };
}

type Log = (line: string) => void;

/* ------------------------------------------------------------------ */
/* Configuration                                                         */
/* ------------------------------------------------------------------ */

async function storeConfig() {
  const { getPersistenceConfig } = await import("../lib/server/config");
  const config = getPersistenceConfig();
  if (config.kind === "memory") throw new UsageError("SAFIRI_DATA_FILE is :memory:; there is nothing to back up or restore.");
  if (config.kind === "postgres") return { kind: "postgres" as const, url: config.url };
  const path = config.kind === "file" ? resolve(config.path) : resolve(process.cwd(), ".local", "safiri-demo.json");
  return { kind: "json" as const, path };
}

export function receiptDir(): string {
  const dir = process.env.SAFIRI_RECEIPT_FILE_DIR?.trim();
  return resolve(dir || join(process.cwd(), ".local", "receipt-files"));
}

/** libpq environment for a postgres:// URL, so no secret is on a command line. */
export function pgEnv(url: string): Record<string, string> {
  const u = new URL(url);
  const env: Record<string, string> = {
    PGHOST: decodeURIComponent(u.hostname.replace(/^\[|\]$/g, "")),
    PGPORT: u.port || "5432",
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
  };
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const sslmode = u.searchParams.get("sslmode");
  if (sslmode) env.PGSSLMODE = sslmode;
  return env;
}

function command(variable: string, fallback: string): [string, string[]] {
  const parts = (process.env[variable]?.trim() || fallback).split(/\s+/);
  return [parts[0], parts.slice(1)];
}

/** Run a pg tool with the connection in its environment; output goes to/from files. */
async function runPgTool(variable: string, fallback: string, args: string[], url: string, io: { stdoutFile?: string; stdinFile?: string } = {}) {
  const { redact } = await import("../lib/db/postgres/client");
  const [cmd, base] = command(variable, fallback);
  const child = spawn(cmd, [...base, ...args], {
    env: { ...process.env, ...pgEnv(url), DATABASE_URL: "" },
    stdio: [io.stdinFile ? "pipe" : "ignore", io.stdoutFile ? "pipe" : "inherit", "pipe"],
  });
  let stderr = "";
  child.stderr!.on("data", (chunk) => { stderr += chunk; });
  const done = new Promise<number>((resolvePromise, reject) => {
    child.once("error", (error) => reject(new Error(`${cmd} could not be started (${(error as NodeJS.ErrnoException).code ?? error.message}). Install the PostgreSQL 17 client tools or set ${variable}.`)));
    child.once("close", (code) => resolvePromise(code ?? 1));
  });
  const streams: Promise<unknown>[] = [];
  if (io.stdoutFile) streams.push(pipeline(child.stdout!, createWriteStream(io.stdoutFile, { mode: 0o600 })));
  if (io.stdinFile) streams.push(pipeline(createReadStream(io.stdinFile), child.stdin!));
  const [code] = await Promise.all([done, ...streams]);
  if (code !== 0) throw new Error(`${cmd} failed (exit ${code}): ${redact(stderr.trim().slice(-2000), url) || "no message"}`);
  return redact(stderr, url);
}

/* ------------------------------------------------------------------ */
/* Receipt files                                                         */
/* ------------------------------------------------------------------ */

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function listReceiptFiles(root: string): Promise<string[]> {
  if (!existsSync(root)) return [];
  const keys: string[] = [];
  for (const prefix of await readdir(root)) {
    if (!/^[0-9a-f]{2}$/.test(prefix)) continue;
    for (const name of await readdir(join(root, prefix))) if (RECEIPT_KEY.test(name) && name.startsWith(prefix)) keys.push(name);
  }
  return keys.sort();
}

const receiptPath = (root: string, key: string) => join(root, key.slice(0, 2), key);

async function copyReceipts(from: string, to: string, keys: readonly string[], log: Log) {
  await mkdir(to, { recursive: true, mode: 0o700 });
  await chmod(to, 0o700);
  for (const key of keys) {
    await mkdir(join(to, key.slice(0, 2)), { recursive: true, mode: 0o700 });
    const target = receiptPath(to, key);
    await copyFile(receiptPath(from, key), `${target}.partial`);
    await chmod(`${target}.partial`, 0o600);
    await rename(`${target}.partial`, target);
  }
  log(`${keys.length} receipt document(s) copied.`);
}

/* ------------------------------------------------------------------ */
/* Store facts                                                           */
/* ------------------------------------------------------------------ */

interface StoreFacts {
  counts: Record<string, number>;
  audit: { entries: number; lastHash: string | null };
  referenced: Map<string, string | null>; // key → sha256 in the receipt record
  /** One protected value per data key id (for the readability check) and how many there are. */
  protectedValues: Map<string, { count: number; sample: { userId: string; field: string; envelope: string } }>;
}

type ProfileDoc = { document?: { numberEnc?: string }; dateOfBirthEnc?: string; emergencyContactEnc?: string } | null | undefined;

function collectProtected(rows: Iterable<{ id: string; profile: ProfileDoc }>): StoreFacts["protectedValues"] {
  const out: StoreFacts["protectedValues"] = new Map();
  for (const { id, profile } of rows) {
    if (!profile) continue;
    const slots: Array<[string, string | undefined]> = [["document.number", profile.document?.numberEnc], ["dateOfBirth", profile.dateOfBirthEnc], ["emergencyContact", profile.emergencyContactEnc]];
    for (const [field, envelope] of slots) {
      if (typeof envelope !== "string") continue;
      const parts = envelope.split(".");
      const keyId = parts.length === 5 && parts[0] === "sfe1" ? parts[1] : "(not an encrypted value)";
      const entry = out.get(keyId);
      if (entry) entry.count += 1;
      else out.set(keyId, { count: 1, sample: { userId: id, field, envelope } });
    }
  }
  return out;
}

function factsFromState(state: Record<string, unknown[]>): StoreFacts {
  const counts: Record<string, number> = {};
  for (const [name, rows] of Object.entries(state)) if (Array.isArray(rows)) counts[name] = rows.length;
  const audit = (state.auditLog ?? []) as Array<{ hash?: string }>;
  const referenced = new Map<string, string | null>();
  for (const receipt of (state.receipts ?? []) as Array<{ file?: { key?: string; sha256?: string } }>) {
    if (receipt.file?.key) referenced.set(receipt.file.key, receipt.file.sha256 ?? null);
  }
  const users = (state.users ?? []) as Array<{ id: string; profile?: ProfileDoc }>;
  return { counts, audit: { entries: audit.length, lastHash: audit.at(-1)?.hash ?? null }, referenced, protectedValues: collectProtected(users.map((u) => ({ id: u.id, profile: u.profile }))) };
}

type Sql = Awaited<ReturnType<typeof import("../lib/db/postgres/client").connectPg>>;

async function factsFromDatabase(client: Sql): Promise<StoreFacts & { schemaVersion: number | null }> {
  const tables = (await client.query<{ collection: string; table_name: string }>("select collection, table_name from safiri_collections order by collection")).rows;
  const counts: Record<string, number> = {};
  for (const t of tables) {
    // Table names come from safiri_collections, which only accepts [a-z_][a-z0-9_]*.
    counts[t.collection] = Number((await client.query<{ n: string }>(`select count(*)::text as n from "${t.table_name}"`)).rows[0].n);
  }
  const last = (await client.query<{ hash: string | null }>("select doc->>'hash' as hash from audit_log order by pos desc limit 1")).rows[0];
  const referenced = new Map<string, string | null>();
  for (const row of (await client.query<{ key: string; sha256: string | null }>("select doc->'file'->>'key' as key, doc->'file'->>'sha256' as sha256 from receipts where doc->'file' is not null")).rows) {
    if (row.key) referenced.set(row.key, row.sha256);
  }
  const version = (await client.query<{ value: unknown }>("select value from safiri_meta where key = 'schema_version'")).rows[0]?.value;
  const profiles = (await client.query<{ id: string; profile: ProfileDoc }>("select doc->>'id' as id, doc->'profile' as profile from users where doc->'profile' is not null")).rows;
  return { counts, audit: { entries: counts.auditLog ?? 0, lastHash: last?.hash ?? null }, referenced, protectedValues: collectProtected(profiles), schemaVersion: typeof version === "number" ? version : Number(version ?? NaN) || null };
}

async function tryLock(client: Sql): Promise<boolean> {
  const { STORE_LOCK_KEY } = await import("../lib/db/postgres/constants");
  return (await client.query<{ ok: boolean }>("select pg_try_advisory_lock($1::bigint) as ok", [STORE_LOCK_KEY])).rows[0].ok;
}

async function unlock(client: Sql) {
  const { STORE_LOCK_KEY } = await import("../lib/db/postgres/constants");
  await client.query("select pg_advisory_unlock($1::bigint)", [STORE_LOCK_KEY]).catch(() => {});
}

const LOCK_HELD = "The application (or an import, migration or another backup) holds this database's store lock. Stop it first";

/* ------------------------------------------------------------------ */
/* Backup                                                                */
/* ------------------------------------------------------------------ */

export interface BackupOptions { out: string; online?: boolean; log?: Log; now?: Date }

export async function backup(options: BackupOptions): Promise<{ dir: string; manifest: Manifest }> {
  const log = options.log ?? (() => {});
  const config = await storeConfig();
  const receipts = receiptDir();
  const stamp = (options.now ?? new Date()).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const dir = resolve(options.out, `safiri-backup-${stamp}`);
  if (existsSync(dir)) throw new UsageError(`${dir} already exists.`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);

  let facts: StoreFacts;
  let schemaVersion: number | null = null;
  let client: Sql | undefined;
  try {
    if (config.kind === "postgres") {
      const { connectPg } = await import("../lib/db/postgres/client");
      client = await connectPg(config.url);
      if (!options.online && !(await tryLock(client))) throw new UsageError(`${LOCK_HELD}, or pass --online (see the header of scripts/backup.ts).`);
      const dbFacts = await factsFromDatabase(client);
      facts = dbFacts;
      schemaVersion = dbFacts.schemaVersion;
      await runPgTool("SAFIRI_PG_DUMP", "pg_dump", ["--format=custom", "--no-owner", "--no-privileges"], config.url, { stdoutFile: join(dir, "database.dump") });
      log(`Database dumped (${Object.values(facts.counts).reduce((a, b) => a + b, 0)} rows).`);
    } else {
      if (!existsSync(config.path)) throw new UsageError(`${config.path} does not exist.`);
      // Written atomically (temporary file + rename), so one read is one consistent version.
      const text = await readFile(config.path, "utf8");
      const { parseDataFile } = await import("../lib/db/json-backend");
      const { emptyState } = await import("../lib/db/store");
      const snapshot = parseDataFile(text, emptyState);
      facts = factsFromState(snapshot.state as unknown as Record<string, unknown[]>);
      await writeFile(join(dir, "data.json"), text, { mode: 0o600 });
      log(`Data file saved (${facts.counts.trips ?? 0} trips, ${facts.audit.entries} audit entries).`);
    }

    const present = new Set(await listReceiptFiles(receipts));
    const missing = [...facts.referenced.keys()].filter((key) => !present.has(key)).sort();
    const keys = [...present];
    await copyReceipts(receipts, join(dir, "receipts"), keys, log);
    const receiptFiles: Manifest["receiptFiles"] = [];
    for (const key of keys) {
      const path = receiptPath(join(dir, "receipts"), key);
      const sha256 = await sha256File(path);
      const expected = facts.referenced.get(key);
      if (expected && expected !== sha256) throw new Error(`Receipt document ${key} does not match the sha256 in its receipt record; the directory may be damaged.`);
      receiptFiles.push({ key, size: (await stat(path)).size, sha256 });
    }
    const manifest: Manifest = {
      format: FORMAT, version: FORMAT_VERSION, createdAt: new Date().toISOString(), store: config.kind, schemaVersion,
      online: !!options.online && config.kind === "postgres", counts: facts.counts, audit: facts.audit, receiptFiles,
      missingReceiptFiles: missing, unreferencedReceiptFiles: keys.filter((key) => !facts.referenced.has(key)).length,
      protectedValues: { byKeyId: Object.fromEntries([...facts.protectedValues].map(([id, v]) => [id, v.count])) },
    };
    await writeFile(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    if (missing.length) log(`Warning: ${missing.length} receipt document(s) referenced by the store were not in ${receipts}.`);
    const protectedCount = [...facts.protectedValues.values()].reduce((sum, v) => sum + v.count, 0);
    if (protectedCount) log(`${protectedCount} protected profile value(s) under data key id(s) ${[...facts.protectedValues.keys()].join(", ")}: the backup cannot be read in those fields without that key; keep the key separately.`);
    return { dir, manifest };
  } catch (error) {
    // Nothing half-written is left behind as if it were a backup.
    await rm(dir, { recursive: true, force: true });
    throw error;
  } finally {
    if (client) { await unlock(client); await client.end(); }
  }
}

/* ------------------------------------------------------------------ */
/* Restore                                                               */
/* ------------------------------------------------------------------ */

export interface RestoreOptions { from: string; force?: boolean; log?: Log }

export interface RestoreReport {
  store: "postgres" | "json";
  auditEntries: number;
  receiptFilesVerified: number;
  counts: Record<string, number>;
  /** Protected profile values by key id, and the key ids the configured keys cannot read. */
  protectedValues: { byKeyId: Record<string, number>; unreadableKeyIds: string[] };
}

async function readManifest(dir: string): Promise<Manifest> {
  let manifest: Manifest;
  try { manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")); } catch {
    throw new UsageError(`${dir} has no readable manifest.json; is it a Safiri backup?`);
  }
  if (manifest.format !== FORMAT || manifest.version !== FORMAT_VERSION) throw new UsageError(`${dir} is not a version ${FORMAT_VERSION} Safiri backup.`);
  return manifest;
}

export async function restore(options: RestoreOptions): Promise<RestoreReport> {
  const log = options.log ?? (() => {});
  const from = resolve(options.from);
  const manifest = await readManifest(from);
  const config = await storeConfig();
  if (config.kind !== manifest.store) {
    throw new UsageError(`This backup is of a ${manifest.store === "postgres" ? "Postgres database" : "JSON data file"}, but the configured store is ${config.kind === "postgres" ? "Postgres (DATABASE_URL)" : "a JSON file"}. To move between them, restore into the same kind, then use npm run db:import.`);
  }
  // Check the saved documents before anything is changed.
  for (const file of manifest.receiptFiles) {
    const path = receiptPath(join(from, "receipts"), file.key);
    if (!existsSync(path) || (await sha256File(path)) !== file.sha256) throw new Error(`Backup document ${file.key} is missing or damaged; nothing was restored.`);
  }
  const receipts = receiptDir();
  const existing = await listReceiptFiles(receipts);
  if (existing.length && !options.force) throw new UsageError(`${receipts} already holds ${existing.length} receipt document(s). Restore into an empty directory, or pass --force (existing files stay; files of the same name are replaced).`);

  if (config.kind === "postgres") {
    const { connectPg } = await import("../lib/db/postgres/client");
    const client = await connectPg(config.url);
    try {
      if (!(await tryLock(client))) throw new UsageError(`${LOCK_HELD}.`);
      const hasSchema = (await client.query<{ t: string | null }>("select to_regclass('public.safiri_collections')::text as t")).rows[0].t;
      if (hasSchema && !options.force) {
        const facts = await factsFromDatabase(client);
        const rows = Object.values(facts.counts).reduce((a, b) => a + b, 0);
        if (rows > 0) throw new UsageError(`The database already holds ${rows} row(s). Restore into an empty database, or pass --force to replace its contents.`);
      }
      await runPgTool("SAFIRI_PG_RESTORE", "pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error", "--dbname", pgEnv(config.url).PGDATABASE], config.url, { stdinFile: join(from, "database.dump") });
      log("Database restored from database.dump.");
    } finally {
      await unlock(client);
      await client.end();
    }
  } else {
    if (existsSync(config.path) && !options.force) throw new UsageError(`${config.path} already exists. Restore to a new path (SAFIRI_DATA_FILE), or pass --force (the current file is kept beside it as .pre-restore-<time>).`);
    await mkdir(dirname(config.path), { recursive: true, mode: 0o700 });
    if (existsSync(config.path)) {
      const kept = `${config.path}.pre-restore-${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
      await rename(config.path, kept);
      log(`Existing data file kept as ${kept}.`);
    }
    await copyFile(join(from, "data.json"), `${config.path}.partial`);
    await chmod(`${config.path}.partial`, 0o600);
    await rename(`${config.path}.partial`, config.path);
    log(`Data file restored to ${config.path}.`);
  }
  await copyReceipts(join(from, "receipts"), receipts, manifest.receiptFiles.map((f) => f.key), log);
  return verifyRestored(manifest, log);
}

/** Open the store as the application does and compare it with the manifest. */
async function verifyRestored(manifest: Manifest, log: Log): Promise<RestoreReport> {
  const { bootStore, shutdownStore } = await import("../lib/server/bootstrap");
  const { db, verifyAuditChain } = await import("../lib/db/store");
  await bootStore();
  try {
    const broken = verifyAuditChain();
    if (broken !== -1) throw new Error(`Audit hash chain broken at entry ${broken} after restore.`);
    const facts = factsFromState(db.state as unknown as Record<string, unknown[]>);
    for (const [name, count] of Object.entries(manifest.counts)) {
      if ((facts.counts[name] ?? 0) !== count) throw new Error(`After restore ${name} has ${facts.counts[name] ?? 0} row(s); the backup had ${count}.`);
    }
    if (facts.audit.lastHash !== manifest.audit.lastHash) throw new Error("After restore the last audit hash differs from the backup's.");
    const { receiptFileStore } = await import("../lib/expenses/storage");
    const files = receiptFileStore();
    let verified = 0;
    for (const [key, expected] of facts.referenced) {
      if (manifest.missingReceiptFiles.includes(key)) continue;
      const bytes = await files.get(key);
      if (!bytes) throw new Error(`Receipt document ${key} is referenced but was not restored.`);
      if (expected && createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error(`Receipt document ${key} does not match its record after restore.`);
      verified += 1;
    }
    log(`Verified: audit chain intact (${facts.audit.entries} entries), row counts and last audit hash as in the backup, ${verified} receipt document(s) readable with matching sha256.`);
    if (manifest.missingReceiptFiles.length) log(`Note: ${manifest.missingReceiptFiles.length} receipt document(s) were already missing when the backup was taken.`);
    // Protected profile fields: one value per key id, read with the configured keys (never printed).
    const { decryptField } = await import("../lib/profile/crypto");
    const unreadable: string[] = [];
    for (const [keyId, { sample }] of facts.protectedValues) {
      try { decryptField(sample.userId, sample.field, sample.envelope); } catch { unreadable.push(keyId); }
    }
    const byKeyId = Object.fromEntries([...facts.protectedValues].map(([id, v]) => [id, v.count]));
    if (facts.protectedValues.size && !unreadable.length) log(`Protected profile fields readable with the configured data key(s) (key id(s) ${Object.keys(byKeyId).join(", ")}).`);
    for (const keyId of unreadable) {
      log(`WARNING: ${byKeyId[keyId]} protected profile value(s) under data key id ${keyId} cannot be read with the configured keys. Set SAFIRI_DATA_KEY (or SAFIRI_DATA_KEYS_PREVIOUS) to the key used when the backup was taken; without it those fields are lost. Everything else was restored.`);
    }
    return { store: manifest.store, auditEntries: facts.audit.entries, receiptFilesVerified: verified, counts: facts.counts, protectedValues: { byKeyId, unreadableKeyIds: unreadable } };
  } finally {
    await shutdownStore();
  }
}

/* ------------------------------------------------------------------ */
/* Command line                                                          */
/* ------------------------------------------------------------------ */

const USAGE = "Usage: npm run backup -- [--out <dir>] [--online]\n       npm run restore -- <backup dir> [--force]";

export function parseArgs(argv: readonly string[]): { mode: "backup"; options: BackupOptions } | { mode: "restore"; options: RestoreOptions } {
  const [mode, ...rest] = argv;
  if (mode === "backup") {
    const options: BackupOptions = { out: resolve(process.cwd(), "backups") };
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === "--online") options.online = true;
      else if (rest[i] === "--out" && rest[i + 1]) { options.out = resolve(rest[i + 1]); i += 1; }
      else throw new UsageError(`Unknown argument: ${rest[i]}\n${USAGE}`);
    }
    return { mode, options };
  }
  if (mode === "restore") {
    const positional = rest.filter((a) => !a.startsWith("--"));
    const flags = rest.filter((a) => a.startsWith("--"));
    if (positional.length !== 1 || flags.some((f) => f !== "--force")) throw new UsageError(USAGE);
    return { mode, options: { from: positional[0], force: flags.includes("--force") } };
  }
  throw new UsageError(USAGE);
}

if (/backup\.(ts|js|mjs|cjs)$/.test(process.argv[1] ?? "")) {
  (async () => {
    const parsed = parseArgs(process.argv.slice(2));
    const log = (line: string) => console.log(line);
    if (parsed.mode === "backup") {
      const { dir, manifest } = await backup({ ...parsed.options, log });
      console.log(`Backup written to ${dir} (${manifest.store}, ${manifest.audit.entries} audit entries, ${manifest.receiptFiles.length} receipt documents${manifest.online ? ", online" : ""}).`);
      console.log("It holds personal data and password hashes: store it like the database itself.");
    } else {
      await restore({ ...parsed.options, log });
      console.log("Restore complete. Start the application.");
    }
  })().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(error instanceof UsageError ? 2 : 1);
  });
}
