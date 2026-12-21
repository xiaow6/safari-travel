/**
 * npm run seed:sample, backup and restore as command-line programs on a
 * temporary JSON store and receipt directory (never the ordinary data):
 * seed, back up, destroy, restore, then the same bytes and a verified audit
 * chain; refusals for an occupied target and a damaged backup.
 * Postgres is exercised against a real database by hand (docs/DATABASE.zh-CN.md).
 */
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const work = mkdtempSync(join(tmpdir(), "safiri-backup-test-"));
after(() => rmSync(work, { recursive: true, force: true }));

function run(script: string, args: string[], paths: { data: string; receipts: string }, extraEnv: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    SAFIRI_AI_MODE: "demo", SAFIRI_DATA_FILE: paths.data, SAFIRI_RECEIPT_FILE_DIR: paths.receipts, ...extraEnv,
  };
  const nodeArgs = script === "-e" ? ["--import", "tsx", "--input-type=module", "-e", ...args] : ["--import", "tsx", script, ...args];
  const result = spawnSync(process.execPath, nodeArgs, { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 120_000 });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const prefix of readdirSync(root)) for (const name of readdirSync(join(root, prefix))) out[`${prefix}/${name}`] = sha(join(root, prefix, name));
  return out;
}

describe("sample data, backup and restore from the command line (JSON file)", () => {
  const live = { data: join(work, "live", "data.json"), receipts: join(work, "live", "receipts") };
  let backupDir = "";
  let original: { data: string; receipts: Record<string, string> };

  it("seeds a store of its own, and refuses to seed it twice", () => {
    const first = run("scripts/seed-sample.ts", ["--end-month", "2026-11"], live);
    assert.equal(first.code, 0, first.out);
    assert.match(first.out, /Sample organisation ORG-sample-kopano/);
    assert.match(first.out, /To remove the sample/);
    const again = run("scripts/seed-sample.ts", ["--end-month", "2026-11"], live);
    assert.equal(again.code, 2, again.out);
    assert.match(again.out, /already/);
    original = { data: sha(live.data), receipts: tree(live.receipts) };
    assert.ok(Object.keys(original.receipts).length > 0);
  });

  it("backs up the data file and the receipt documents", () => {
    const result = run("scripts/backup.ts", ["backup", "--out", join(work, "backups")], live);
    assert.equal(result.code, 0, result.out);
    backupDir = join(work, "backups", readdirSync(join(work, "backups"))[0]);
    assert.equal(statSync(backupDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(backupDir, "data.json")).mode & 0o777, 0o600);
    const manifest = JSON.parse(readFileSync(join(backupDir, "manifest.json"), "utf8"));
    assert.equal(manifest.store, "json");
    assert.equal(manifest.receiptFiles.length, Object.keys(original.receipts).length);
    assert.deepEqual(manifest.missingReceiptFiles, []);
    assert.equal(sha(join(backupDir, "data.json")), original.data);
  });

  it("restores after the store and the documents are destroyed, and verifies them", () => {
    rmSync(join(work, "live"), { recursive: true, force: true });
    const result = run("scripts/backup.ts", ["restore", backupDir], live);
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /Verified: audit chain intact \(\d+ entries\), row counts and last audit hash as in the backup, \d+ receipt document\(s\) readable/);
    assert.equal(sha(live.data), original.data);
    assert.deepEqual(tree(live.receipts), original.receipts);
    for (const [path] of Object.entries(original.receipts)) assert.equal(statSync(join(live.receipts, path)).mode & 0o777, 0o600);
  });

  it("refuses to overwrite a store, and a damaged backup changes nothing", () => {
    const again = run("scripts/backup.ts", ["restore", backupDir], live);
    assert.equal(again.code, 2, again.out);
    assert.match(again.out, /already holds|already exists/);

    const [prefix] = readdirSync(join(backupDir, "receipts"));
    const [name] = readdirSync(join(backupDir, "receipts", prefix));
    writeFileSync(join(backupDir, "receipts", prefix, name), "tampered");
    const fresh = { data: join(work, "fresh", "data.json"), receipts: join(work, "fresh", "receipts") };
    const damaged = run("scripts/backup.ts", ["restore", backupDir], fresh);
    assert.equal(damaged.code, 1, damaged.out);
    assert.match(damaged.out, /missing or damaged; nothing was restored/);
    assert.throws(() => statSync(fresh.data));
  });

  it("checks its arguments", () => {
    for (const args of [["restore"], ["restore", "a", "b"], ["backup", "--wipe"], ["copy"]]) {
      assert.equal(run("scripts/backup.ts", args, live).code, 2, args.join(" "));
    }
  });
});

/**
 * A separate application process with real sign-in: signs in as a seeded
 * person, then writes (PUT) or reads (GET) their own profile through
 * /api/profile and prints the status and the date of birth it got back.
 */
