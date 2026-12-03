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
