/**
 * Bulk user import and export (CSV), and bulk setup links. Real route
 * handlers, sign-in required, in-memory data, network blocked.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import type { User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let password: typeof import("../lib/auth/password");
let limiter: typeof import("../lib/auth/rate-limit");
let csv: typeof import("../lib/org/user-import");
let loginRoute: typeof import("../app/api/auth/login/route");
let importRoute: typeof import("../app/api/admin/users/import/route");
let exportRoute: typeof import("../app/api/admin/users/export/route");
let linksRoute: typeof import("../app/api/admin/users/setup-links/route");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const passwords = new Map<string, string>();
const cookies = new Map<string, string>();
const ORG = "ORG-stdbank";
const ADMIN = "USR-admin-import";
const MANAGER = "USR-tshabalala";
const HEADER = "email,first name,last name,role,department,cost centre,manager email";
let centre: { id: string; code: string };

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Import tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  password = await import("../lib/auth/password");
  limiter = await import("../lib/auth/rate-limit");
  csv = await import("../lib/org/user-import");
  loginRoute = await import("../app/api/auth/login/route");
  importRoute = await import("../app/api/admin/users/import/route");
  exportRoute = await import("../app/api/admin/users/export/route");
  linksRoute = await import("../app/api/admin/users/setup-links/route");
});

beforeEach(async () => {
  process.env.SAFIRI_AUTH_MODE = "required";
  limiter.resetLoginLimiter();
  seed(42);
  store.db.bootstrapped = true;
  passwords.clear();
  cookies.clear();
  store.db.state.users.push({
    id: ADMIN, orgId: ORG, role: "admin", tier: 3, email: "admin-import@example.test", firstName: "Test", lastName: "Admin",
    department: "Operations", costCentreId: "CC-OPS-HR-2026",
  } as User);
  store.db.state.organizations.push({ id: "ORG-other", name: "Other Co", country: "KE" });
  store.db.state.users.push({ id: "USR-other", orgId: "ORG-other", role: "employee", tier: 1, email: "taken@other.test", firstName: "O", lastName: "Ther", department: "Ops", costCentreId: "CC-X" } as User);
  for (const userId of [ADMIN, MANAGER]) {
    const secret = randomBytes(18).toString("base64url");
    passwords.set(userId, secret);
    store.db.state.credentials.push({ userId, passwordHash: await password.hashPassword(secret), updatedAt: new Date().toISOString() });
  }
  centre = store.db.state.costCentres.find((candidate) => candidate.orgId === ORG)!;
});

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.SAFIRI_AUTH_MODE;
  assert.equal(networkCalls, 0, "import tests make no network requests");
});

async function as(userId: string): Promise<string> {
  const cached = cookies.get(userId);
  if (cached) return cached;
  const user = store.db.state.users.find((candidate) => candidate.id === userId)!;
  const response = await loginRoute.POST(new Request("http://safiri.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: user.email, password: passwords.get(userId) }) }));
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  cookies.set(userId, cookie);
  return cookie;
}

async function read(response: Response): Promise<{ status: number; body: Record<string, any>; text: string }> {
  const text = await response.text();
  let body: Record<string, any> = {};
  try { body = JSON.parse(text); } catch { body = { text }; }
  return { status: response.status, body, text };
}

const upload = async (text: string, mode = "dry-run", userId = ADMIN) =>
  read(await importRoute.POST(new Request(`http://safiri.test/api/admin/users/import?mode=${mode}`, {
    method: "POST", headers: { "content-type": "text/csv", cookie: await as(userId) }, body: text,
  })));
const userBy = (email: string) => store.db.state.users.find((user) => user.email === email);
const snapshot = () => JSON.stringify(store.db.state.users);

describe("CSV", () => {
  it("parses quotes, commas, line breaks in quotes, CRLF and a BOM", () => {
    const rows = csv.parseCsv("﻿a,b\r\n\"x, y\",\"say \"\"hi\"\"\"\r\n\"multi\nline\",z\n\n");
    assert.deepEqual(rows, [
      { line: 1, cells: ["a", "b"] },
      { line: 2, cells: ["x, y", "say \"hi\""] },
      { line: 3, cells: ["multi\nline", "z"] },
    ]);
    assert.throws(() => csv.parseCsv("a,\"b\n"), /not closed/);
    assert.deepEqual(csv.parseCsv("a,b\"c\"\n"), [{ line: 1, cells: ["a", "b\"c\""] }], "a quote inside a field is text");
  });
});

describe("import", () => {
  it("dry run: per-row create, update, unchanged and errors with reasons; nothing changes", async () => {
    const manager = userBy("lerato.tshabalala@sb.co.za")!;
    const sipho = userBy("sipho.vanrooyen@sb.co.za")!;
    const file = [
      "Email,First Name,Last Name,Role,Department,Cost Centre,Manager Email",
      `new.person@sb.co.za,Ayanda,Mokoena,employee,Operations,${centre.code},${manager.email}`,
      `${sipho.email},${sipho.firstName},${sipho.lastName},${sipho.role},Treasury,${sipho.costCentreId},${manager.email}`,
      `${manager.email},${manager.firstName},${manager.lastName},${manager.role},${manager.department},${manager.costCentreId},`,
      `report.of.new@sb.co.za,Kabelo,Dube,Employee,Operations,${centre.id},new.person@sb.co.za`,
      "bad-email,A,B,employee,Ops,CC-NOPE,",
      `taken@other.test,A,B,emperor,Ops,${centre.id},nobody@sb.co.za`,
      `new.person@sb.co.za,Twice,Again,employee,Ops,${centre.id},`,
      `follows.bad@sb.co.za,F,B,employee,Ops,${centre.id},taken@other.test`,
      `formula@sb.co.za,=HYPERLINK("http://x"),'+27 11,employee,Ops,${centre.id},`,
    ].join("\r\n");
    const before = snapshot();
    const result = await upload(file);
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.applied, false);
    assert.equal(snapshot(), before, "a dry run changes nothing");
    const byLine = (line: number) => result.body.rows.find((row: any) => row.line === line);
    assert.equal(byLine(2).action, "create");
    assert.match(byLine(2).notes.join(" "), /without a password; issue a setup link/);
    assert.equal(byLine(3).action, "update");
    assert.deepEqual(byLine(3).changes, { department: { from: sipho.department, to: "Treasury" } });
    assert.equal(byLine(4).action, "unchanged");
    assert.equal(byLine(5).action, "create", "a manager may be a new person of the same file");
    assert.deepEqual(byLine(6).errors.map((error: any) => error.field).sort(), ["costCentre", "email"]);
    assert.deepEqual(byLine(7).errors.map((error: any) => error.field).sort(), ["email", "role"], "the manager is checked once the row itself is valid");
    assert.match(byLine(7).errors.find((error: any) => error.field === "email").reason, /can't be used/, "another organisation's address is not revealed");
    assert.match(byLine(8).errors[0].reason, /appears twice \(also on line 2\)/);
    assert.equal(byLine(9).action, "error");
    assert.match(byLine(9).errors[0].reason, /refers to line 7, which has errors/);
    assert.equal(byLine(10).action, "create", "formula-looking cells are data");
    assert.deepEqual(result.body.summary, { rows: 9, create: 3, update: 1, unchanged: 1, error: 4 });
  });

  it("apply: valid rows in one transaction, audited; no deactivation, no setup links", async () => {
    const manager = userBy("lerato.tshabalala@sb.co.za")!;
    const file = [
      HEADER,
      `new.person@sb.co.za,Ayanda,Mokoena,manager,Operations,${centre.code},${manager.email}`,
      `report.of.new@sb.co.za,Kabelo,Dube,employee,Operations,${centre.id},new.person@sb.co.za`,
      `formula@sb.co.za,=SUM(A1),Plain,employee,Ops,${centre.id},`,
      "broken,A,B,employee,Ops,CC-NOPE,",
    ].join("\n");
    const usersBefore = store.db.state.users.length;
    const tokensBefore = store.db.state.passwordSetupTokens.length;
    const deactivatedBefore = store.db.state.users.filter((user) => user.deactivatedAt).length;
    const result = await upload(file, "apply");
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.applied, true);
    assert.deepEqual(result.body.summary, { rows: 4, create: 3, update: 0, unchanged: 0, error: 1 });
    assert.equal(store.db.state.users.length, usersBefore + 3);
    const created = userBy("new.person@sb.co.za")!;
    assert.equal(created.role, "manager");
    assert.equal(created.managerId, manager.id);
    assert.equal(created.tier, 1);
    assert.equal(userBy("report.of.new@sb.co.za")!.managerId, created.id);
    assert.equal(userBy("formula@sb.co.za")!.firstName, "=SUM(A1)", "stored as text");
    assert.equal(store.db.state.passwordSetupTokens.length, tokensBefore, "no setup links issued");
    assert.equal(store.db.state.users.filter((user) => user.deactivatedAt).length, deactivatedBefore, "nobody deactivated or reactivated");
    const creates = store.db.state.auditLog.filter((entry) => entry.action === "admin:user:create");
    assert.equal(creates.length, 3);
    assert.ok(creates.every((entry) => (entry.payload as any).source === "import"));
    const summary = store.db.state.auditLog.find((entry) => entry.action === "admin:users:import")!;
    assert.deepEqual((summary.payload as any).errorLines, [5]);

    // Run again: everything unchanged.
    const again = await upload(file, "apply");
    assert.deepEqual(again.body.summary, { rows: 4, create: 0, update: 0, unchanged: 3, error: 1 });
    assert.equal(store.verifyAuditChain(), -1);
  });

  it("never takes the last administrator's role away; reporting loops are refused", async () => {
    const admin = userBy("admin-import@example.test")!;
    const demote = `${HEADER}\n${admin.email},Test,Admin,employee,Operations,${admin.costCentreId},`;
    const result = await upload(demote, "apply");
    assert.equal(result.status, 200);
    assert.equal(result.body.rows[0].action, "error");
    assert.match(result.body.rows[0].errors[0].reason, /without an active administrator/);
    assert.equal(userBy(admin.email)!.role, "admin");

    const handOver = `${HEADER}\n${admin.email},Test,Admin,employee,Operations,${admin.costCentreId},\nnew.admin@sb.co.za,New,Admin,admin,Operations,${centre.id},`;
    assert.deepEqual((await upload(handOver)).body.summary, { rows: 2, create: 1, update: 1, unchanged: 0, error: 0 }, "allowed when another admin is created");

    const manager = userBy("lerato.tshabalala@sb.co.za")!;
    const sipho = userBy("sipho.vanrooyen@sb.co.za")!;
    const loop = `${HEADER}\n${manager.email},${manager.firstName},${manager.lastName},${manager.role},${manager.department},${manager.costCentreId},${sipho.email}`;
    const looped = await upload(loop);
    assert.equal(looped.body.rows[0].action, "error");
    assert.match(looped.body.rows[0].errors[0].reason, /reporting loop/);
  });

  it("refuses bad files as a whole, and non-administrators", async () => {
    for (const [text, code] of [
      ["", "csv_empty"],
      ["email,first name\nx@y.z,A", "csv_columns"],
      [`${HEADER},shoe size\n`, "csv_columns"],
      [`${HEADER}\n"unterminated`, "csv_invalid"],
      [`${HEADER}\n${"a@b.co,A,B,employee,Ops,CC,\n".repeat(csv.MAX_IMPORT_ROWS + 1)}`, "too_many_rows"],
      [`${HEADER}\n${"x".repeat(csv.MAX_IMPORT_BYTES)}`, "file_too_large"],
    ] as const) {
      const result = await upload(text);
      assert.equal(result.status, 400, `${code}: ${result.text.slice(0, 200)}`);
      assert.equal(result.body.code, code);
    }
    assert.equal((await upload(`${HEADER}\n`, "go")).status, 400);
    assert.equal((await upload(`${HEADER}\n`, "dry-run", MANAGER)).status, 403);
  });

  it("accepts the file as multipart form data", async () => {
    const form = new FormData();
    form.set("file", new File([`${HEADER}\nform.person@sb.co.za,F,P,employee,Ops,${centre.id},`], "people.csv", { type: "text/csv" }));
    const result = await read(await importRoute.POST(new Request("http://safiri.test/api/admin/users/import", { method: "POST", headers: { cookie: await as(ADMIN) }, body: form })));
    assert.equal(result.status, 200, result.text);
    assert.equal(result.body.summary.create, 1);
  });
});

describe("export and setup links", () => {
  it("exports in the import format, guards formula cells, and round-trips unchanged", async () => {
    const sipho = userBy("sipho.vanrooyen@sb.co.za")!;
    sipho.firstName = "=cmd";
    const response = await exportRoute.GET(new Request("http://safiri.test/api/admin/users/export", { headers: { cookie: await as(ADMIN) } }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type")!, /^text\/csv/);
    assert.match(response.headers.get("content-disposition")!, /^attachment; filename="users-/);
    const text = await response.text();
    assert.equal(text.split("\r\n")[0], `${HEADER},base city`, "base city is the last, optional column");
    assert.match(text, /\r\nsipho\.vanrooyen@sb\.co\.za,'=cmd,/);
    assert.doesNotMatch(text, /USR-other|taken@other/, "only this organisation");
    const roundTrip = await upload(text);
    assert.equal(roundTrip.status, 200, roundTrip.text);
    assert.equal(roundTrip.body.summary.error, 0, JSON.stringify(roundTrip.body.rows.filter((row: any) => row.action === "error").slice(0, 3)));
    assert.equal(roundTrip.body.summary.create + roundTrip.body.summary.update, 0, "an unedited export changes nothing");
    assert.ok(store.db.state.auditLog.some((entry) => entry.action === "admin:users:export"));
    assert.equal((await exportRoute.GET(new Request("http://safiri.test/api/admin/users/export", { headers: { cookie: await as(MANAGER) } }))).status, 403);
  });

  it("issues setup links only for the people asked for", async () => {
    const sipho = userBy("sipho.vanrooyen@sb.co.za")!;
    const gone = userBy("lerato.tshabalala@sb.co.za")!;
    gone.deactivatedAt = new Date().toISOString();
    const result = await read(await linksRoute.POST(new Request("http://safiri.test/api/admin/users/setup-links", {
      method: "POST", headers: { "content-type": "application/json", cookie: await as(ADMIN) },
      body: JSON.stringify({ userIds: [sipho.id, gone.id, "USR-other", sipho.id] }),
    })));
    assert.equal(result.status, 201, result.text);
    assert.deepEqual(result.body.links.map((link: any) => link.userId), [sipho.id]);
    assert.match(result.body.links[0].path, /^\/set-password#token=/);
    assert.deepEqual(result.body.skipped, [{ userId: gone.id, reason: "user_deactivated" }, { userId: "USR-other", reason: "not_found" }]);
    assert.equal(store.db.state.auditLog.filter((entry) => entry.action === "admin:user:invite").length, 1);
  });
});
