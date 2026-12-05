/**
 * Lost-update protection for organisation settings documents.
 *
 * A PATCH/PUT sends `updatedAt` exactly as the client loaded it (null when
 * the document had never been saved). When it no longer matches, the
 * request is refused with 409 { code: "settings_changed", current } and
 * changes nothing; the client shows `current` and asks again. A request
 * without `updatedAt` is still accepted for now, and the response carries a
 * `deprecation` note. The same field and code are used for hotel caps and
 * restricted destinations (lib/policy).
 */
export const SETTINGS_CHANGED = "settings_changed";
export const VERSION_DEPRECATION =
  "Send updatedAt as loaded with GET (null when the settings had never been saved). Requests without it are accepted for now and will be refused in a later version.";

export type VersionCheck =
  | { ok: true; body: Record<string, unknown>; deprecation?: string }
  | { ok: false; response: Response };

/**
 * Takes `updatedAt` off the body and compares it with the stored value.
 * `current` builds the document returned with a 409. Call inside the same
 * db.tx as the write, so nothing can change in between.
 */
export function checkSettingsVersion(body: Record<string, unknown>, storedUpdatedAt: string | null | undefined, current: () => unknown): VersionCheck {
  const { updatedAt, ...rest } = body;
  if (updatedAt === undefined) return { ok: true, body: rest, deprecation: VERSION_DEPRECATION };
  if (updatedAt !== null && typeof updatedAt !== "string") {
    return { ok: false, response: Response.json({ error: "updatedAt must be the value loaded with GET, or null.", field: "updatedAt" }, { status: 400, headers: { "Cache-Control": "no-store" } }) };
  }
  if ((storedUpdatedAt ?? null) !== updatedAt) {
    return {
      ok: false,
      response: Response.json(
        { error: "These settings were changed by someone else after you loaded them. Review the current settings and try again.", code: SETTINGS_CHANGED, current: current() },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      ),
    };
  }
  return { ok: true, body: rest };
}

/** A save time strictly later than the previous one, so two saves in the same millisecond still differ. */
export function nextUpdatedAt(previous: string | null | undefined): string {
  const now = Date.now();
  const before = previous ? Date.parse(previous) : NaN;
  return new Date(Number.isFinite(before) && before >= now ? before + 1 : now).toISOString();
}
