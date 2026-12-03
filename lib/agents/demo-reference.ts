import { createHash } from "node:crypto";

/** Stable mock provider references, distinct from real ticket numbers.
 * Include the trip ID so separate records retain separate references;
 * repeating the same simulated operation on one trip is reproducible.
 */
export function demoReference(prefix: string, ...identity: Array<string | number>): string {
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 12).toUpperCase();
  return `${prefix}-${digest}`;
}
