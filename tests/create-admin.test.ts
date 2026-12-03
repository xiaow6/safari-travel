/**
 * scripts/create-admin.ts: first administrator of an organisation.
 * In-process tests run against an in-memory store; the command-line test uses
 * a temporary data file. No network or model access; passwords are random.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let setupToken: typeof import("../lib/auth/setup-token");
let script: typeof import("../scripts/create-admin");
let setPasswordRoute: typeof import("../app/api/auth/set-password/route");
let loginRoute: typeof import("../app/api/auth/login/route");
let usersRoute: typeof import("../app/api/admin/users/route");

const ORG = "ORG-stdbank";
const originalFetch = globalThis.fetch;
let networkCalls = 0;
let temporaryDirectory: string;
const run = promisify(execFile);

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  temporaryDirectory = await mkdtemp(join(tmpdir(), "safiri-create-admin-test-"));
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("create-admin tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  setupToken = await import("../lib/auth/setup-token");
  script = await import("../scripts/create-admin");
  setPasswordRoute = await import("../app/api/auth/set-password/route");
  loginRoute = await import("../app/api/auth/login/route");
  usersRoute = await import("../app/api/admin/users/route");
});

beforeEach(() => {
  process.env.SAFIRI_AUTH_MODE = "required";
  seed(42);
  store.db.bootstrapped = true;
});

after(async () => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  await rm(temporaryDirectory, { recursive: true, force: true });
  assert.equal(networkCalls, 0, "create-admin tests make no network requests");
});

const userByEmail = (email: string) => store.db.state.users.find((user) => user.email.toLowerCase() === email.toLowerCase());
const tokenOf = (url: string) => new URL(url).hash.replace(/^#token=/, "");
const adminsOf = (orgId: string) => store.db.state.users.filter((user) => user.orgId === orgId && user.role === "admin" && !user.deactivatedAt);
const bootstrapAudits = () => store.db.state.auditLog.filter((entry) => entry.action.startsWith("admin:bootstrap:"));

function post(body: unknown, cookie?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (cookie) headers.cookie = cookie;
  return new Request("http://safiri.test/api", { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

describe("create-admin", () => {
  it("starts from seed data without any administrator", () => {
    assert.equal(adminsOf(ORG).length, 0);
  });

  it("promotes an existing person, and the link leads to a working admin sign-in", async () => {
    const sipho = store.db.state.users.find((user) => user.id === "USR-sipho")!;
    const previousRole = sipho.role;
    store.db.state.authSessions ??= [];
    store.db.state.authSessions.push({ id: "S-old", userId: sipho.id, tokenHash: "x", createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() } as never);

    const result = await script.createAdmin({ email: sipho.email.toUpperCase(), origin: "https://travel.example.test" });
    assert.equal(result.outcome, "promoted");
    assert.equal(result.previousRole, previousRole);
    assert.equal(sipho.role, "admin");
    assert.match(result.url, /^https:\/\/travel\.example\.test\/set-password#token=[A-Za-z0-9_-]{43}$/);
    assert.equal(result.path, `/set-password#token=${tokenOf(result.url)}`);
    assert.ok(!store.db.state.authSessions.some((session) => session.userId === sipho.id), "existing sessions revoked");

    const [audit] = bootstrapAudits();
    assert.equal(audit.action, "admin:bootstrap:promote");
    assert.equal(audit.actorId, "SYSTEM");
    assert.equal(audit.actorKind, "system");
    assert.equal(audit.subjectId, sipho.id);
    assert.equal(audit.payload.previousRole, previousRole);
    assert.equal(audit.payload.forced, false);
    assert.doesNotMatch(JSON.stringify(store.db.state.auditLog), new RegExp(tokenOf(result.url)));
    assert.equal(store.verifyAuditChain(), -1);

    const secret = randomBytes(18).toString("base64url");
    const redeemed = await setPasswordRoute.POST(post({ token: tokenOf(result.url), password: secret }));
    assert.equal(redeemed.status, 200);
    const login = await loginRoute.POST(post({ email: sipho.email, password: secret }));
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const list = await usersRoute.GET(post(undefined, cookie));
    assert.equal(list.status, 200, "the new administrator can use the admin API");
  });

  it("refuses when the organisation already has an active administrator, without changing anything", async () => {
    await script.createAdmin({ email: store.db.state.users.find((u) => u.id === "USR-sipho")!.email });
    assert.equal(adminsOf(ORG).length, 1);
    const before = JSON.stringify(store.db.state);
    const other = store.db.state.users.find((user) => user.orgId === ORG && user.role !== "admin" && !user.deactivatedAt)!;
    await assert.rejects(script.createAdmin({ email: other.email }), (error: Error) =>
      error instanceof script.UsageError && /already has 1 active administrator.*--force/.test(error.message));
    await assert.rejects(script.createAdmin({ email: "new.person@example.test", orgId: ORG, firstName: "New", lastName: "Person" }), /--force/);
    assert.equal(JSON.stringify(store.db.state), before, "a refused run leaves the store untouched");
  });

  it("with --force adds another administrator and records that it was forced", async () => {
    const sipho = store.db.state.users.find((u) => u.id === "USR-sipho")!;
    await script.createAdmin({ email: sipho.email });
    const other = store.db.state.users.find((user) => user.orgId === ORG && user.role === "finance")!;
    const result = await script.createAdmin({ email: other.email, force: true });
    assert.equal(result.outcome, "promoted");
    assert.equal(adminsOf(ORG).length, 2);
    const audit = bootstrapAudits().at(-1)!;
    assert.equal(audit.payload.forced, true);
    assert.equal(audit.payload.activeAdminsBefore, 1);
  });

  it("with --force reissues a link for an existing administrator and the old link stops working", async () => {
    const sipho = store.db.state.users.find((u) => u.id === "USR-sipho")!;
    const first = await script.createAdmin({ email: sipho.email });
    const second = await script.createAdmin({ email: sipho.email, force: true });
    assert.equal(second.outcome, "reissued");
    assert.equal(setupToken.usableSetupToken(tokenOf(first.url)), undefined);
    assert.ok(setupToken.usableSetupToken(tokenOf(second.url)));
    assert.equal(bootstrapAudits().at(-1)!.action, "admin:bootstrap:reissue");
  });

  it("creates a new administrator in an existing organisation with the first cost centre by default", async () => {
    const result = await script.createAdmin({ email: " Ops.Admin@Example.test ", orgId: ORG, firstName: " Ayanda ", lastName: "Admin" });
    assert.equal(result.outcome, "created");
    const user = userByEmail("ops.admin@example.test")!;
    assert.equal(user.id, result.user.id);
    assert.match(user.id, /^USR-\d{6}$/);
    assert.equal(user.role, "admin");
    assert.equal(user.firstName, "Ayanda");
    assert.equal(user.department, "Administration");
    const centres = store.db.state.costCentres.filter((c) => c.orgId === ORG).map((c) => c.id).sort();
    assert.equal(user.costCentreId, centres[0]);
    assert.equal(bootstrapAudits().at(-1)!.action, "admin:bootstrap:create");
    assert.match(result.url, /^http:\/\/127\.0\.0\.1:3000\/set-password#token=/);
  });

  it("validates organisation, names, cost centre and existing-person flags", async () => {
    const sipho = store.db.state.users.find((u) => u.id === "USR-sipho")!;
    await assert.rejects(script.createAdmin({ email: "x@example.test" }), /--org is required/);
    await assert.rejects(script.createAdmin({ email: "x@example.test", orgId: "ORG-nope", firstName: "A", lastName: "B" }), /does not exist/);
    await assert.rejects(script.createAdmin({ email: "x@example.test", orgId: ORG, firstName: "A" }), /--first-name and --last-name/);
    await assert.rejects(script.createAdmin({ email: "x@example.test", orgId: ORG, firstName: "A", lastName: "B", costCentreId: "CC-nope" }), /not a cost centre/);
    await assert.rejects(script.createAdmin({ email: "x@example.test", orgId: ORG, firstName: "A\u0007", lastName: "B" }), /printable/);
    await assert.rejects(script.createAdmin({ email: "not-an-email" }), /valid address/);
    await assert.rejects(script.createAdmin({ email: sipho.email, orgId: "ORG-other" }), /belongs to ORG-stdbank/);
    await assert.rejects(script.createAdmin({ email: sipho.email, firstName: "Other" }), /only applies when creating/);
    // A refused run rolls the store back to a clone, so look the person up again.
    store.db.state.users.find((u) => u.id === "USR-sipho")!.deactivatedAt = new Date().toISOString();
    await assert.rejects(script.createAdmin({ email: sipho.email }), /deactivated/);
    assert.equal(adminsOf(ORG).length, 0);
    assert.equal(bootstrapAudits().length, 0);
  });

  it("parses arguments strictly and never takes a password", () => {
    assert.deepEqual(script.parseArgs(["--email", "a@b.co", "--org", ORG, "--force"]), { email: "a@b.co", orgId: ORG, force: true });
    assert.throws(() => script.parseArgs(["--email", "a@b.co", "--password", "x"]), /Unknown argument: --password/);
    assert.throws(() => script.parseArgs(["a@b.co"]), /Unknown argument/);
    assert.throws(() => script.parseArgs(["--org", ORG]), /--email is required/);
    assert.throws(() => script.parseArgs(["--email"]), /needs a value/);
    assert.throws(() => script.parseArgs(["--email", "--force"]), /needs a value/);
    assert.throws(() => script.parseArgs(["--email", "a@b.co", "--email", "c@d.co"]), /twice/);
    assert.equal(script.checkOrigin("https://travel.example.test/"), "https://travel.example.test");
    for (const bad of ["ftp://x.test", "https://x.test/path", "https://u:p@x.test", "https://x.test?q=1", "nope"]) {
      assert.throws(() => script.checkOrigin(bad), /--origin/);
    }
  });

  it("runs as a command against a data file, refusing a second run without --force", async () => {
    const dataFile = join(temporaryDirectory, "cli.json");
    // NODE_TEST_CONTEXT would make the child behave as a test subprocess.
    const { NODE_TEST_CONTEXT: _ignored, ...inherited } = process.env;
    const env = { ...inherited, SAFIRI_DATA_FILE: dataFile, SAFIRI_AI_MODE: "demo", ZHIPU_API_KEY: "" };
    const command = ["--import", "tsx", "scripts/create-admin.ts", "--email", "first.admin@example.test", "--org", ORG, "--first-name", "First", "--last-name", "Admin"];
    const first = await run(process.execPath, command, { env });
    assert.match(first.stdout, /Created administrator first\.admin@example\.test \(USR-\d{6}\) in ORG-stdbank/);
    assert.match(first.stdout, /http:\/\/127\.0\.0\.1:3000\/set-password#token=[A-Za-z0-9_-]{43}/);
    assert.doesNotMatch(first.stdout + first.stderr, /scrypt|passwordHash|tokenHash/);

    const saved = JSON.parse(await readFile(dataFile, "utf8"));
    const admin = saved.users.find((user: { email: string }) => user.email === "first.admin@example.test");
    assert.equal(admin.role, "admin");
    assert.ok(saved.auditLog.some((entry: { action: string }) => entry.action === "admin:bootstrap:create"));
    assert.equal(saved.passwordSetupTokens.filter((t: { userId: string }) => t.userId === admin.id).length, 1);

    const second = await run(process.execPath, command, { env }).then(() => null, (error) => error);
    assert.ok(second, "second run fails");
    assert.equal(second.code, 2);
    assert.match(second.stderr, /already has 1 active administrator/);
  });
});
