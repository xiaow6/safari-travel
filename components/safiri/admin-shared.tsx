"use client";

/**
 * Shared pieces of the administration pages: the user shape the admin API
 * returns, a small name cache for ids, and a searchable person picker.
 * Everything talks to /api/admin/* only (SAFIRI_AUTH_MODE=required, admins).
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { Role } from "@/lib/db/schema";
import { Avatar, Icon, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { roleLabel } from "./auth-context";

/** Mirrors adminUserView in lib/auth/admin.ts. */
export type AdminUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  tier: number;
  department: string;
  costCentreId: string;
  managerId: string | null;
  status: "active" | "deactivated";
  deactivatedAt: string | null;
  hasPassword: boolean;
  pendingInvite: boolean;
  /** Round 9 (O1): the person's own base city (IATA code), and the one that applies. */
  baseCity?: string | null;
  baseCityName?: string | null;
  effectiveBaseCity?: string | null;
  effectiveBaseCityName?: string | null;
  effectiveBaseCitySource?: "person" | "organisation" | null;
  /** Round 10 (G1): may issue tickets as the travel desk. */
  travelDesk?: boolean;
};

/** "Johannesburg", "Johannesburg (organisation default)" or null. */
export function baseCityText(user: Pick<AdminUser, "baseCity" | "baseCityName" | "effectiveBaseCity" | "effectiveBaseCityName" | "effectiveBaseCitySource">) {
  const name = user.effectiveBaseCityName ?? user.baseCityName ?? user.effectiveBaseCity ?? user.baseCity ?? null;
  if (!name) return null;
  return user.effectiveBaseCitySource === "organisation" ? `${name} (organisation default)` : name;
}

export type UserPage = { users: AdminUser[]; page: number; pageSize: number; total: number };

export const ROLES: Role[] = ["employee", "manager", "director", "executive", "travel_manager", "finance", "admin"];

export const fullName = (user: Pick<AdminUser, "firstName" | "lastName">) => `${user.firstName} ${user.lastName}`;

export const formatDateTime = (iso: string | null | undefined) => {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" });
};

// ── Name cache ───────────────────────────────────────────────────────────
// Ids appear in many places (managers, approvers); look each up once.
const cache = new Map<string, AdminUser | null>();
const inflight = new Map<string, Promise<AdminUser | null>>();

export function rememberUsers(users: AdminUser[]) {
  for (const user of users) cache.set(user.id, user);
}

