/**
 * npm run seed:sample, backup and restore as command-line programs on a
 * temporary JSON store and receipt directory (never the ordinary data):
 * seed, back up, destroy, restore, then the same bytes and a verified audit
 * chain; refusals for an occupied target and a damaged backup.
 * Postgres is exercised against a real database by hand (docs/DATABASE.zh-CN.md).
 */
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const work = mkdtempSync(join(tmpdir(), "safiri-backup-test-"));
after(() => rmSync(work, { recursive: true, force: true }));

function run(script: string, args: string[], paths: { data: string; receipts: string }) {
  const env: Record<string, string | undefined> = {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    SAFIRI_AI_MODE: "demo", SAFIRI_DATA_FILE: paths.data, SAFIRI_RECEIPT_FILE_DIR: paths.receipts,
  };
  const result = spawnSync(process.execPath, ["--import", "tsx", script, ...args], { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 120_000 });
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
