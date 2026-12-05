/**
 * GET   /api/admin/approval-policy
 * PATCH /api/admin/approval-policy  { updatedAt (as loaded; 409 settings_changed { current }
 *       when it no longer matches), noManagerApproverId?, departmentHeadId?,
 *       departmentHeads?, financeApproverId?, selfServiceCapZar?, dualApproval? }
 * Organisation-level approval routing (see OrgApprovalPolicy). Every person
 * named must be an active member of the administrator's organisation. Trips
 * already routed keep their approvers; new routes use the new settings.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import type { OrgApprovalPolicy } from "@/lib/db/schema";
import { auditAdmin, badRequest, findOrgUser, json, readObject, requireAdmin, unknownKey } from "@/lib/auth/admin";
import { approvalPolicyFor, summarisePolicy } from "@/lib/org/approval-policy";
import { checkSettingsVersion, nextUpdatedAt } from "@/lib/org/settings-version";

export const runtime = "nodejs";

const MAX_CAP_ZAR = 10_000_000;
const MAX_DEPARTMENTS = 200;

const blankPolicy = (): OrgApprovalPolicy => ({
  noManagerApproverId: null,
  departmentHeadId: null,
  departmentHeads: {},
  financeApproverId: null,
  selfServiceCapZar: 0,
  dualApproval: { minTotalZar: null, minTravellers: null },
});

function view(policy: OrgApprovalPolicy | undefined) {
  return policy
    ? { configured: true, policy: summarisePolicy(policy), updatedAt: policy.updatedAt ?? null, updatedBy: policy.updatedBy ?? null }
    : { configured: false, policy: null, updatedAt: null, updatedBy: null };
}

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  // In a transaction: an older demo data file is backfilled on first read.
  return db.tx(() => json(view(approvalPolicyFor(admin.orgId))));
}

const KEYS = ["noManagerApproverId", "departmentHeadId", "departmentHeads", "financeApproverId", "selfServiceCapZar", "dualApproval"] as const;

function approverError(orgId: string, value: unknown, field: string, allowNull: boolean): string | null {
  if (value === null && allowNull) return null;
  if (typeof value !== "string") return `${field} must be a user id${allowNull ? " or null" : ""}.`;
  const user = findOrgUser(orgId, value);
  if (!user) return `${field} is not a user of this organisation.`;
  if (user.deactivatedAt) return `${field} refers to a deactivated user.`;
  return null;
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const raw = await readObject(req);
  if (raw instanceof Response) return raw;
  const { updatedAt: _version, ...body } = raw;
  const extra = unknownKey(body, KEYS);
  if (extra) return badRequest(`Unknown field: ${extra}.`, extra);
  if (Object.keys(body).length === 0) return badRequest("Nothing to change.");

  return db.tx(() => {
    const current = approvalPolicyFor(admin.orgId);
    const version = checkSettingsVersion(raw, current?.updatedAt ?? null, () => view(approvalPolicyFor(admin.orgId)));
    if (!version.ok) return version.response;
    const note = version.deprecation ? { deprecation: version.deprecation } : {};
    const next: OrgApprovalPolicy = structuredClone(current ? summarisePolicy(current) : blankPolicy());

    for (const field of ["noManagerApproverId", "departmentHeadId", "financeApproverId"] as const) {
      if (body[field] === undefined) continue;
      const problem = approverError(admin.orgId, body[field], field, true);
      if (problem) return badRequest(problem, field);
      next[field] = body[field] as string | null;
    }
    if (body.departmentHeads !== undefined) {
      const heads = body.departmentHeads;
      if (!heads || typeof heads !== "object" || Array.isArray(heads)) return badRequest("departmentHeads must be an object of department → user id.", "departmentHeads");
      const entries = Object.entries(heads as Record<string, unknown>);
      if (entries.length > MAX_DEPARTMENTS) return badRequest(`departmentHeads may name at most ${MAX_DEPARTMENTS} departments.`, "departmentHeads");
      const replaced: Record<string, string> = {};
      for (const [department, headId] of entries) {
        if (!department.trim() || department.length > 100) return badRequest("departmentHeads keys must be department names of 1–100 characters.", "departmentHeads");
        const problem = approverError(admin.orgId, headId, `departmentHeads.${department}`, false);
        if (problem) return badRequest(problem, "departmentHeads");
        replaced[department] = headId as string;
      }
      next.departmentHeads = replaced;
    }
    if (body.selfServiceCapZar !== undefined) {
      const cap = body.selfServiceCapZar;
      if (typeof cap !== "number" || !Number.isFinite(cap) || cap < 0 || cap > MAX_CAP_ZAR) {
        return badRequest(`selfServiceCapZar must be a number from 0 to ${MAX_CAP_ZAR}.`, "selfServiceCapZar");
      }
      next.selfServiceCapZar = cap;
    }
    if (body.dualApproval !== undefined) {
      const dual = body.dualApproval as Record<string, unknown>;
      if (!dual || typeof dual !== "object" || Array.isArray(dual)) return badRequest("dualApproval must be an object.", "dualApproval");
      const extraDual = unknownKey(dual, ["minTotalZar", "minTravellers"]);
      if (extraDual) return badRequest(`Unknown field: dualApproval.${extraDual}.`, "dualApproval");
      if (dual.minTotalZar !== undefined) {
        const value = dual.minTotalZar;
        if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_CAP_ZAR)) {
          return badRequest(`dualApproval.minTotalZar must be null or a number above 0 and at most ${MAX_CAP_ZAR}.`, "dualApproval");
        }
        next.dualApproval.minTotalZar = value as number | null;
      }
      if (dual.minTravellers !== undefined) {
        const value = dual.minTravellers;
        if (value !== null && (!Number.isInteger(value) || (value as number) < 2 || (value as number) > 1000)) {
          return badRequest("dualApproval.minTravellers must be null or an integer from 2 to 1000.", "dualApproval");
        }
        next.dualApproval.minTravellers = value as number | null;
      }
    }

    const before = current ? summarisePolicy(current) : null;
    const after = summarisePolicy(next);
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of KEYS) {
      const from = before ? before[key] : null;
      if (JSON.stringify(from) !== JSON.stringify(after[key])) changes[key] = { from, to: after[key] };
    }
    if (Object.keys(changes).length === 0) return json({ ...view(current), changed: [], ...note });

    const org = db.state.organizations.find((candidate) => candidate.id === admin.orgId);
    if (!org) return json({ error: "organisation not found" }, 404);
    org.approvalPolicy = { ...after, updatedAt: nextUpdatedAt(current?.updatedAt), updatedBy: admin.id };
    auditAdmin(admin, "admin:approval-policy:update", "policy", org.id, { changes });
    return json({ ...view(org.approvalPolicy), changed: Object.keys(changes), ...note });
  });
}
