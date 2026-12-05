/**
 * Prepares the temporary data file for the required-sign-in browser suite.
 * Run by playwright.config.ts (main process only) before the web server
 * starts:
 *
 *   SAFIRI_DATA_FILE=<temp file> SAFIRI_E2E_AUTH_SECRETS=<json> \
 *     node --import tsx tests/e2e/auth/prepare-data.ts
 *
 * - Seeds the demonstration tenant into the empty temporary file.
 * - Sets a password for every account the suite signs in with. Passwords come
 *   from SAFIRI_E2E_AUTH_SECRETS (random per run, generated in memory by the
 *   Playwright config) and are never printed or written anywhere except as
 *   salted scrypt hashes inside the temporary data file.
 * - Prints only the account map (ids and emails, no secrets) as JSON.
 */
import { db } from "../../../lib/db/store";
import { ensureBooted } from "../../../lib/server/bootstrap";
import { hashPassword } from "../../../lib/auth/password";
import type { User } from "../../../lib/db/schema";
import type { AccountKey, AccountMap } from "./accounts";
import { createOrg } from "../../../scripts/create-org";
import { createAdmin } from "../../../scripts/create-admin";
import { travelCompanions } from "../../../lib/pipeline/approval";

async function main() {
  const file = process.env.SAFIRI_DATA_FILE;
  if (!file || file === ":memory:" || /safiri-demo\.json$/.test(file)) {
    throw new Error("prepare-data needs a temporary SAFIRI_DATA_FILE; it never touches .local/safiri-demo.json.");
  }
  const secrets = JSON.parse(process.env.SAFIRI_E2E_AUTH_SECRETS ?? "null") as Record<AccountKey, string> | null;
  if (!secrets) throw new Error("SAFIRI_E2E_AUTH_SECRETS is missing.");

  ensureBooted();
  const users = db.state.users;
  const byId = (id: string) => {
    const user = users.find((candidate) => candidate.id === id);
    if (!user) throw new Error(`Seed user ${id} is missing.`);
    return user;
  };
  const named = new Set(["USR-sipho", "USR-tshabalala", "USR-mandla", "USR-naledi", "USR-finance"]);
  // Generated tier-1 employees: no manager, so their single approval goes to
  // the organisation's no-manager approver (Lerato Tshabalala).
  // Names must not share a first or last name with the named people, so that
  // visible-text assertions about "someone else" cannot match by accident.
  const takenFirst = new Set(["Sipho", "Lerato", "Mandla", "Naledi", "Jacques"]);
  const takenLast = new Set(["van Rooyen", "Tshabalala", "Pieterse", "Khumalo", "Marais"]);
  // Outside Risk & Compliance: the guided Cape Town trip adds four colleagues
  // from the initiator's department as travellers, and travellers may view a
  // trip. Another department keeps "someone else's trip" unambiguous.
  const plainEmployees = users.filter((user) => !named.has(user.id) && user.role === "employee" && !user.managerId &&
    !user.deactivatedAt && user.department !== "Risk & Compliance" &&
    !takenFirst.has(user.firstName) && !takenLast.has(user.lastName));
  if (plainEmployees.length < 3) throw new Error("Not enough generated employees in the seed.");
  const [peer, adminCandidate, lockout] = plainEmployees;

  // TEST-ONLY: the seed has no `admin` user (known gap, handled separately).
  // The suite needs one to exercise /api/admin/*, so it promotes a generated
  // employee directly in this temporary data file. Never do this to real data;
  // real installations create administrators through a supported path.
  adminCandidate.role = "admin";

  // A brand-new organisation and its first administrator, made by the same
  // functions as scripts/create-org.ts and scripts/create-admin.ts: nothing
  // else exists in it (no trips, no claims, no other people).
  const fresh = await createOrg({ name: "Kopano Freight", country: "ZA", id: "ORG-e2e-fresh" });
  const freshAdmin = (await createAdmin({
    email: "first.admin@kopano-freight.example", orgId: fresh.organization.id, firstName: "Ayanda", lastName: "Mokoena-Fresh", department: "Operations",
  })).user;

  const accounts: Record<AccountKey, User> = {
    employee: byId("USR-sipho"),
    manager: byId("USR-tshabalala"),
    cfo: byId("USR-mandla"),
    finance: byId("USR-finance"),
    peer,
    admin: adminCandidate,
    lockout,
    // Executive assistant with the seed's on-behalf grant from the CFO.
    assistant: byId("USR-naledi"),
    freshAdmin,
    // First colleague the guided Cape Town trip adds as a traveller for Sipho.
    companion: byId(travelCompanions(byId("USR-sipho"), 4)[0]),
  };

  db.state.credentials = (db.state.credentials ?? []).filter((credential) => !Object.values(accounts).some((user) => user.id === credential.userId));
  const updatedAt = new Date().toISOString();
  for (const [key, user] of Object.entries(accounts) as Array<[AccountKey, User]>) {
    const password = secrets[key];
    if (typeof password !== "string" || password.length < 12) throw new Error(`No usable password for ${key}.`);
    db.state.credentials.push({ userId: user.id, passwordHash: await hashPassword(password), updatedAt });
  }
  db.flushSync();

  const map = Object.fromEntries(Object.entries(accounts).map(([key, user]) => [key, {
    id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName, role: user.role,
  }])) as AccountMap;
  process.stdout.write(JSON.stringify(map));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
