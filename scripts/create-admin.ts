/**
 * Create the first administrator of an organisation, or promote an existing
 * person, and print a one-time password-setup link.
 *
 *   npx tsx scripts/create-admin.ts --email <email> [--org <org-id>]
 *       [--first-name <name> --last-name <name>] [--department <name>]
 *       [--cost-centre <id>] [--origin <https://host>] [--force]
 *
 * - Existing email: that person becomes an administrator (organisation taken
 *   from the person; --org, if given, must match).
 * - New email: --org, --first-name and --last-name are required; the
 *   organisation must already exist. The cost centre defaults to the
 *   organisation's first one.
 * - Refuses when the organisation already has an active administrator, unless
 *   --force is given (for example to recover a lost administrator account).
 * - No password is accepted or printed. The person opens the printed
 *   /set-password link (72 hours, single use) and chooses one. Their existing
 *   sessions are revoked.
 *
 * Uses the same data file as the app (SAFIRI_DATA_FILE, default
 * .local/safiri-demo.json); stop the application first — one process per data
 * file. Every run writes an audit entry.
 */
import { appendAudit, db, newId } from "../lib/db/store";
import type { Role, User } from "../lib/db/schema";
import { bootStore, shutdownStore } from "../lib/server/bootstrap";
import { activeAdminCount, checkEmail, checkText } from "../lib/auth/admin";
import { issueSetupToken } from "../lib/auth/setup-token";
import { revokeUserSessions } from "../lib/auth/session";

export interface CreateAdminOptions {
  email: string;
  orgId?: string;
  firstName?: string;
  lastName?: string;
  department?: string;
  costCentreId?: string;
  origin?: string;
  force?: boolean;
}

export interface CreateAdminResult {
  user: User;
  outcome: "created" | "promoted" | "reissued";
  previousRole: Role | null;
  url: string;
  path: string;
  expiresAt: string;
}

export const DEFAULT_ORIGIN = "http://127.0.0.1:3000";
const USAGE = `Usage: npx tsx scripts/create-admin.ts --email <email> [--org <org-id>]
    [--first-name <name> --last-name <name>] [--department <name>]
    [--cost-centre <id>] [--origin <https://host>] [--force]
No password is accepted; open the printed one-time link to set it.`;

const VALUE_FLAGS: Record<string, keyof CreateAdminOptions> = {
  "--email": "email",
  "--org": "orgId",
  "--first-name": "firstName",
  "--last-name": "lastName",
  "--department": "department",
  "--cost-centre": "costCentreId",
  "--origin": "origin",
};

