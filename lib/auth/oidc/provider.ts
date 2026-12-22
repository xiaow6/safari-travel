/**
 * Talking to the identity provider: discovery, signing keys and the code
 * exchange, through one replaceable fetch so tests run an in-process fake
 * issuer and nothing leaves the machine. ID tokens are checked here:
 * RS256 or ES256 only (never "none" or HMAC), the key from the provider's
 * published key set, issuer, audience (and azp when there are several),
 * expiry / not-before / issued-at with 5 minutes' leeway, and the nonce.
 */
import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import type { OidcConfig } from "./config";

export type OidcFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

let transport: OidcFetch | null = null;
/** Tests: an in-process issuer. null restores the real fetch. */
export function setOidcFetch(fake: OidcFetch | null) {
  transport = fake;
  discovery.clear();
  keys.clear();
}
const doFetch: OidcFetch = (url, init) => (transport ?? ((u, i) => fetch(u, { ...i, signal: AbortSignal.timeout(10_000), redirect: "error" })))(url, init);

export class OidcError extends Error {
  /** A code the sign-in page turns into words (lib/auth/oidc/flow.ts SIGN_IN_ERRORS). */
  constructor(readonly code: string, message: string) { super(message); }
}

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }
const DISCOVERY_TTL_MS = 60 * 60_000;
const discovery = new Map<string, { at: number; doc: Discovery }>();
const keys = new Map<string, { at: number; keys: JsonWebKey[] }>();

const httpsUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
};

export async function discover(config: OidcConfig): Promise<Discovery> {
  const cached = discovery.get(config.issuer);
  if (cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.doc;
  let doc: Record<string, unknown>;
  try {
    const response = await doFetch(`${config.issuer}/.well-known/openid-configuration`);
    if (response.status !== 200) throw new Error(String(response.status));
    doc = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new OidcError("provider_unavailable", "The sign-in provider could not be reached.");
  }
  if (typeof doc.issuer !== "string" || doc.issuer.replace(/\/+$/, "") !== config.issuer) throw new OidcError("provider_misconfigured", "The provider's discovery document names a different issuer.");
  for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    if (!httpsUrl(doc[key])) throw new OidcError("provider_misconfigured", `The provider's ${key} is not an https address.`);
  }
  const value = { issuer: doc.issuer as string, authorization_endpoint: doc.authorization_endpoint as string, token_endpoint: doc.token_endpoint as string, jwks_uri: doc.jwks_uri as string };
  discovery.set(config.issuer, { at: Date.now(), doc: value });
  return value;
}

async function signingKeys(uri: string, refresh: boolean): Promise<JsonWebKey[]> {
  const cached = keys.get(uri);
  if (cached && !(refresh && Date.now() - cached.at > 60_000) && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.keys;
  try {
    const response = await doFetch(uri);
    if (response.status !== 200) throw new Error(String(response.status));
    const body = (await response.json()) as { keys?: unknown };
    const list = Array.isArray(body.keys) ? (body.keys as JsonWebKey[]) : [];
    keys.set(uri, { at: Date.now(), keys: list });
    return list;
  } catch {
    throw new OidcError("provider_unavailable", "The provider's signing keys could not be read.");
  }
}

/** Exchanges the authorisation code for tokens (client_secret_post, PKCE). Returns the raw ID token. */
export async function exchangeCode(config: OidcConfig, code: string, verifier: string): Promise<string> {
  const doc = await discover(config);
  const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: config.redirectUri, client_id: config.clientId, client_secret: config.clientSecret, code_verifier: verifier }).toString();
  let result: Record<string, unknown>;
  let status: number;
  try {
    const response = await doFetch(doc.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body });
    status = response.status;
    result = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new OidcError("provider_unavailable", "The sign-in provider could not be reached.");
  }
  if (status !== 200 || typeof result.id_token !== "string") throw new OidcError("provider_refused", "The sign-in provider did not accept the sign-in.");
  return result.id_token;
}

const b64json = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
export const LEEWAY_S = 300;

/** Verifies an ID token and returns its claims. */
export async function verifyIdToken(config: OidcConfig, token: string, nonce: string, nowMs = Date.now()): Promise<Record<string, unknown>> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OidcError("invalid_token", "The sign-in token is malformed.");
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try { header = b64json(parts[0]); claims = b64json(parts[1]); } catch { throw new OidcError("invalid_token", "The sign-in token is malformed."); }
  const alg = header.alg;
  if (alg !== "RS256" && alg !== "ES256") throw new OidcError("invalid_token", "The sign-in token uses an algorithm Safiri does not accept.");
  const doc = await discover(config);
  const pick = (list: JsonWebKey[]) => list.filter((key) => (header.kid === undefined || key.kid === header.kid) && (key.use === undefined || key.use === "sig") && key.kty === (alg === "RS256" ? "RSA" : "EC"));
  let candidates = pick(await signingKeys(doc.jwks_uri, false));
  if (!candidates.length) candidates = pick(await signingKeys(doc.jwks_uri, true));
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  const valid = candidates.some((jwk) => {
    try {
      const key = createPublicKey({ key: jwk, format: "jwk" });
      return verify("sha256", data, alg === "ES256" ? { key, dsaEncoding: "ieee-p1363" } : key, signature);
    } catch { return false; }
  });
  if (!valid) throw new OidcError("invalid_token", "The sign-in token's signature is not valid.");
  const now = Math.floor(nowMs / 1000);
  if (typeof claims.iss !== "string" || claims.iss.replace(/\/+$/, "") !== config.issuer) throw new OidcError("invalid_token", "The sign-in token comes from another issuer.");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(config.clientId)) throw new OidcError("invalid_token", "The sign-in token is for another application.");
  if (audience.length > 1 && claims.azp !== config.clientId) throw new OidcError("invalid_token", "The sign-in token is for another application.");
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < now) throw new OidcError("invalid_token", "The sign-in token has expired.");
  if (typeof claims.iat !== "number" || claims.iat - LEEWAY_S > now) throw new OidcError("invalid_token", "The sign-in token is not valid yet.");
  if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_S > now) throw new OidcError("invalid_token", "The sign-in token is not valid yet.");
  if (claims.nonce !== nonce) throw new OidcError("invalid_token", "The sign-in token does not belong to this sign-in.");
  return claims;
}

/** The provider's authorisation address for one sign-in. */
export async function authorizationUrl(config: OidcConfig, params: { state: string; nonce: string; challenge: string; loginHint?: string }): Promise<string> {
  const doc = await discover(config);
  const url = new URL(doc.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", params.state);
  url.searchParams.set("nonce", params.nonce);
  url.searchParams.set("code_challenge", params.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  if (config.provider === "google" && config.allowedDomains.length === 1) url.searchParams.set("hd", config.allowedDomains[0]);
  if (params.loginHint) url.searchParams.set("login_hint", params.loginHint);
  return url.toString();
}
