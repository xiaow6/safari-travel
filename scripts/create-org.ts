/**
 * Create a new organisation with the minimum records the application expects,
 * then point at create-admin for its first administrator.
 *
 *   npx tsx scripts/create-org.ts --name <name> --country <ZA|NG|KE|EG|MA>
 *       [--id <ORG-slug>] [--legal-entity <name>] [--tax-number <number>]
 *       [--vat-registered] [--cost-centre-code <CODE>] [--budget-zar <amount>]
 *       [--fiscal-year <year>]
 *
 * Creates:
 * - the Organization, without an approval policy: until an administrator
 *   sets one, submitting a trip for approval is refused with
 *   approval_routing_unresolved (nothing is routed to a default person);
 * - one LegalEntity (trips and VAT are booked against it);
 * - one CostCentre (every user needs one), owner unassigned until the first
 *   administrator is created with create-admin.
 *
 * No user, password or approver is created here. Uses the same store as the
 * app (SAFIRI_DATA_FILE or DATABASE_URL); stop the application first — one
 * process per data file. The run writes an audit entry.
 */
import { appendAudit, db } from "../lib/db/store";
import type { CostCentre, LegalEntity, Organization } from "../lib/db/schema";
import { bootStore, shutdownStore } from "../lib/server/bootstrap";
import { checkText } from "../lib/auth/admin";
import { getDemoNow, getRuntimeMode } from "../lib/server/config";

export const COUNTRIES = ["ZA", "NG", "KE", "EG", "MA"] as const;

export interface CreateOrgOptions {
  name: string;
  country: string;
  id?: string;
  legalEntity?: string;
  taxNumber?: string;
  vatRegistered?: boolean;
  costCentreCode?: string;
  budgetZar?: string;
  fiscalYear?: string;
}

export interface CreateOrgResult {
  organization: Organization;
  legalEntity: LegalEntity;
  costCentre: CostCentre;
}

const USAGE = `Usage: npx tsx scripts/create-org.ts --name <name> --country <${COUNTRIES.join("|")}>
    [--id <ORG-slug>] [--legal-entity <name>] [--tax-number <number>] [--vat-registered]
    [--cost-centre-code <CODE>] [--budget-zar <amount>] [--fiscal-year <year>]
Then create its first administrator with scripts/create-admin.ts --org <id>.`;

const VALUE_FLAGS: Record<string, keyof CreateOrgOptions> = {
  "--name": "name",
  "--country": "country",
  "--id": "id",
  "--legal-entity": "legalEntity",
  "--tax-number": "taxNumber",
  "--cost-centre-code": "costCentreCode",
  "--budget-zar": "budgetZar",
  "--fiscal-year": "fiscalYear",
};

export class UsageError extends Error {}

export function parseArgs(argv: readonly string[]): CreateOrgOptions {
  const options: Partial<Record<keyof CreateOrgOptions, string | boolean>> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--vat-registered") {
      options.vatRegistered = true;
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
  if (typeof options.name !== "string") throw new UsageError("--name is required.");
  if (typeof options.country !== "string") throw new UsageError("--country is required.");
  return options as unknown as CreateOrgOptions;
}

function text(value: string, field: string, max = 100): string {
  const checked = checkText(value, field, max);
  if ("error" in checked) throw new UsageError(checked.error);
  return checked.value;
}

const slug = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);

/** Call after the store is booted (bootStore() in scripts). Writes through db.tx. */
export async function createOrg(options: CreateOrgOptions): Promise<CreateOrgResult> {
  const name = text(options.name, "name");
  if (!(COUNTRIES as readonly string[]).includes(options.country)) {
    throw new UsageError(`--country must be one of ${COUNTRIES.join(", ")}.`);
  }
  const country = options.country as Organization["country"];
  const id = options.id ?? `ORG-${slug(name)}`;
  if (!/^ORG-[a-z0-9][a-z0-9-]{1,39}$/.test(id)) {
    throw new UsageError("--id must look like ORG-acme-travel (lowercase letters, digits and hyphens).");
  }
  const legalEntityName = text(options.legalEntity ?? name, "legal entity");
  const taxNumber = options.taxNumber === undefined ? "" : text(options.taxNumber, "tax number", 40);
  const code = (options.costCentreCode ?? "GENERAL").toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{0,31}$/.test(code)) throw new UsageError("--cost-centre-code must be letters, digits and hyphens.");
  const budget = options.budgetZar === undefined ? 0 : Number(options.budgetZar);
  if (!Number.isSafeInteger(budget) || budget < 0) throw new UsageError("--budget-zar must be a whole number of rand, 0 or more.");
  const now = getRuntimeMode().mode === "demo" ? getDemoNow() : new Date();
  const fiscalYear = options.fiscalYear === undefined ? now.getUTCFullYear() : Number(options.fiscalYear);
  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) throw new UsageError("--fiscal-year must be a year such as 2026.");

  const key = id.slice(4).toUpperCase();
  return db.tx(() => {
    if (db.state.organizations.some((org) => org.id === id)) throw new UsageError(`Organisation ${id} already exists.`);
    if (db.state.organizations.some((org) => org.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new UsageError(`An organisation named "${name}" already exists; choose another name.`);
    }
    const organization: Organization = { id, name, country };
    const legalEntity: LegalEntity = { id: `LE-${key}`, orgId: id, name: legalEntityName, taxNumber, vatRegistered: Boolean(options.vatRegistered) };
    const costCentre: CostCentre = {
      id: `CC-${key}-${code}-${fiscalYear}`,
      orgId: id,
      legalEntityId: legalEntity.id,
      code,
      ownerId: "", // assigned to the first administrator by create-admin
      budgetZarFy: budget,
      spentZarFy: 0,
      fiscalYear,
    };
    if (db.state.legalEntities.some((entity) => entity.id === legalEntity.id)) throw new UsageError(`Legal entity ${legalEntity.id} already exists; choose another --id.`);
    if (db.state.costCentres.some((centre) => centre.id === costCentre.id)) throw new UsageError(`Cost centre ${costCentre.id} already exists; choose another --id or --cost-centre-code.`);
    db.state.organizations.push(organization);
    db.state.legalEntities.push(legalEntity);
    db.state.costCentres.push(costCentre);
    appendAudit({
      orgId: id,
      actorId: "SYSTEM",
      actorKind: "system",
      action: "org:create",
      // The audit schema has no organisation subject; its settings are its policy.
      subjectKind: "policy",
      subjectId: id,
      payload: { name, country, legalEntityId: legalEntity.id, costCentreId: costCentre.id, approvalPolicy: null },
    });
    return { organization, legalEntity, costCentre };
  });
}

async function main() {
  let options: CreateOrgOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : error}\n${USAGE}`);
    process.exit(2);
  }
  await bootStore();
  if (db.persistence.kind === "memory") throw new Error("SAFIRI_DATA_FILE is :memory:; nothing would be saved.");
  const { organization, legalEntity, costCentre } = await createOrg(options);
  console.log(`Created organisation ${organization.name} (${organization.id}), legal entity ${legalEntity.id}, cost centre ${costCentre.id}.`);
  console.log("It has no approval settings yet: trips cannot be submitted for approval until an administrator sets them.");
  console.log(`Next: npx tsx scripts/create-admin.ts --org ${organization.id} --email <email> --first-name <name> --last-name <name>`);
}

// Run only as a command, not when imported by tests.
if (/create-org\.(ts|js|mjs|cjs)$/.test(process.argv[1] ?? "")) {
  main().then(() => shutdownStore()).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(error instanceof UsageError ? 2 : 1);
  });
}