function loadUser(id: string): Promise<AdminUser | null> {
  if (cache.has(id)) return Promise.resolve(cache.get(id) ?? null);
  let request = inflight.get(id);
  if (!request) {
    request = apiJson<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(id)}`)
      .then((body) => { cache.set(id, body.user); return body.user; })
      .catch(() => { cache.set(id, null); return null; })
      .finally(() => inflight.delete(id));
    inflight.set(id, request);
  }
  return request;
}

/** People for the given ids: AdminUser, null when not found, undefined while loading. */
export function useUsersById(ids: Array<string | null | undefined>) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id && id !== "SYSTEM"))].sort();
  const key = wanted.join("|");
  const [, bump] = useState(0);
  useEffect(() => {
    let dead = false;
    const missing = key ? key.split("|").filter((id) => !cache.has(id)) : [];
    if (missing.length === 0) return;
    Promise.all(missing.map(loadUser)).then(() => { if (!dead) bump((n) => n + 1); });
    return () => { dead = true; };
  }, [key]);
  return (id: string | null | undefined): AdminUser | null | undefined => (id ? (cache.has(id) ? cache.get(id) : undefined) : null);
}

// ── Person picker ────────────────────────────────────────────────────────

export function PersonPicker({
  label,
  value,
  person,
  onChange,
  allowClear = false,
  clearLabel = "No one",
  excludeId,
  disabled,
  testId,
}: {
  label: string;
  value: string | null;
  /** The selected person, if known (from useUsersById). */
  person: AdminUser | null | undefined;
  onChange: (user: AdminUser | null) => void;
  allowClear?: boolean;
  clearLabel?: string;
  excludeId?: string;
  disabled?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AdminUser[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    let dead = false;
    setLoading(true);
    setFailed(null);
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ status: "active", pageSize: "8" });
      if (query.trim()) params.set("q", query.trim().slice(0, 100));
      apiJson<UserPage>(`/api/admin/users?${params}`)
        .then((body) => {
          if (dead) return;
          rememberUsers(body.users);
          setResults(body.users.filter((user) => user.id !== excludeId));
          setActive(0);
        })
        .catch((e) => { if (!dead) setFailed(e instanceof Error ? e.message : "Search failed."); })
        .finally(() => { if (!dead) setLoading(false); });
    }, 200);
    return () => { dead = true; window.clearTimeout(timer); };
  }, [open, query, excludeId]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const options: Array<AdminUser | null> = [...(allowClear ? [null] : []), ...(results ?? [])];

  const choose = (user: AdminUser | null) => {
    onChange(user);
    setOpen(false);
    setQuery("");
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((i) => Math.min(options.length - 1, i + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (event.key === "Enter") { event.preventDefault(); if (options[active] !== undefined) choose(options[active]); }
    else if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
  };

  const shown = value ? person : null;
  return (
    <div className="person-picker" ref={rootRef} data-testid={testId}>
      {!open ? (
        <button
          type="button"
          className="input person-picker-button"
          aria-label={`${label}: ${value ? (shown ? fullName(shown) : value) : clearLabel}. Change`}
          disabled={disabled}
          onClick={() => { setOpen(true); window.setTimeout(() => inputRef.current?.focus(), 0); }}
        >
          {value ? (
            shown ? (
              <>
                <Avatar name={fullName(shown)} size={22}/>
                <span className="person-picker-name">{fullName(shown)}</span>
                <span className="person-picker-sub">{roleLabel(shown.role)} · {shown.department}</span>
                {shown.status === "deactivated" && <span className="admin-status admin-status--off">Deactivated</span>}
              </>
            ) : (
              <span className="person-picker-name mono">{shown === null ? `${value} (not found)` : value}</span>
            )
          ) : (
            <span className="person-picker-empty">{clearLabel}</span>
          )}
          <Icon name="search" size={13} color="var(--text-3)"/>
        </button>
      ) : (
        <div className="person-picker-open">
          <input
            ref={inputRef}
            className="input"
            role="combobox"
            aria-label={`Search people for ${label}`}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={options.length ? `${listId}-${active}` : undefined}
            placeholder="Search by name or email"
            value={query}
            maxLength={100}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKey}
          />
          <div className="person-picker-list card card-shadow" id={listId} role="listbox" aria-label={label}>
            {loading && results == null && <div className="person-picker-note"><RunDot/> Searching…</div>}
            {failed && <div className="person-picker-note person-picker-note--error">{failed}</div>}
            {options.map((user, index) => (
              <div
                key={user?.id ?? "__none__"}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={(user?.id ?? null) === value}
                className={"person-picker-option" + (index === active ? " is-active" : "")}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => { event.preventDefault(); choose(user); }}
              >
                {user ? (
                  <>
                    <Avatar name={fullName(user)} size={22}/>
                    <div className="person-picker-option-main">
                      <div>{fullName(user)}</div>
                      <div className="person-picker-sub">{user.email}</div>
                    </div>
                    <span className="person-picker-sub">{roleLabel(user.role)} · {user.department}</span>
                  </>
                ) : (
                  <span className="person-picker-empty">{clearLabel}</span>
                )}
              </div>
            ))}
            {!loading && !failed && results != null && results.length === 0 && (
              <div className="person-picker-note">No active people match “{query.trim()}”.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Inline field error for 400 { error, field } answers. */
export const FieldError = ({ message }: { message?: string | null }) =>
  message ? <div className="admin-field-error" role="alert">{message}</div> : null;
