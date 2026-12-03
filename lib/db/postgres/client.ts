/**
 * The small SQL surface the Postgres backend and migration runner need. The
 * application uses the `pg` driver; the tests can also plug in an embedded
 * Postgres (PGlite) through the same interface.
 */

import type { Client as PgClient, ClientConfig } from "pg";

export interface SqlClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>;
  /** Run a script that may contain several statements (migrations). */
  exec(text: string): Promise<void>;
  /** Close the session. Session-level advisory locks are released with it. */
  end(): Promise<void>;
  /** Set when the session was lost; every later write must fail. */
  readonly broken?: Error | null;
}

/** Errors that stop the application from starting; the message is safe to print. */
export class StoreStartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreStartupError";
  }
}

/**
 * Remove a connection string, its password and anything that looks like a
 * postgres URL from a message before it is logged or thrown.
 */
export function redact(message: string, url?: string): string {
  let out = message;
  if (url) {
    out = out.split(url).join("[DATABASE_URL]");
    try {
      const parsed = new URL(url);
      for (const secret of [parsed.password, safeDecode(parsed.password)]) {
        if (secret && secret.length >= 3) out = out.split(secret).join("[redacted]");
      }
    } catch {
      // An unparsable URL is rejected by configuration before we get here.
    }
  }
  return out.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, "[DATABASE_URL]");
}

function safeDecode(value: string) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/** Driver errors carry codes and messages, never the URL; still redact defensively. */
export function describeDriverError(error: unknown, url?: string): string {
  const e = error as { code?: unknown; message?: unknown };
  const code = typeof e?.code === "string" ? ` (${e.code})` : "";
  const message = typeof e?.message === "string" ? e.message : String(error);
  return redact(`${message}${code}`, url);
}

/**
 * Open one `pg` session for the whole process: the store serializes its
 * writes, so one connection is enough and it also holds the advisory lock.
 */
export async function connectPg(url: string, options: Partial<ClientConfig> = {}): Promise<SqlClient> {
  const { Client } = await import("pg");
  const client: PgClient = new Client({
    connectionString: url,
    application_name: "safiri-ai",
    connectionTimeoutMillis: 10_000,
    ...options,
  });
  let broken: Error | null = null;
  client.on("error", (error) => {
    broken = new Error(`Postgres connection lost: ${describeDriverError(error, url)}`);
    console.error(`[safiri] ${broken.message}. Writes are refused until the application is restarted.`);
  });
  try {
    await client.connect();
  } catch (error) {
    await client.end().catch(() => {});
    throw new StoreStartupError(`Cannot connect to Postgres at DATABASE_URL: ${describeDriverError(error, url)}`);
  }
  return {
    get broken() { return broken; },
    async query<R extends Record<string, unknown>>(text: string, params?: unknown[]) {
      if (broken) throw broken;
      try {
        const result = await client.query(text, params as unknown[] | undefined);
        return { rows: result.rows as R[] };
      } catch (error) {
        throw rewrap(error, url);
      }
    },
    async exec(text: string) {
      if (broken) throw broken;
      try {
        await client.query(text);
      } catch (error) {
        throw rewrap(error, url);
      }
    },
    async end() {
      await client.end().catch(() => {});
    },
  };
}

function rewrap(error: unknown, url: string): Error {
  const wrapped = new Error(describeDriverError(error, url));
  const code = (error as { code?: unknown })?.code;
  if (typeof code === "string") Object.assign(wrapped, { code });
  return wrapped;
}