export class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): CreateAdminOptions {
  const options: Partial<Record<keyof CreateAdminOptions, string | boolean>> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--force") {
      options.force = true;
      continue;
    }
    const key = VALUE_FLAGS[flag];
    if (!key) throw new UsageError(`Unknown argument: ${flag}`);
    if (options[key] !== undefined) throw new UsageError(`${flag} given twice.`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} needs a value.`);
    options[key] = value;
    index += 1;
  }
  if (typeof options.email !== "string") throw new UsageError("--email is required.");
  return options as unknown as CreateAdminOptions;
}

/** http(s) origin only: no path, query, fragment or credentials. */
export function checkOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError("--origin must be an absolute http(s) URL such as https://travel.example.com.");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password
    || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new UsageError("--origin must be an http(s) origin without path, query or credentials.");
  }
  return url.origin;
}

function text(value: string | undefined, field: string): string {
  const checked = checkText(value, field);
  if ("error" in checked) throw new UsageError(checked.error);
  return checked.value;
}

/** Call after the store is booted (bootStore() in scripts). Writes through db.tx, so the change is on disk when it resolves. */
export async function createAdmin(options: CreateAdminOptions): Promise<CreateAdminResult> {
  const checkedEmail = checkEmail(options.email);
  if ("error" in checkedEmail) throw new UsageError(checkedEmail.error);
  const email = checkedEmail.value;
  const origin = checkOrigin(options.origin ?? DEFAULT_ORIGIN);

  return db.tx(() => {
    const existing = db.state.users.find((user) => user.email.toLowerCase() === email);
    let user: User;
    let outcome: CreateAdminResult["outcome"];
    let previousRole: Role | null = null;

    // Organisation first, so a repeated run reports the existing administrator.
    if (existing) {
      if (options.orgId !== undefined && options.orgId !== existing.orgId) {
        throw new UsageError(`${email} belongs to ${existing.orgId}, not ${options.orgId}.`);
      }
      if (existing.deactivatedAt) throw new UsageError(`${email} is deactivated; choose another person or create a new administrator.`);
    } else {
      if (!options.orgId) throw new UsageError(`No user has the email ${email}; --org is required to create one.`);
      if (!db.state.organizations.some((org) => org.id === options.orgId)) {
        throw new UsageError(`Organisation ${options.orgId} does not exist.`);
      }
    }
    const orgId = existing?.orgId ?? options.orgId!;
    const admins = activeAdminCount(orgId);
    if (admins > 0 && !options.force) {
      throw new UsageError(`${orgId} already has ${admins} active administrator(s). Re-run with --force to add or reset one anyway.`);
    }

    if (existing) {
      for (const [flag, value] of [["--first-name", options.firstName], ["--last-name", options.lastName],
        ["--department", options.department], ["--cost-centre", options.costCentreId]] as const) {
        if (value !== undefined) throw new UsageError(`${flag} only applies when creating a new user; ${email} already exists.`);
      }
      user = existing;
    } else {
      if (options.firstName === undefined || options.lastName === undefined) {
        throw new UsageError("--first-name and --last-name are required to create a new user.");
      }
      user = {
        id: "",
        orgId,
        email,
        firstName: text(options.firstName, "first name"),
        lastName: text(options.lastName, "last name"),
        role: "admin",
        tier: 1,
        department: text(options.department ?? "Administration", "department"),
        costCentreId: "",
      };
    }

    if (!existing) {
      const centres = db.state.costCentres.filter((centre) => centre.orgId === orgId).sort((a, b) => a.id.localeCompare(b.id));
      const costCentreId = options.costCentreId ?? centres[0]?.id;
      if (!costCentreId || !centres.some((centre) => centre.id === costCentreId)) {
        throw new UsageError(options.costCentreId
          ? `${options.costCentreId} is not a cost centre of ${orgId}.`
          : `${orgId} has no cost centre; create one first.`);
      }
      user.costCentreId = costCentreId;
      user.id = newId("USR");
      db.state.users.push(user);
      // A cost centre made by create-org has no owner yet: the first administrator takes it.
      const centre = centres.find((candidate) => candidate.id === costCentreId);
      if (centre && !centre.ownerId) centre.ownerId = user.id;
      outcome = "created";
    } else if (user.role !== "admin") {
      previousRole = user.role;
      user.role = "admin";
      outcome = "promoted";
    } else {
      previousRole = "admin";
      outcome = "reissued";
    }

    // A role change or reset should take effect on the next sign-in only.
    revokeUserSessions(user.id);
    const { token, record } = issueSetupToken(user, "SYSTEM");
    appendAudit({
      orgId,
      actorId: "SYSTEM",
      actorKind: "system",
      action: `admin:bootstrap:${outcome === "created" ? "create" : outcome === "promoted" ? "promote" : "reissue"}`,
      subjectKind: "user",
      subjectId: user.id,
      payload: {
        email: user.email,
        previousRole,
        role: "admin",
        forced: Boolean(options.force),
        activeAdminsBefore: admins,
        inviteId: record.id,
        expiresAt: record.expiresAt,
      },
    });
    const path = `/set-password#token=${token}`;
    return { user, outcome, previousRole, url: `${origin}${path}`, path, expiresAt: record.expiresAt };
  });
}

async function main() {
  let options: CreateAdminOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : error}\n${USAGE}`);
    process.exit(2);
  }
  // bootStore() also opens the Postgres backend when DATABASE_URL is set.
  await bootStore();
  if (db.persistence.kind === "memory") throw new Error("SAFIRI_DATA_FILE is :memory:; nothing would be saved.");
  const result = await createAdmin(options);
  const { user } = result;
  const verb = result.outcome === "created" ? "Created" : result.outcome === "promoted" ? `Promoted (was ${result.previousRole})` : "Reissued setup link for";
  console.log(`${verb} administrator ${user.email} (${user.id}) in ${user.orgId}.`);
  console.log(`One-time password setup link, valid until ${result.expiresAt}:`);
  console.log(`  ${result.url}`);
  console.log("Pass it to the administrator over a private channel. It works once; running this again replaces it.");
  console.log("Start the application with SAFIRI_AUTH_MODE=required before opening the link.");
}

// Run only as a command, not when imported by tests.
if (/create-admin\.(ts|js|mjs|cjs)$/.test(process.argv[1] ?? "")) {
  main().then(() => shutdownStore()).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(error instanceof UsageError ? 2 : 1);
  });
}
