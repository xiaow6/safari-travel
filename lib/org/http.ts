/**
 * Request helpers for the pilot-operations routes (travel desk, who is
 * travelling, feedback): real sign-in only, JSON errors in one shape
 * { error, code?, field?, ...extra }.
 */
import type { User } from "../db/schema";
import { forbidden, requireActor } from "../auth/access";
import { getAuthMode } from "../server/config";
import { json } from "../auth/admin";
import { FulfilmentError } from "./fulfilment";

export { json };

/** The signed-in person, or the Response to send. These features need SAFIRI_AUTH_MODE=required. */
export function requireSignedIn(req: Request, feature: string): User | Response {
  if (getAuthMode() !== "required") return forbidden(`${feature} requires SAFIRI_AUTH_MODE=required.`);
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  if (!ctx.required) return forbidden(`${feature} requires SAFIRI_AUTH_MODE=required.`);
  return ctx.user;
}

export function errorResponse(error: unknown): Response | null {
  if (error instanceof FulfilmentError) {
    return json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.field ? { field: error.field } : {}), ...(error.extra ?? {}) }, error.status);
  }
  return null;
}
