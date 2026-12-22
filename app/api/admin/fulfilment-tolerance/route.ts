/**
 * GET   /api/admin/fulfilment-tolerance → { tolerance { percent, zar, updatedAt, updatedBy, isDefault } }
 * PATCH /api/admin/fulfilment-tolerance { percent?, zar?, updatedAt? }
 *       → { tolerance, changed[] }; 409 settings_changed { current }.
 * How far a price the travel desk paid may exceed the approved one before
 * the approver decides it: an increase above either limit goes back to them.
 * Default 5 % or R 500. Administrators only; audited.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin } from "@/lib/auth/admin";
import { toleranceFor, updateTolerance } from "@/lib/org/fulfilment";
import { errorResponse } from "@/lib/org/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json({ tolerance: toleranceFor(admin.orgId) });
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  try {
    return json(await db.tx(() => updateTolerance(admin, body)));
  } catch (error) {
    const response = errorResponse(error);
    if (response) return response;
    throw error;
  }
}
