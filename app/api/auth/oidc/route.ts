/**
 * GET /api/auth/oidc → { enabled, label, startUrl }  For the sign-in page: whether to show
 * "Sign in with {label}". Nothing else about the configuration is public.
 */
import { ssoStatus } from "@/lib/auth/oidc";
import { getAuthMode } from "@/lib/server/config";

export const runtime = "nodejs";

export async function GET() {
  const status = ssoStatus();
  const enabled = getAuthMode() === "required" && status.enabled;
  return Response.json({ enabled, label: enabled && status.enabled ? status.config.label : null, startUrl: enabled ? "/api/auth/oidc/start" : null }, { headers: { "Cache-Control": "no-store" } });
}
