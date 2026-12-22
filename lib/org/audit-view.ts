/**
 * Read-only audit trail for administrators and finance (round 9, O4).
 * Organisation-scoped (visibleAuditEntries), newest first, filterable.
 *
 * Payloads are shown as recorded, except protected values: anything that
 * looks like an encrypted profile envelope and any key that names a
 * protected or secret field is replaced by "[protected]". The chain's
 * position and size across tenants are not disclosed.
 */
import type { AuditLogEntry, User } from "../db/schema";
import { db, verifyAuditChain } from "../db/store";
import { visibleAuditEntries } from "../auth/access";

export const MAX_PAGE_SIZE = 200;
const PROTECTED_KEYS = new Set([
  "number", "documentnumber", "passportnumber", "passport", "passportenc", "legalgivennames", "legalsurname", "dateofbirth",
  "password", "passwordhash", "token", "tokenhash", "secret", "datakey", "ciphertext",
]);
const PROTECTED = "[protected]";

/** Protected values out; depth and size bounded. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return /^sfe1\./.test(value) ? PROTECTED : value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return "…";
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redact(item, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) =>
    [key, PROTECTED_KEYS.has(key.toLowerCase().replace(/[^a-z]/g, "")) && item !== null && typeof item !== "boolean" && typeof item !== "object" ? PROTECTED : redact(item, depth + 1)]));
}

export interface AuditQuery {
  action?: string; actorId?: string; subjectKind?: string; subjectId?: string; from?: string; to?: string; q?: string;
  page: number; pageSize: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FILTERS = ["action", "actorId", "subjectKind", "subjectId", "from", "to", "q", "page", "pageSize"];

/** Query string → AuditQuery, or a message naming the bad parameter. */
export function parseAuditQuery(params: URLSearchParams): AuditQuery | { error: string; field: string } {
  const extra = [...params.keys()].find((key) => !FILTERS.includes(key));
  if (extra) return { error: `Unknown query parameter: ${extra}.`, field: extra };
  const out: AuditQuery = { page: 1, pageSize: 50 };
  for (const key of ["action", "actorId", "subjectKind", "subjectId", "q"] as const) {
    const value = params.get(key);
    if (value === null || value === "") continue;
    if (value.length > 120 || /[\u0000-\u001f]/.test(value)) return { error: `${key} must be at most 120 characters.`, field: key };
    out[key] = value;
  }
  for (const key of ["from", "to"] as const) {
    const value = params.get(key);
    if (value === null || value === "") continue;
    if (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) return { error: `${key} must be a date as YYYY-MM-DD.`, field: key };
    out[key] = value;
  }
  for (const [key, max] of [["page", 100_000], ["pageSize", MAX_PAGE_SIZE]] as const) {
    const value = params.get(key);
    if (value === null) continue;
    if (!/^\d{1,6}$/.test(value) || Number(value) < 1 || Number(value) > max) return { error: `${key} must be a whole number from 1 to ${max}.`, field: key };
    out[key] = Number(value);
  }
  if (out.from && out.to && out.from > out.to) return { error: "from must not be after to.", field: "from" };
  return out;
}

function matchesAction(action: string, filter: string): boolean {
  // "admin:" or "admin:*" is a prefix; anything else is exact.
  if (filter.endsWith("*")) return action.startsWith(filter.slice(0, -1));
  if (filter.endsWith(":")) return action.startsWith(filter);
  return action === filter;
}

export function auditTrail(viewer: User, query: AuditQuery) {
  const names = new Map(db.state.users.filter((user) => user.orgId === viewer.orgId).map((user) => [user.id, `${user.firstName} ${user.lastName}`]));
  const all = visibleAuditEntries(viewer);
  const q = query.q?.toLowerCase();
  const matches: AuditLogEntry[] = [];
  for (let i = all.length - 1; i >= 0; i -= 1) {
    const entry = all[i];
    if (query.action && !matchesAction(entry.action, query.action)) continue;
    if (query.actorId && entry.actorId !== query.actorId) continue;
    if (query.subjectKind && entry.subjectKind !== query.subjectKind) continue;
    if (query.subjectId && entry.subjectId !== query.subjectId) continue;
    const day = entry.at.slice(0, 10);
    if (query.from && day < query.from) continue;
    if (query.to && day > query.to) continue;
    if (q && !`${entry.action} ${entry.subjectId} ${entry.actorId} ${names.get(entry.actorId) ?? ""}`.toLowerCase().includes(q)) continue;
    matches.push(entry);
  }
  const start = (query.page - 1) * query.pageSize;
  const actions = [...new Set(all.map((entry) => entry.action))].sort();
  return {
    entries: matches.slice(start, start + query.pageSize).map((entry) => ({
      id: entry.id,
      at: entry.at,
      businessAt: typeof entry.payload?.businessAt === "string" ? entry.payload.businessAt : null,
      actorId: entry.actorId,
      actorName: names.get(entry.actorId) ?? null,
      actorKind: entry.actorKind,
      action: entry.action,
      subjectKind: entry.subjectKind,
      subjectId: entry.subjectId,
      payload: redact(entry.payload),
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: matches.length,
    /** Every action recorded for the organisation, for a filter list. */
    actions,
    subjectKinds: [...new Set(all.map((entry) => entry.subjectKind))].sort(),
    chainOk: verifyAuditChain() === -1,
  };
}
