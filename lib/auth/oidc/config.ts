/**
 * Single sign-on by OpenID Connect (round 11, X3): configuration.
 *
 * One identity provider per deployment, set by environment variables, for
 * example Google Workspace or Microsoft Entra ID:
 *
 *   SAFIRI_OIDC_ISSUER           https://accounts.google.com
 *                                https://login.microsoftonline.com/<tenant id>/v2.0
 *                                (a tenant-specific issuer; "common"/"organizations" are refused)
 *   SAFIRI_OIDC_CLIENT_ID        the application (client) id registered with the provider
 *   SAFIRI_OIDC_CLIENT_SECRET    its client secret (never logged, never returned)
 *   SAFIRI_OIDC_ALLOWED_DOMAINS  comma list of e-mail domains that may sign in, e.g. "example.co.za"
 *   SAFIRI_OIDC_LABEL            optional button text: "Google", "Microsoft" (default from the issuer)
 *   SAFIRI_OIDC_REDIRECT_URI     optional; default SAFIRI_PUBLIC_URL + /api/auth/oidc/callback,
 *                                which must be registered with the provider exactly
 *
 * None of the first four set: single sign-on is off. Some but not all, or an
 * invalid value: it is off and `ssoStatus()` says why (the admin page shows
 * it), so a typo cannot open sign-in to the wrong people.
 */
import { getPublicUrl } from "../../server/config";

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  allowedDomains: string[];
  label: string;
  redirectUri: string;
  /** Which provider the issuer belongs to; selects how a verified e-mail is recognised (./claims.ts). */
  provider: "google" | "microsoft" | "other";
}

export type OidcStatus =
  | { enabled: true; config: OidcConfig }
  | { enabled: false; configured: false }
  | { enabled: false; configured: true; problem: string };

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function ssoStatus(env: NodeJS.ProcessEnv = process.env): OidcStatus {
  const raw = {
    issuer: env.SAFIRI_OIDC_ISSUER?.trim() ?? "",
    clientId: env.SAFIRI_OIDC_CLIENT_ID?.trim() ?? "",
    clientSecret: env.SAFIRI_OIDC_CLIENT_SECRET ?? "",
    domains: env.SAFIRI_OIDC_ALLOWED_DOMAINS?.trim() ?? "",
  };
  if (!raw.issuer && !raw.clientId && !raw.clientSecret && !raw.domains) return { enabled: false, configured: false };
  const fail = (problem: string): OidcStatus => ({ enabled: false, configured: true, problem });
  const missing = (["SAFIRI_OIDC_ISSUER", "SAFIRI_OIDC_CLIENT_ID", "SAFIRI_OIDC_CLIENT_SECRET", "SAFIRI_OIDC_ALLOWED_DOMAINS"] as const)
    .filter((_, index) => ![raw.issuer, raw.clientId, raw.clientSecret, raw.domains][index]);
  if (missing.length) return fail(`Single sign-on is partly configured: set ${missing.join(", ")}.`);
  let issuer: URL;
  try { issuer = new URL(raw.issuer); } catch { return fail("SAFIRI_OIDC_ISSUER must be the provider's https issuer URL."); }
  if (issuer.protocol !== "https:" || issuer.search || issuer.hash || issuer.username) return fail("SAFIRI_OIDC_ISSUER must be the provider's https issuer URL, without query or credentials.");
  const issuerText = raw.issuer.replace(/\/+$/, "");
  const microsoft = issuer.hostname === "login.microsoftonline.com";
  if (microsoft && /\/(common|organizations|consumers)(\/|$)/i.test(issuer.pathname)) return fail("Use the tenant-specific Microsoft issuer (https://login.microsoftonline.com/<tenant id>/v2.0), not common, organizations or consumers.");
  const allowedDomains = raw.domains.split(",").map((domain) => domain.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  if (!allowedDomains.length || allowedDomains.some((domain) => !DOMAIN.test(domain))) return fail("SAFIRI_OIDC_ALLOWED_DOMAINS must list e-mail domains such as example.co.za.");
  let redirectUri = env.SAFIRI_OIDC_REDIRECT_URI?.trim() ?? "";
  if (!redirectUri) {
    let base: string | null = null;
    try { base = getPublicUrl(); } catch { base = null; }
    if (!base) return fail("Set SAFIRI_PUBLIC_URL (or SAFIRI_OIDC_REDIRECT_URI) so the provider can send people back.");
    redirectUri = `${base}/api/auth/oidc/callback`;
  }
  try {
    const parsed = new URL(redirectUri);
    const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if ((parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) || parsed.search || parsed.hash) throw new Error();
  } catch {
    return fail("The redirect address must be https (http only for localhost), without query.");
  }
  const provider = issuer.hostname === "accounts.google.com" ? "google" : microsoft ? "microsoft" : "other";
  const label = env.SAFIRI_OIDC_LABEL?.trim() || (provider === "google" ? "Google" : provider === "microsoft" ? "Microsoft" : issuer.hostname);
  return { enabled: true, config: { issuer: issuerText, clientId: raw.clientId, clientSecret: raw.clientSecret, allowedDomains, label: label.slice(0, 40), redirectUri, provider } };
}

/** What may be shown about the configuration (no secret). */
export function ssoPublicView(status: OidcStatus = ssoStatus()) {
  if (status.enabled) return { enabled: true, label: status.config.label, issuer: status.config.issuer, provider: status.config.provider, allowedDomains: status.config.allowedDomains, redirectUri: status.config.redirectUri, problem: null };
  return { enabled: false, label: null, issuer: null, provider: null, allowedDomains: [], redirectUri: null, problem: status.configured ? status.problem : null };
}
