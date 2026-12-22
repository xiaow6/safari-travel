/**
 * GET   /api/admin/fx-rates
 * PATCH /api/admin/fx-rates
 *   { updatedAt (as loaded; 409 settings_changed { current } when it no longer matches),
 *     set?: [{ currency, date: "YYYY-MM-DD", zarPerUnit, note? }],
 *     remove?: [{ currency, date }] }
 * The organisation's reference exchange rates: rand per one unit of a
 * foreign currency, per day, as the administrator enters them. Safiri
 * contacts no rate service. A foreign-currency receipt without a rand amount
 * uses the latest rate of its currency on or before its date (at most
 * lookbackDays earlier).
 * Both return { rates: [{ currency, date, zarPerUnit, note }] (newest first
 * per currency), latest: [{ currency, date, zarPerUnit }], lookbackDays,
 * source, updatedAt, updatedBy }; PATCH adds changed (count).
 * Administrators only, SAFIRI_AUTH_MODE=required only. Audited (admin:fx-rates:update).
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin } from "@/lib/auth/admin";
import { CURRENCIES } from "@/lib/expenses/entry";
import { ratesView, updateRates } from "@/lib/expenses/fx-rates";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json(ratesView(admin.orgId));
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  return db.tx(() => {
    const result = updateRates(admin, body, CURRENCIES);
    if ("response" in result) return result.response;
    return result.ok ? json(result.body) : json(result.body, result.status);
  });
}