const PROFILE_IO = `
// Node 22 gives a TypeScript module's named exports under 'default' here; Node 24 gives them directly.
const load = async (path) => { const m = await import(path); return { ...(m.default ?? {}), ...m }; };
const { bootStore, ensureBooted, shutdownStore } = await load("./lib/server/bootstrap.ts");
const { db } = await load("./lib/db/store.ts");
const session = await load("./lib/auth/session.ts");
const { PROFILE_NOTICE } = await load("./lib/profile/notice.ts");
const route = await load("./app/api/profile/route.ts");
await bootStore();
ensureBooted();
const user = db.state.users.find((u) => u.id === "USR-sipho");
const { token } = await db.tx(() => session.createSession(user.id));
const req = (method, body) => new Request("http://safiri.test/api/profile", { method, headers: { "content-type": "application/json", cookie: session.SESSION_COOKIE + "=" + token }, body: body && JSON.stringify(body) });
const res = process.env.PROFILE_IO === "write"
  ? await route.PUT(req("PUT", { acceptNotice: PROFILE_NOTICE.version, dateOfBirth: "1984-02-29", emergencyContact: { name: "Nomsa Dlamini", relationship: "Sister", phone: "+27 82 555 0199" } }))
  : await route.GET(req("GET"));
const body = await res.json();
await db.tx(() => session.revokeSession(token));
await db.flush();
await shutdownStore();
console.log("RESULT " + JSON.stringify({ status: res.status, dateOfBirth: body.profile?.dateOfBirth ?? null, contact: body.profile?.emergencyContact?.name ?? null, unreadable: body.profile?.unreadable ?? null }));
`;

describe("the data key across backup and restore (JSON file, required sign-in)", () => {
  // Generated for this test only; passed to the child processes through their environment.
  const key = randomBytes(32).toString("base64");
  const otherKey = randomBytes(32).toString("base64");
  const live = { data: join(work, "keyed", "data.json"), receipts: join(work, "keyed", "receipts") };
  const io = (mode: "write" | "read", paths: { data: string; receipts: string }, dataKey: string, previous = "") => {
    const result = run("-e", [PROFILE_IO], paths, { SAFIRI_AUTH_MODE: "required", SAFIRI_DATA_KEY: dataKey, SAFIRI_DATA_KEYS_PREVIOUS: previous, PROFILE_IO: mode });
    const line = result.out.split("\n").find((l) => l.startsWith("RESULT "));
    assert.ok(line, result.out);
    return JSON.parse(line!.slice(7)) as { status: number; dateOfBirth: string | null; contact: string | null; unreadable: unknown };
  };
  let backupDir = "";

  it("stores a protected field encrypted, and the backup records only the key id", () => {
    assert.equal(io("write", live, key).status, 200);
    const stored = readFileSync(live.data, "utf8");
    assert.doesNotMatch(stored, /1984-02-29|Nomsa/, "no protected value in clear in the store");
    const result = run("scripts/backup.ts", ["backup", "--out", join(work, "keyed-backups")], live, { SAFIRI_DATA_KEY: key });
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /2 protected profile value\(s\) under data key id\(s\) [0-9a-f]{12}: the backup cannot be read in those fields without that key/);
    backupDir = join(work, "keyed-backups", readdirSync(join(work, "keyed-backups"))[0]);
    const manifest = JSON.parse(readFileSync(join(backupDir, "manifest.json"), "utf8"));
    const keyId = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 12);
    assert.deepEqual(manifest.protectedValues, { byKeyId: { [keyId]: 2 } });
    for (const file of readdirSync(backupDir).filter((f) => f.endsWith(".json"))) {
      const text = readFileSync(join(backupDir, file), "utf8");
      assert.ok(!text.includes(key) && !text.includes(Buffer.from(key, "base64").toString("hex")), `${file} does not contain the key`);
      assert.doesNotMatch(text, /1984-02-29/);
    }
    assert.doesNotMatch(result.out, new RegExp(key.replace(/[+/=]/g, "\\$&")));
  });

  it("restored onto a fresh instance with the same key, the person reads the field through the API", () => {
    const fresh = { data: join(work, "keyed-fresh", "data.json"), receipts: join(work, "keyed-fresh", "receipts") };
    const restored = run("scripts/backup.ts", ["restore", backupDir], fresh, { SAFIRI_AUTH_MODE: "required", SAFIRI_DATA_KEY: key });
    assert.equal(restored.code, 0, restored.out);
    assert.match(restored.out, /Protected profile fields readable with the configured data key/);
    assert.doesNotMatch(restored.out, /WARNING/);
    assert.deepEqual(io("read", fresh, key), { status: 200, dateOfBirth: "1984-02-29", contact: "Nomsa Dlamini", unreadable: [] });
  });

  it("restored with a different key: everything else is restored, the restore warns, the fields stay unreadable", () => {
    const fresh = { data: join(work, "keyed-wrong", "data.json"), receipts: join(work, "keyed-wrong", "receipts") };
    const restored = run("scripts/backup.ts", ["restore", backupDir], fresh, { SAFIRI_AUTH_MODE: "required", SAFIRI_DATA_KEY: otherKey });
    assert.equal(restored.code, 0, restored.out);
    assert.match(restored.out, /WARNING: 2 protected profile value\(s\) under data key id [0-9a-f]{12} cannot be read with the configured keys/);
    const read = io("read", fresh, otherKey);
    assert.equal(read.status, 200);
    assert.equal(read.dateOfBirth, null);
    // With the old key as a previous key the same store reads again (the rotation path).
    assert.equal(io("read", fresh, otherKey, key).dateOfBirth, "1984-02-29");
  });
});
