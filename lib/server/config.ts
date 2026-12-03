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
