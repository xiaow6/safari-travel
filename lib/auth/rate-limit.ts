/**
 * Basic fixed-window limiter for failed sign-ins. In-memory: it protects a
 * single application process and resets on restart.
 */
const WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_ACCOUNT = 5;
export const MAX_FAILURES_PER_CLIENT = 30;

interface Bucket { count: number; resetAt: number }
const globalLimiter = globalThis as typeof globalThis & { safiriLoginFailures?: Map<string, Bucket> };
const buckets = globalLimiter.safiriLoginFailures ??= new Map<string, Bucket>();

function live(key: string, now: number): Bucket | undefined {
  const bucket = buckets.get(key);
  if (bucket && bucket.resetAt <= now) {
    buckets.delete(key);
    return undefined;
  }
  return bucket;
}

/**
 * The client address used for the per-client limit.
 *
 * X-Forwarded-For is a list the client can start itself; each proxy appends
 * the address it received the request from. Next's own server only fills the
 * header from the socket when it is absent. So the leftmost entry is
 * whatever the client wrote and must not be the key (a new value per attempt
 * would skip the limit). The trustworthy entry is the one written by the
 * outermost proxy we run: counted from the right, SAFIRI_TRUSTED_PROXY_HOPS
 * (default 1: one reverse proxy in front of the app; 2 for a CDN in front of
 * that proxy). Without a proxy a client controls the whole header and the
 * per-account limit is the protection that still holds.
 */
export function trustedProxyHops(): number {
  const raw = process.env.SAFIRI_TRUSTED_PROXY_HOPS;
  if (raw === undefined || raw.trim() === "") return 1;
  if (!/^\d+$/.test(raw.trim()) || Number(raw) < 1 || Number(raw) > 10) {
    throw new Error("SAFIRI_TRUSTED_PROXY_HOPS must be a whole number from 1 to 10 (proxies in front of the app).");
  }
  return Number(raw);
}

export function clientKeyFor(req: Request): string {
  const forwarded = (req.headers.get("x-forwarded-for") ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  if (forwarded.length) {
    const entry = forwarded[Math.max(0, forwarded.length - trustedProxyHops())];
    return entry.slice(0, 64);
  }
  return req.headers.get("x-real-ip")?.trim().slice(0, 64) || "local";
}

export function loginKeys(email: string, client: string) {
  return { account: `acct:${email}`, client: `ip:${client}` };
}

/** Returns seconds to wait when blocked, otherwise 0. */
export function loginBlockedFor(keys: { account: string; client: string }, now = Date.now()): number {
  const account = live(keys.account, now);
  const client = live(keys.client, now);
  const blocked = [
    account && account.count >= MAX_FAILURES_PER_ACCOUNT ? account : undefined,
    client && client.count >= MAX_FAILURES_PER_CLIENT ? client : undefined,
  ].filter((bucket): bucket is Bucket => Boolean(bucket));
  if (blocked.length === 0) return 0;
  return Math.max(1, Math.ceil((Math.max(...blocked.map((bucket) => bucket.resetAt)) - now) / 1000));
}

export function recordLoginFailure(keys: { account: string; client: string }, now = Date.now()) {
  for (const key of [keys.account, keys.client]) {
    const bucket = live(key, now);
    if (bucket) bucket.count += 1;
    else buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
  }
  if (buckets.size > 10_000) {
    for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export function clearAccountFailures(keys: { account: string }) {
  buckets.delete(keys.account);
}

/** Test helper. */
export function resetLoginLimiter() {
  buckets.clear();
}
