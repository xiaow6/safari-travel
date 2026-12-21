/**
 * Bulk user import and export (CSV), for administrators.
 *
 * Columns, in any order, header names matched without case, spaces or
 * punctuation: email, first name, last name, role, department, cost centre
 * (id or code), manager email (empty: no manager), and optionally base city
 * (IATA city code or a city name Safiri knows; empty: none; without the
 * column base cities stay as they are). One row per person; a row
 * describes the person as they should be, so an export edited and imported
 * again round-trips.
 *
 * planImport never changes anything: it returns, per row, "create",
 * "update" (with the fields that change), "unchanged" or "error" with
 * reasons. applyImport (inside one db.tx) applies the rows that are valid.
 * It never deactivates or reactivates anyone, never takes the last active
 * administrator's role away, and issues no setup links.
 *
 * Cells are data. A cell that looks like a spreadsheet formula is stored as
 * text; the export prefixes such cells with an apostrophe, and the import
 * removes that one apostrophe again.
 */
import { appendAudit, db, newId } from "../db/store";
import type { User } from "../db/schema";
import { ROLES } from "../auth/admin";
import { checkBaseCity } from "./identity";

export const MAX_IMPORT_BYTES = 512 * 1024;
export const MAX_IMPORT_ROWS = 2000;
const MAX_TEXT = 100;

export const CSV_COLUMNS = ["email", "first name", "last name", "role", "department", "cost centre", "manager email", "base city"] as const;
type Column = "email" | "firstName" | "lastName" | "role" | "department" | "costCentre" | "managerEmail" | "baseCity";
const HEADER_ALIASES: Record<string, Column> = {
  email: "email", emailaddress: "email",
  firstname: "firstName", givenname: "firstName",
  lastname: "lastName", surname: "lastName", familyname: "lastName",
  role: "role",
  department: "department",
  costcentre: "costCentre", costcenter: "costCentre", costcentreid: "costCentre", costcentrecode: "costCentre", costcenterid: "costCentre",
  manageremail: "managerEmail", manager: "managerEmail",
  basecity: "baseCity", homecity: "baseCity", base: "baseCity", basecitycode: "baseCity",
};
const REQUIRED: Column[] = ["email", "firstName", "lastName", "role", "department", "costCentre", "managerEmail"];

export class ImportFileError extends Error {
  constructor(message: string, readonly code: string) { super(message); this.name = "ImportFileError"; }
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

/**
 * RFC 4180: quoted fields, doubled quotes, CR LF or LF, optional BOM; a quote
 * inside an unquoted field is kept as text. Returns rows with their 1-based line number.
 */
export function parseCsv(text: string): Array<{ line: number; cells: string[] }> {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: Array<{ line: number; cells: string[] }> = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  let i = 0;
  const endRow = () => {
    cells.push(cell);
    if (!(cells.length === 1 && cells[0] === "")) rows.push({ line: rowLine, cells });
    cells = [];
    cell = "";
  };
  while (i < input.length) {
    const char = input[i];
    if (quoted) {
      if (char === "\"") {
        if (input[i + 1] === "\"") { cell += "\""; i += 2; continue; }
        quoted = false; i += 1; continue;
      }
      if (char === "\n") line += 1;
      cell += char; i += 1; continue;
    }
    // A quote opens a quoted field only at its start; elsewhere it is part of the value.
    if (char === "\"" && cell === "") { quoted = true; i += 1; continue; }
    if (char === ",") { cells.push(cell); cell = ""; i += 1; continue; }
    if (char === "\r" || char === "\n") {
      endRow();
      if (char === "\r" && input[i + 1] === "\n") i += 1;
      i += 1; line += 1; rowLine = line;
      continue;
    }
    cell += char; i += 1;
  }
  if (quoted) throw new ImportFileError(`Line ${rowLine}: a quoted field is not closed.`, "csv_invalid");
  if (cell !== "" || cells.length) endRow();
  return rows;
}

const FORMULA_START = /^[=+\-@\t\r]/;
/** The export's guard: an apostrophe before a formula-looking value. */
const unguard = (value: string) => (value.startsWith("'") && FORMULA_START.test(value.slice(1)) ? value.slice(1) : value);
const guard = (value: string) => (FORMULA_START.test(value) ? `'${value}` : value);
const csvField = (value: string) => {
  const safe = guard(value);
  return /[",\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replace(/"/g, "\"\"")}"` : safe;
};

