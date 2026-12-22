/**
 * GET   /api/admin/sign-in → { settings: { sso { enabled, label, issuer, provider, allowedDomains, redirectUri, problem },
 *                                          passwordSignIn: "allowed"|"administrators"|"off", updatedAt, updatedBy } }
 * PATCH /api/admin/sign-in { passwordSignIn, updatedAt? } → { settings, changed[] };
 *       409 settings_changed { current }; 409 sso_not_configured when restricting without single sign-on.
 * Single sign-on itself is configured by environment variables (lib/auth/oidc/config.ts);
 * the secret is never returned. Administrators only; audited as admin:sign-in:update.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { json, readObject, requireAdmin } from "@/lib/auth/admin";
import { signInSettingsView, SignInSettingsError, updateSignInSettings } from "@/lib/auth/oidc/policy";

export const runtime = "nodejs";

export async function GET(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  return json({ settings: signInSettingsView(admin.orgId) });
}

export async function PATCH(req: Request) {
  ensureBooted();
  const admin = requireAdmin(req);
  if (admin instanceof Response) return admin;
  const body = await readObject(req);
  if (body instanceof Response) return body;
  try {
    return json(await db.tx(() => updateSignInSettings(admin, body)));
  } catch (error) {
    if (error instanceof SignInSettingsError) return json({ error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.field ? { field: error.field } : {}), ...(error.extra ?? {}) }, error.status);
    throw error;
  }
}
