/**
 * Lost-update protection for organisation settings saved as a whole
 * document (hotel caps, restricted destinations, profile requirement).
 *
 * The client sends back the `updatedAt` it loaded (null when the setting was
 * not configured). When the stored document has changed since, the save is
 * refused with 409 { code: "settings_changed", current } so the page can show
 * what the other administrator saved. A request without `updatedAt` is still
 * accepted for now and the response carries `deprecation`; such saves will
 * be refused once the pages send it.
 */
export const SETTINGS_VERSION_DEPRECATION =
  "Send the updatedAt you loaded with every save (null when nothing was configured). Saves without it are accepted for now and will be refused in a later version.";

export type ExpectedVersion = { present: true; updatedAt: string | null } | { present: false };

/** Split `updatedAt` from the body; the rest goes to the setting's own parser. */
export function takeExpectedVersion(body: Record<string, unknown>): { rest: Record<string, unknown>; expected: ExpectedVersion } | { error: string } {
  const { updatedAt, ...rest } = body;
  if (!("updatedAt" in body)) return { rest, expected: { present: false } };
  if (updatedAt !== null && (typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt)))) {
    return { error: "updatedAt must be the ISO timestamp you loaded, or null." };
  }
  return { rest, expected: { present: true, updatedAt: updatedAt as string | null } };
}

/** True when the stored document is no longer the one the client loaded. */
export function versionConflict(currentUpdatedAt: string | null | undefined, expected: ExpectedVersion): boolean {
  return expected.present && (currentUpdatedAt ?? null) !== expected.updatedAt;
}

export function settingsChangedBody(current: unknown) {
  return {
    error: "Another administrator saved this setting after you loaded it. Review their version and save again.",
    code: "settings_changed",
    current,
  };
}

/**
 * A new updatedAt that is always later than the previous one, so two saves in
 * the same millisecond still get different versions.
 */
export function nextVersion(previous: string | null | undefined): string {
  const now = Date.now();
  const last = previous ? Date.parse(previous) : NaN;
  return new Date(Number.isFinite(last) && last >= now ? last + 1 : now).toISOString();
}