/* ------------------------------------------------------------------ */
/* Plan                                                                */
/* ------------------------------------------------------------------ */

export interface RowProblem { field: Column | "row"; reason: string }
export interface PlannedRow {
  line: number;
  email: string;
  action: "create" | "update" | "unchanged" | "error";
  userId: string | null;
  changes?: Record<string, { from: unknown; to: unknown }>;
  notes?: string[];
  errors?: RowProblem[];
}
interface Parsed {
  line: number; email: string; firstName: string; lastName: string; role: User["role"]; department: string;
  costCentreId: string; managerEmail: string | null;
  /** Undefined when the file has no base city column (left as it is). */
  baseCity?: string | null;
  existing?: User;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normaliseHeader = (value: string) => value.toLowerCase().replace(/[^a-z]/g, "");

export function planImport(orgId: string, text: string): { rows: PlannedRow[]; parsed: Map<number, Parsed> } {
  if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) throw new ImportFileError(`The file is larger than ${MAX_IMPORT_BYTES / 1024} KiB.`, "file_too_large");
  const table = parseCsv(text);
  if (table.length === 0) throw new ImportFileError("The file is empty.", "csv_empty");
  const [header, ...data] = table;
  if (data.length > MAX_IMPORT_ROWS) throw new ImportFileError(`The file has ${data.length} rows; at most ${MAX_IMPORT_ROWS} can be imported at once.`, "too_many_rows");
  const columns = header.cells.map((name) => HEADER_ALIASES[normaliseHeader(name)]);
  const unknown = header.cells.filter((_, index) => !columns[index]);
  if (unknown.length) throw new ImportFileError(`Unknown column${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Expected: ${CSV_COLUMNS.join(", ")}.`, "csv_columns");
  const twice = columns.filter((column, index) => columns.indexOf(column) !== index);
  if (twice.length) throw new ImportFileError(`Column given twice: ${twice.join(", ")}.`, "csv_columns");
  const missing = REQUIRED.filter((column) => !columns.includes(column));
  if (missing.length) throw new ImportFileError(`Missing column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`, "csv_columns");

  const users = db.state.users;
  const centres = db.state.costCentres.filter((centre) => centre.orgId === orgId);
  const rows: PlannedRow[] = [];
  const parsed = new Map<number, Parsed>();
  const firstLineOf = new Map<string, number>();

  for (const { line, cells } of data) {
    const value = (column: Column) => unguard((cells[columns.indexOf(column)] ?? "").trim());
    const errors: RowProblem[] = [];
    if (cells.length !== columns.length) errors.push({ field: "row", reason: `has ${cells.length} cells; the header has ${columns.length}.` });
    const email = value("email").toLowerCase();
    if (!email || email.length > 320 || !EMAIL.test(email) || CONTROL.test(email)) errors.push({ field: "email", reason: "is not a valid address." });
    const text = (column: Column) => {
      const raw = value(column);
      if (!raw || raw.length > MAX_TEXT || CONTROL.test(raw)) { errors.push({ field: column, reason: `must be 1–${MAX_TEXT} printable characters.` }); return ""; }
      return raw;
    };
    const firstName = text("firstName");
    const lastName = text("lastName");
    const department = text("department");
    const roleRaw = value("role").toLowerCase().replace(/[\s-]+/g, "_");
    const role = (ROLES as readonly string[]).includes(roleRaw) ? roleRaw as User["role"] : null;
    if (!role) errors.push({ field: "role", reason: `must be one of: ${ROLES.join(", ")}.` });
    const centreRaw = value("costCentre");
    const centre = centres.find((candidate) => candidate.id === centreRaw) ?? centres.find((candidate) => candidate.code.toLowerCase() === centreRaw.toLowerCase());
    if (!centre) errors.push({ field: "costCentre", reason: "is not a cost centre (id or code) of this organisation." });
    const managerRaw = value("managerEmail").toLowerCase();
    if (managerRaw && !EMAIL.test(managerRaw)) errors.push({ field: "managerEmail", reason: "is not a valid address." });
    if (managerRaw && managerRaw === email) errors.push({ field: "managerEmail", reason: "cannot be the person themself." });
    let baseCity: string | null | undefined;
    if (columns.includes("baseCity")) {
      const city = checkBaseCity(value("baseCity"));
      if ("error" in city) errors.push({ field: "baseCity", reason: "is not a city Safiri knows; use a city code such as JNB or CPT." });
      else baseCity = city.value;
    }

    let existing: User | undefined;
    if (email) {
      const earlier = firstLineOf.get(email);
      if (earlier !== undefined) errors.push({ field: "email", reason: `appears twice (also on line ${earlier}).` });
      else firstLineOf.set(email, line);
      const holder = users.find((user) => user.email.toLowerCase() === email);
      if (holder && holder.orgId !== orgId) errors.push({ field: "email", reason: "can't be used for a new account. Use a different address." });
      else existing = holder;
    }
    rows.push({ line, email, action: errors.length ? "error" : existing ? "update" : "create", userId: existing?.id ?? null, ...(errors.length ? { errors } : {}) });
    if (!errors.length) {
      parsed.set(line, { line, email, firstName, lastName, role: role!, department, costCentreId: centre!.id, managerEmail: managerRaw || null, ...(baseCity !== undefined ? { baseCity } : {}), existing });
    }
  }

