/** Public-safe runtime metadata. Credentials stay on the server. */
export function getRuntimeMode(): { mode: "demo" | "live"; liveConfigured: boolean } {
  return {
    mode: process.env.SAFIRI_AI_MODE === "live" ? "live" : "demo",
    liveConfigured: Boolean(process.env.ZHIPU_API_KEY?.trim()),
  };
}

/** Fixed business calendar for repeatable presentations; audit clocks stay real. */
export function getDemoDate(): string {
  const value = process.env.SAFIRI_DEMO_DATE ?? "2026-09-15";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("SAFIRI_DEMO_DATE must be a valid date in YYYY-MM-DD format.");
  }
  const date = new Date(`${value}T09:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("SAFIRI_DEMO_DATE must be a valid date in YYYY-MM-DD format.");
  }
  return value;
}

export function getDemoNow(): Date {
  return new Date(`${getDemoDate()}T09:00:00.000Z`);
}

export function getDemoVatBatch(): string {
  const date = getDemoNow();
  return `Q${Math.floor(date.getUTCMonth() / 3) + 1}-${date.getUTCFullYear()}`;
}

export type AuthMode = "demo" | "required";

/**
 * Authentication switch. `demo` (default) keeps the presentation behaviour:
 * the client names its acting demo role. `required` makes every business
 * route take the actor from a server-side session. Anything else is a
 * configuration error rather than a silent fallback to the weaker mode.
 */
export function getAuthMode(): AuthMode {
  const value = process.env.SAFIRI_AUTH_MODE?.trim();
  if (value === undefined || value === "" || value === "demo") return "demo";
  if (value === "required") return "required";
  throw new Error('SAFIRI_AUTH_MODE must be "demo" or "required".');
}

export type PersistenceConfig =
  | { kind: "postgres"; url: string }
  | { kind: "file"; path: string }
  | { kind: "memory" }
  /** Nothing configured: bootstrap picks the default file or test memory. */
  | { kind: "default" };

/**
 * Where the store persists. DATABASE_URL selects Postgres; SAFIRI_DATA_FILE
 * selects a JSON file (or ":memory:"). Setting both is a configuration error
 * rather than a guess. Error messages never contain the connection string.
 * Kept free of Node imports: proxy.ts also loads this module.
 */
export function getPersistenceConfig(): PersistenceConfig {
  const rawUrl = process.env.DATABASE_URL;
  const rawFile = process.env.SAFIRI_DATA_FILE;
  const urlSet = rawUrl !== undefined && rawUrl !== "";
  const fileSet = rawFile !== undefined && rawFile.trim() !== "";
  if (urlSet && fileSet) {
    throw new Error(
      "Both DATABASE_URL and SAFIRI_DATA_FILE are set. Choose one store: unset SAFIRI_DATA_FILE to use Postgres, or unset DATABASE_URL to use the JSON file.",
    );
  }
  if (urlSet) {
    const value = rawUrl.trim();
    let parsed: URL | null = null;
    try { parsed = new URL(value); } catch { parsed = null; }
    if (!parsed || value !== rawUrl || !["postgres:", "postgresql:"].includes(parsed.protocol) || !parsed.hostname) {
      throw new Error(
        "DATABASE_URL is not a valid postgres:// or postgresql:// connection URL with a host (value not shown).",
      );
    }
    if (parsed.pathname === "" || parsed.pathname === "/") {
      throw new Error("DATABASE_URL must name a database, e.g. postgres://user@host:5432/safiri (value not shown).");
    }
    return { kind: "postgres", url: value };
  }
  if (fileSet) {
    const value = rawFile.trim();
    // Blank values fell back to the default before; keep that behaviour.
    if (!value) return { kind: "default" };
    return value === ":memory:" ? { kind: "memory" } : { kind: "file", path: value };
  }
  return { kind: "default" };
}

/**
 * Site address used for links in e-mails. Unset → e-mails carry no links
 * (never a guessed host). Must be an absolute http(s) URL without query or
 * fragment; a trailing slash is dropped.
 */
export function getPublicUrl(): string | null {
  const raw = process.env.SAFIRI_PUBLIC_URL;
  if (raw === undefined || raw.trim() === "") return null;
  let parsed: URL | null = null;
  try { parsed = new URL(raw.trim()); } catch { parsed = null; }
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new Error("SAFIRI_PUBLIC_URL must be an absolute http(s) URL without credentials, query or fragment, e.g. https://safiri.example.com");
  }
  return parsed.toString().replace(/\/+$/, "");
}

export type NotifyTransportConfig =
  | { kind: "log" }
  | {
      kind: "smtp";
      host: string;
      port: number;
      /** smtps:// — TLS from the first byte. */
      secure: boolean;
      /** smtp:// — STARTTLS required unless SMTP_TLS=none. */
      requireTls: boolean;
      user?: string;
      password?: string;
      from: string;
    };

export interface NotifyConfig {
  transport: NotifyTransportConfig;
  /** Lower-cased addresses and "@domain" entries; null = everyone. */
  allowlist: string[] | null;
  maxAttempts: number;
}

const EMAIL = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[^\s@<>()",;]+$/;

/**
 * E-mail delivery. SMTP_URL selects SMTP; without it nothing is sent over the
 * network (the "log" transport records what would have been sent). This holds
 * in demo mode too: only an explicit SMTP_URL ever sends mail. Errors never
 * contain the password.
 *
 *   SMTP_URL       smtp://user@host:587 (STARTTLS) or smtps://user@host:465
 *   SMTP_PASSWORD  preferred over a password inside SMTP_URL
 *   SMTP_FROM      required with SMTP_URL: "Safiri <noreply@example.com>"
 *   SMTP_TLS       "required" (default for smtp://) or "none" (local dev mailbox only)
 *   SAFIRI_NOTIFY_ALLOWLIST     comma list of addresses / @domains; others are suppressed
 *   SAFIRI_NOTIFY_MAX_ATTEMPTS  1–20, default 8
 */
export function getNotifyConfig(): NotifyConfig {
  const allowRaw = process.env.SAFIRI_NOTIFY_ALLOWLIST;
  let allowlist: string[] | null = null;
  if (allowRaw !== undefined && allowRaw.trim() !== "") {
    allowlist = allowRaw.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
    for (const item of allowlist) {
      if (!(EMAIL.test(item) || /^@[^\s@]+\.[^\s@]+$/.test(item))) {
        throw new Error("SAFIRI_NOTIFY_ALLOWLIST entries must be e-mail addresses or @domain.");
      }
    }
  }
  const attemptsRaw = process.env.SAFIRI_NOTIFY_MAX_ATTEMPTS;
  let maxAttempts = 8;
  if (attemptsRaw !== undefined && attemptsRaw.trim() !== "") {
    if (!/^\d+$/.test(attemptsRaw.trim()) || Number(attemptsRaw) < 1 || Number(attemptsRaw) > 20) {
      throw new Error("SAFIRI_NOTIFY_MAX_ATTEMPTS must be a whole number from 1 to 20.");
    }
    maxAttempts = Number(attemptsRaw);
  }

  const url = process.env.SMTP_URL;
  if (url === undefined || url.trim() === "") {
    for (const name of ["SMTP_PASSWORD", "SMTP_FROM", "SMTP_TLS"]) {
      if (process.env[name]?.trim()) throw new Error(`${name} is set but SMTP_URL is not. Set SMTP_URL, or remove ${name}.`);
    }
    return { transport: { kind: "log" }, allowlist, maxAttempts };
  }
  let parsed: URL | null = null;
  try { parsed = new URL(url.trim()); } catch { parsed = null; }
  if (!parsed || !["smtp:", "smtps:"].includes(parsed.protocol) || !parsed.hostname || (parsed.pathname && parsed.pathname !== "/") || parsed.search || parsed.hash) {
    throw new Error("SMTP_URL must look like smtp://user@host:587 or smtps://user@host:465 (value not shown).");
  }
  const secure = parsed.protocol === "smtps:";
  const port = parsed.port ? Number(parsed.port) : secure ? 465 : 587;
  const tls = process.env.SMTP_TLS?.trim() || "required";
  if (!["required", "none"].includes(tls)) throw new Error('SMTP_TLS must be "required" or "none".');
  if (secure && tls === "none") throw new Error("SMTP_TLS=none contradicts smtps:// (value not shown).");
  const urlPassword = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  const envPassword = process.env.SMTP_PASSWORD;
  if (urlPassword && envPassword) throw new Error("Give the SMTP password either in SMTP_URL or in SMTP_PASSWORD, not both.");
  const user = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  const password = envPassword || urlPassword;
  if (password && !user) throw new Error("An SMTP password needs a user name in SMTP_URL (value not shown).");
  const from = process.env.SMTP_FROM?.trim();
  const fromAddress = from ? (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from) : "";
  if (!from || !EMAIL.test(fromAddress) || /[\r\n]/.test(from)) {
    throw new Error('SMTP_FROM is required with SMTP_URL, e.g. "Safiri <noreply@example.com>".');
  }
  return {
    transport: { kind: "smtp", host: parsed.hostname, port, secure, requireTls: !secure && tls === "required", user, password, from },
    allowlist,
    maxAttempts,
  };
}
