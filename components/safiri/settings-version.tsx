"use client";

/**
 * Saving an organisation setting that another administrator may have changed
 * meanwhile (Hotel caps, Destinations). The PUT carries the `updatedAt` the
 * page loaded; the server answers 409 `settings_changed` with the current
 * document when it no longer matches. Until every server has that check, the
 * page also reads the setting just before saving.
 *
 * SEND_VERSION: the Hotel caps and Destinations PUTs on this branch's base
 * still answer 400 "Unknown field: updatedAt", and that 400 shows as a console
 * resource error (which the browser tests treat as a failure). Until the server
 * accepts the field, the version is checked by the read before saving only;
 * set this to true when it does. A 400 on the field still falls back.
 */
const SEND_VERSION = false;

import { ApiError, apiJson } from "./demo-context";
import { Icon } from "./atoms";
import { formatDateTime } from "./admin-shared";

type Versioned = { updatedAt: string | null; updatedBy: string | null };

export class SettingsChangedError<T> extends Error {
  constructor(readonly current: T) {
    super("These settings were changed by someone else after you opened the page.");
    this.name = "SettingsChangedError";
  }
}

/** The current document from a 409 settings_changed body, whatever key it travels under. */
function currentFrom<T>(body: unknown): T | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  for (const key of ["current", "document", "settings"]) if (b[key] && typeof b[key] === "object") return b[key] as T;
  return "updatedAt" in b ? (b as T) : null;
}

export async function putVersioned<T extends Versioned>(url: string, body: Record<string, unknown>, loaded: string | null): Promise<T> {
  const fresh = await apiJson<T>(url);
  if ((fresh.updatedAt ?? null) !== (loaded ?? null)) throw new SettingsChangedError(fresh);
  const send = async (withVersion: boolean) => {
    const response = await fetch(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(withVersion ? { ...body, updatedAt: loaded } : body),
    });
    const data = await response.json().catch(() => null);
    return { response, data };
  };
  let { response, data } = await send(SEND_VERSION);
  if (SEND_VERSION && response.status === 400 && data?.field === "updatedAt") ({ response, data } = await send(false));
  if (response.status === 409 && data?.code === "settings_changed") {
    const current = currentFrom<T>(data);
    throw new SettingsChangedError(current ?? await apiJson<T>(url));
  }
  if (!response.ok) {
    if (response.status === 403) throw new ApiError(data?.error ?? "You don't have access to this.", 403);
    throw new ApiError(data?.error ?? `Request failed (${response.status}). Please try again.`, response.status, data?.code, data?.field);
  }
  return data as T;
}

/**
 * Shown instead of a save result when someone else saved first: who and when,
 * what is different in their version, and a way to load it. The admin's own
 * edits stay in the form until they reload.
 */
export function SettingsChangedPanel({ updatedAt, updatedBy, differences, onReload, testId }: {
  updatedAt: string | null; updatedBy: string | null; differences: string[]; onReload: () => void; testId: string;
}) {
  return (
    <div role="alert" className="login-alert settings-changed" data-testid={testId}>
      <Icon name="alert" size={14}/>
      <div>
        <strong>Not saved: someone else changed these settings{updatedBy ? ` (${updatedBy}` : ""}{updatedAt ? `${updatedBy ? ", " : " ("}${formatDateTime(updatedAt)})` : updatedBy ? ")" : ""} after you opened the page.</strong>
        {differences.length > 0 ? (
          <>
            <p>Their version differs from the one you started from:</p>
            <ul>{differences.map((d) => <li key={d}>{d}</li>)}</ul>
          </>
        ) : <p>Their saved version looks the same as the one you started from, but it is newer.</p>}
        <p>Load their version, then make your change again. Your edits on this page are not kept when you load it.</p>
        <button type="button" className="btn btn--secondary" onClick={onReload}>Load the current settings</button>
      </div>
    </div>
  );
}