  // Managers: an active person of the organisation, or a valid row of this file; no reporting loops.
  // Rows whose manager is an invalid row fail too, until nothing changes.
  const fail = (row: PlannedRow, problem: RowProblem) => {
    row.action = "error";
    (row.errors ??= []).push(problem);
    parsed.delete(row.line);
  };
  const byEmail = () => new Map([...parsed.values()].map((item) => [item.email, item]));
  for (let changed = true; changed;) {
    changed = false;
    const valid = byEmail();
    for (const row of rows) {
      const item = parsed.get(row.line);
      if (!item?.managerEmail) continue;
      if (valid.has(item.managerEmail)) continue;
      const manager = users.find((user) => user.email.toLowerCase() === item.managerEmail && user.orgId === orgId);
      const inFile = rows.find((other) => other.email === item.managerEmail);
      if (manager && !manager.deactivatedAt) continue;
      fail(row, {
        field: "managerEmail",
        reason: manager ? "refers to a deactivated person." : inFile ? `refers to line ${inFile.line}, which has errors.` : "is not a person of this organisation or of this file.",
      });
      changed = true;
    }
  }
  // Reporting loops in the organisation as it would be after the import.
  const managerOf = new Map<string, string | null>();
  for (const user of users) if (user.orgId === orgId) managerOf.set(user.email.toLowerCase(), user.managerId ? users.find((u) => u.id === user.managerId)?.email.toLowerCase() ?? null : null);
  for (const item of parsed.values()) managerOf.set(item.email, item.managerEmail);
  for (const row of rows) {
    const item = parsed.get(row.line);
    if (!item?.managerEmail) continue;
    const seen = new Set([item.email]);
    for (let cursor = managerOf.get(item.email) ?? null; cursor; cursor = managerOf.get(cursor) ?? null) {
      if (seen.has(cursor)) { fail(row, { field: "managerEmail", reason: "would create a reporting loop." }); break; }
      seen.add(cursor);
    }
  }

  // Never take the last active administrator's role away.
  const activeAdmins = new Set(users.filter((user) => user.orgId === orgId && user.role === "admin" && !user.deactivatedAt).map((user) => user.id));
  const demoted = rows.filter((row) => {
    const item = parsed.get(row.line);
    return item?.existing && activeAdmins.has(item.existing.id) && item.role !== "admin";
  });
  const promoted = [...parsed.values()].filter((item) => item.role === "admin" && (!item.existing || (item.existing.role !== "admin" && !item.existing.deactivatedAt))).length;
  if (demoted.length && activeAdmins.size - demoted.length + promoted < 1) {
    for (const row of demoted) fail(row, { field: "role", reason: "would leave the organisation without an active administrator." });
  }

  // Changes for valid rows.
  const emailOf = (id: string | undefined) => (id ? users.find((user) => user.id === id)?.email.toLowerCase() ?? null : null);
  for (const row of rows) {
    const item = parsed.get(row.line);
    if (!item) continue;
    if (!item.existing) continue;
    const before = item.existing;
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const compare = (field: string, from: unknown, to: unknown) => { if (from !== to) changes[field] = { from, to }; };
    compare("firstName", before.firstName, item.firstName);
    compare("lastName", before.lastName, item.lastName);
    compare("role", before.role, item.role);
    compare("department", before.department, item.department);
    compare("costCentreId", before.costCentreId, item.costCentreId);
    compare("managerEmail", emailOf(before.managerId), item.managerEmail);
    if (item.baseCity !== undefined) compare("baseCity", before.baseCity ?? null, item.baseCity);
    row.action = Object.keys(changes).length ? "update" : "unchanged";
    if (row.action === "update") row.changes = changes;
    if (before.deactivatedAt) (row.notes ??= []).push("This person is deactivated and stays deactivated.");
  }
  for (const row of rows) {
    const item = parsed.get(row.line);
    if (item && !item.existing) (row.notes ??= []).push("Created without a password; issue a setup link separately.");
  }
  return { rows, parsed };
}

export function importSummary(rows: PlannedRow[]) {
  const count = (action: PlannedRow["action"]) => rows.filter((row) => row.action === action).length;
  return { rows: rows.length, create: count("create"), update: count("update"), unchanged: count("unchanged"), error: count("error") };
}

/**
 * Applies the valid rows of a fresh plan. Must run inside db.tx (one
 * transaction for the whole file). Rows with errors are skipped.
 */
export function applyImport(admin: User, text: string): { rows: PlannedRow[] } {
  const { rows, parsed } = planImport(admin.orgId, text);
  const created = new Map<string, User>();
  for (const row of rows) {
    const item = parsed.get(row.line);
    if (!item || item.existing) continue;
    const user: User = {
      id: newId("USR"), orgId: admin.orgId, email: item.email, firstName: item.firstName, lastName: item.lastName,
      role: item.role, tier: 1, department: item.department, costCentreId: item.costCentreId,
      ...(item.baseCity ? { baseCity: item.baseCity } : {}),
    };
    db.state.users.push(user);
    created.set(item.email, user);
    row.userId = user.id;
  }
  const idByEmail = (email: string | null) => {
    if (!email) return undefined;
    return created.get(email)?.id ?? db.state.users.find((user) => user.orgId === admin.orgId && user.email.toLowerCase() === email)?.id;
  };
  for (const row of rows) {
    const item = parsed.get(row.line);
    if (!item) continue;
    const managerId = idByEmail(item.managerEmail);
    if (!item.existing) {
      const user = created.get(item.email)!;
      if (managerId) user.managerId = managerId;
      appendAudit({
        orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:user:create", subjectKind: "user", subjectId: user.id,
        payload: { email: user.email, role: user.role, tier: user.tier, department: user.department, costCentreId: user.costCentreId, managerId: user.managerId ?? null, baseCity: user.baseCity ?? null, source: "import", line: row.line },
      });
      continue;
    }
    if (row.action !== "update") continue;
    const user = item.existing;
    user.firstName = item.firstName;
    user.lastName = item.lastName;
    user.role = item.role;
    user.department = item.department;
    user.costCentreId = item.costCentreId;
    if (managerId) user.managerId = managerId; else delete user.managerId;
    if (item.baseCity !== undefined) { if (item.baseCity) user.baseCity = item.baseCity; else delete user.baseCity; }
    appendAudit({
      orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:user:update", subjectKind: "user", subjectId: user.id,
      payload: { changes: row.changes, source: "import", line: row.line },
    });
  }
  appendAudit({
    orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:users:import", subjectKind: "policy", subjectId: admin.orgId,
    payload: { ...importSummary(rows), errorLines: rows.filter((row) => row.action === "error").map((row) => row.line) },
  });
  return { rows };
}

/** The organisation's people in the import format, deactivated people included unless asked otherwise. */
export function exportUsersCsv(orgId: string, includeDeactivated = true): string {
  const users = db.state.users.filter((user) => user.orgId === orgId && (includeDeactivated || !user.deactivatedAt))
    .sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.email.localeCompare(b.email));
  const centreCode = (id: string) => db.state.costCentres.find((centre) => centre.id === id && centre.orgId === orgId)?.id ?? id;
  const emailOf = (id?: string) => (id ? db.state.users.find((user) => user.id === id)?.email ?? "" : "");
  const lines = [CSV_COLUMNS.join(",")];
  for (const user of users) {
    lines.push([user.email, user.firstName, user.lastName, user.role, user.department, centreCode(user.costCentreId), emailOf(user.managerId), user.baseCity ?? ""].map(csvField).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}
