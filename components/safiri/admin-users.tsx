"use client";

/**
 * Administration → Users. People of the administrator's organisation:
 * search, filter, page through, create, change role / manager / department,
 * deactivate and reactivate, and issue one-time password setup links.
 * Talks to /api/admin/users* only; the server enforces every rule.
 */

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Role } from "@/lib/db/schema";
import { Avatar, Chip, Icon, RunDot } from "./atoms";
import { ApiError, apiJson } from "./demo-context";
import { roleLabel, useAuth } from "./auth-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { CitySelect } from "./admin-org";
import { MISSING_TEXT } from "./my-profile";
import {
  FieldError, PersonPicker, ROLES, baseCityText, formatDateTime, fullName, rememberUsers, useUsersById,
  type AdminUser, type UserPage,
} from "./admin-shared";

type StatusFilter = "active" | "deactivated" | "all";
type Panel = { kind: "none" } | { kind: "create" } | { kind: "user"; id: string };
type Invite = { userId: string; url: string; expiresAt: string };
type Warnings = { approvalSettings: string[]; directReports: string[]; pendingApprovals: string[] };
type PolicyView = {
  configured: boolean;
  policy: {
    noManagerApproverId: string | null;
    departmentHeadId: string | null;
    departmentHeads: Record<string, string>;
    financeApproverId: string | null;
  } | null;
};

const PAGE_SIZE = 25;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Please try again.");
const errorField = (e: unknown) => (e instanceof ApiError ? e.field : undefined);

export const settingLabel = (key: string) => {
  if (key === "noManagerApproverId") return "Approver for travellers without a manager";
  if (key === "departmentHeadId") return "Department head (default)";
  if (key === "financeApproverId") return "Finance approver (second decision)";
  if (key.startsWith("departmentHeads.")) return `Department head for ${key.slice("departmentHeads.".length)}`;
  return key;
};

function policyRolesOf(policy: PolicyView["policy"], userId: string): string[] {
  if (!policy) return [];
  return [
    ...(policy.noManagerApproverId === userId ? ["noManagerApproverId"] : []),
    ...(policy.departmentHeadId === userId ? ["departmentHeadId"] : []),
    ...(policy.financeApproverId === userId ? ["financeApproverId"] : []),
    ...Object.entries(policy.departmentHeads).filter(([, id]) => id === userId).map(([department]) => `departmentHeads.${department}`),
  ];
}

export const AdminUsersPage = ({ onNavigate }: { onNavigate: (id: string) => void }) => {
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [status, setStatus] = useState<StatusFilter>("active");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<UserPage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [panel, setPanel] = useState<Panel>({ kind: "none" });
  const [selected, setSelected] = useState<AdminUser | null>(null);
  // Departments and cost centres seen so far, offered as suggestions.
  const [seen, setSeen] = useState<{ departments: string[]; costCentres: string[] }>({ departments: [], costCentres: [] });

  useEffect(() => {
    const timer = window.setTimeout(() => { setDebounced(query.trim()); setPage(1); }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let dead = false;
    setError(null);
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), status });
    if (debounced) params.set("q", debounced.slice(0, 100));
    apiJson<UserPage>(`/api/admin/users?${params}`)
      .then((body) => {
        if (dead) return;
        rememberUsers(body.users);
        setData(body);
        setSeen((prev) => ({
          departments: [...new Set([...prev.departments, ...body.users.map((u) => u.department)])].sort(),
          costCentres: [...new Set([...prev.costCentres, ...body.users.map((u) => u.costCentreId)])].sort(),
        }));
      })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [page, status, debounced, reload]);

  const lookup = useUsersById(data?.users.map((user) => user.managerId) ?? []);

  const openUser = (user: AdminUser) => { setSelected(user); setPanel({ kind: "user", id: user.id }); };
  const updated = (user: AdminUser) => {
    rememberUsers([user]);
    setSelected(user);
    setData((prev) => prev && { ...prev, users: prev.users.map((u) => (u.id === user.id ? user : u)) });
  };

  const total = data?.total ?? 0;
  const first = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const last = Math.min(total, page * PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="page">
      <PageHeader section="Administration" title="Users">
        {data && <Chip>{total.toLocaleString("en-ZA")} {status === "all" ? "people" : status}</Chip>}
        <button type="button" className="btn btn--primary" onClick={() => { setSelected(null); setPanel({ kind: "create" }); }}>
          <Icon name="plus" size={13}/> New user
        </button>
      </PageHeader>

      <div className="page-scroll">
        <div className="page-content admin-content">
          <div className="admin-toolbar">
            <label className="admin-search">
              <Icon name="search" size={14} color="var(--text-3)"/>
              <input
                className="input"
                type="search"
                aria-label="Search by name or email"
                placeholder="Search by name or email"
                value={query}
                maxLength={100}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="admin-segmented" role="group" aria-label="Status">
              {(["active", "deactivated", "all"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={status === value ? "is-active" : ""}
                  aria-pressed={status === value}
                  onClick={() => { setStatus(value); setPage(1); }}
                >
                  {value === "active" ? "Active" : value === "deactivated" ? "Deactivated" : "All"}
                </button>
              ))}
            </div>
          </div>

          <div className={"admin-layout" + (panel.kind === "none" ? "" : " has-panel")}>
            <div className="admin-list-col">
              {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
              {data == null && error == null && <PageLoading label="Loading people…"/>}
              {data && (
                <div className="card admin-table" aria-label="People">
                  <div className="admin-row admin-row--head" aria-hidden="true">
                    <span>Name</span>
                    <span>Role</span>
                    <span>Department</span>
                    <span>Manager</span>
                    <span>Sign-in</span>
                  </div>
                  {data.users.length === 0 && (
                    <div className="admin-empty">
                      <p>{debounced ? <>No {status === "all" ? "" : status + " "}people match “{debounced}”. Check the spelling, or clear the search.</> : status === "deactivated" ? "No one is deactivated." : "No people yet. Add the first person who travels."}</p>
                      {debounced
                        ? <button type="button" className="btn btn--secondary" onClick={() => { setQuery(""); setDebounced(""); setPage(1); }}>Clear search</button>
                        : status === "deactivated"
                          ? <button type="button" className="btn btn--secondary" onClick={() => { setStatus("active"); setPage(1); }}>Show active people</button>
                          : <button type="button" className="btn btn--primary" onClick={() => { setSelected(null); setPanel({ kind: "create" }); }}>New user</button>}
                    </div>
                  )}
                  {data.users.map((user) => {
                    const manager = lookup(user.managerId);
                    const isSelected = panel.kind === "user" && panel.id === user.id;
                    return (
                      <button
                        key={user.id}
                        type="button"
                        className={"admin-row" + (isSelected ? " is-selected" : "") + (user.status === "deactivated" ? " is-off" : "")}
                        aria-label={`Open ${fullName(user)}, ${user.email}`}
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => openUser(user)}
                      >
                        <span className="admin-cell-person">
                          <Avatar name={fullName(user)} size={28}/>
                          <span>
                            <span className="admin-cell-name">{fullName(user)}</span>
                            <span className="admin-cell-sub">{user.email}</span>
                          </span>
                        </span>
                        <span>{roleLabel(user.role)}</span>
                        <span className="admin-cell-clip" title={[user.department, baseCityText(user)].filter(Boolean).join(" · ")}>
                          {user.department}
                          {baseCityText(user) && <span className="admin-cell-sub" data-testid="user-base-city">{baseCityText(user)}</span>}
                        </span>
                        <span className="admin-cell-clip">
                          {user.managerId ? (manager ? fullName(manager) : manager === null ? <span className="mono">{user.managerId}</span> : "…") : <span className="admin-muted">None</span>}
                        </span>
                        <span><SignInStatus user={user}/></span>
                      </button>
                    );
                  })}
                  <div className="admin-pager">
                    <span>{total === 0 ? "0 people" : `${first.toLocaleString("en-ZA")}–${last.toLocaleString("en-ZA")} of ${total.toLocaleString("en-ZA")}`}</span>
                    <button type="button" className="btn btn--secondary" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
                    <span className="admin-muted">Page {page} of {pages}</span>
                    <button type="button" className="btn btn--secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
                  </div>
                </div>
              )}
            </div>

            {panel.kind === "create" && (
              <CreateUserPanel
                seen={seen}
                onCancel={() => setPanel({ kind: "none" })}
                onCreated={(user) => { setReload((n) => n + 1); openUser(user); }}
              />
            )}
            {panel.kind === "user" && selected && (
              <UserPanel
                key={selected.id}
                user={selected}
                seen={seen}
                onClose={() => setPanel({ kind: "none" })}
                onUpdated={updated}
                onStatusChanged={(user) => { updated(user); setReload((n) => n + 1); }}
                onOpenUser={(user) => openUser(user)}
                onNavigate={onNavigate}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const SignInStatus = ({ user }: { user: AdminUser }) => {
  if (user.status === "deactivated") return <span className="admin-status admin-status--off">Deactivated</span>;
  if (user.pendingInvite) return <span className="admin-status admin-status--pending">Setup link issued</span>;
  if (!user.hasPassword) return <span className="admin-status admin-status--off">No password</span>;
  return <span className="admin-status admin-status--on">Active</span>;
};

const PanelShell = ({ title, sub, onClose, children }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode }) => (
  <aside className="card admin-panel" aria-label="User details">
    <div className="admin-panel-head">
      <div style={{ minWidth: 0 }}>
        <h2 className="admin-panel-title">{title}</h2>
        {sub && <div className="admin-cell-sub">{sub}</div>}
      </div>
      <button type="button" className="btn btn--ghost btn--icon" aria-label="Close panel" onClick={onClose}><Icon name="x" size={14}/></button>
    </div>
    {children}
  </aside>
);

// ── Create ───────────────────────────────────────────────────────────────

function CreateUserPanel({ seen, onCancel, onCreated }: {
  seen: { departments: string[]; costCentres: string[] };
  onCancel: () => void;
  onCreated: (user: AdminUser) => void;
}) {
  const [form, setForm] = useState({ firstName: "", lastName: "", email: "", role: "employee" as Role, tier: 1, department: "", costCentreId: "", baseCity: "" });
  const [manager, setManager] = useState<AdminUser | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null);
  const set = (key: keyof typeof form, value: string | number) => setForm((prev) => ({ ...prev, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const { baseCity, ...rest } = form;
      const body = { ...rest, ...(baseCity ? { baseCity } : {}), ...(manager ? { managerId: manager.id } : {}) };
      const result = await apiJson<{ user: AdminUser }>("/api/admin/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      onCreated(result.user);
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      setFailure({ message: code === "email_taken" ? "Someone already uses this email address." : errorMessage(e), field: code === "email_taken" ? "email" : errorField(e) });
    } finally {
      setBusy(false);
    }
  }

  const fieldError = (field: string) => (failure?.field === field ? failure.message : null);
  return (
    <PanelShell title="New user" sub="They can sign in once they set a password from a setup link." onClose={onCancel}>
      <form className="admin-form" onSubmit={submit}>
        <div className="admin-form-row">
          <label className="admin-field"><span>First name</span>
            <input className="input" required maxLength={100} value={form.firstName} onChange={(e) => set("firstName", e.target.value)}/>
            <FieldError message={fieldError("firstName")}/>
          </label>
          <label className="admin-field"><span>Last name</span>
            <input className="input" required maxLength={100} value={form.lastName} onChange={(e) => set("lastName", e.target.value)}/>
            <FieldError message={fieldError("lastName")}/>
          </label>
        </div>
        <label className="admin-field"><span>Work email</span>
          <input className="input" type="email" required maxLength={320} value={form.email} onChange={(e) => set("email", e.target.value)}/>
          <FieldError message={fieldError("email")}/>
        </label>
        <div className="admin-form-row">
          <label className="admin-field"><span>Role</span>
            <select className="input" value={form.role} onChange={(e) => set("role", e.target.value)}>
              {ROLES.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
            </select>
            <FieldError message={fieldError("role")}/>
          </label>
          <label className="admin-field"><span>Travel tier</span>
            <select className="input" value={form.tier} onChange={(e) => set("tier", Number(e.target.value))}>
              {[1, 2, 3, 4, 5].map((tier) => <option key={tier} value={tier}>Tier {tier}</option>)}
            </select>
            <FieldError message={fieldError("tier")}/>
          </label>
        </div>
        <div className="admin-field"><span>Manager</span>
          <PersonPicker
            label="Manager"
            value={manager?.id ?? null}
            person={manager}
            allowClear
            clearLabel="No manager"
            onChange={(user) => {
              setManager(user);
              // Most people sit in their manager's department and cost centre.
              if (user) setForm((prev) => ({ ...prev, department: prev.department || user.department, costCentreId: prev.costCentreId || user.costCentreId }));
            }}
            testId="create-manager"
          />
          <FieldError message={fieldError("managerId")}/>
        </div>
        <div className="admin-form-row">
          <label className="admin-field"><span>Department</span>
            <input className="input" required maxLength={100} list="admin-departments" value={form.department} onChange={(e) => set("department", e.target.value)}/>
            <FieldError message={fieldError("department")}/>
          </label>
          <label className="admin-field"><span>Cost centre</span>
            <input className="input mono" required maxLength={100} list="admin-cost-centres" placeholder="CC-…" value={form.costCentreId} onChange={(e) => set("costCentreId", e.target.value)}/>
            <FieldError message={fieldError("costCentreId")}/>
          </label>
        </div>
        <label className="admin-field"><span>Base city <small className="admin-muted">(where their trips start; empty uses the organisation&apos;s default)</small></span>
          <CitySelect value={form.baseCity} onChange={(code) => set("baseCity", code)} emptyLabel="Organisation default"/>
          <FieldError message={fieldError("baseCity")}/>
        </label>
        <Suggestions seen={seen}/>
        {failure && !failure.field && <div role="alert" className="login-alert"><Icon name="alert" size={14}/><div><strong>{failure.message}</strong></div></div>}
        <div className="admin-actions">
          <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? <><RunDot color="currentColor"/> Creating…</> : "Create user"}</button>
          <button type="button" className="btn btn--secondary" onClick={onCancel} disabled={busy}>Cancel</button>
        </div>
      </form>
    </PanelShell>
  );
}

const Suggestions = ({ seen }: { seen: { departments: string[]; costCentres: string[] } }) => (
  <>
    <datalist id="admin-departments">{seen.departments.map((d) => <option key={d} value={d}/>)}</datalist>
    <datalist id="admin-cost-centres">{seen.costCentres.map((c) => <option key={c} value={c}/>)}</datalist>
  </>
);

// ── Details, edit, access ────────────────────────────────────────────────

/**
 * Whether this person's traveller profile is complete (GET /api/profile/{id},
 * read as an administrator: audited, no protected value). Only completeness
 * is shown here, never the document details.
 */
function ProfileCompleteness({ userId, firstName }: { userId: string; firstName: string }) {
  const [state, setState] = useState<{ complete: boolean; missing: string[] } | null | "error">(null);
  useEffect(() => {
    let dead = false;
    setState(null);
    apiJson<{ profile: { complete: boolean; missing: string[] } }>(`/api/profile/${encodeURIComponent(userId)}`)
      .then((j) => { if (!dead) setState({ complete: j.profile.complete, missing: j.profile.missing ?? [] }); })
      .catch(() => { if (!dead) setState("error"); });
    return () => { dead = true; };
  }, [userId]);
  return (
    <section className="admin-section" aria-label="Traveller profile" data-testid="admin-profile-completeness">
      <div className="section-label">Traveller profile</div>
      {state === null && <p className="admin-help"><RunDot/> Checking…</p>}
      {state === "error" && <p className="admin-help">The profile status could not be read.</p>}
      {state && state !== "error" && (state.complete
        ? <p className="admin-help"><Chip tone="savanna" dot>Complete</Chip> {firstName}&apos;s profile has what a booking needs.</p>
        : <p className="admin-help"><Chip tone="amber" dot>Incomplete</Chip> Still needed: {state.missing.map((m) => (MISSING_TEXT[m] ?? m).toLowerCase()).join("; ")}. Only {firstName} can enter these details.</p>)}
    </section>
  );
}

/** W1: the travel desk permission (PATCH /api/admin/users/{id} { travelDesk }). Administrators have it anyway. */
function TravelDeskSection({ user, onUpdated }: { user: AdminUser; onUpdated: (user: AdminUser) => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const on = Boolean(user.travelDesk);
  const toggle = async () => {
    setBusy(true); setResult(null);
    try {
      const r = await apiJson<{ user: AdminUser }>(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ travelDesk: !on }) });
      onUpdated(r.user);
      setResult({ ok: true, message: !on ? `${user.firstName} can now issue tickets on the Travel desk page.` : `${user.firstName} no longer has the travel desk permission.` });
    } catch (e) { setResult({ ok: false, message: errorMessage(e) }); } finally { setBusy(false); }
  };
  return (
    <section className="admin-section" aria-label="Travel desk" data-testid="travel-desk-permission">
      <div className="section-label">Travel desk</div>
      {user.role === "admin"
        ? <p className="admin-help">Administrators can always work as the travel desk.</p>
        : (
          <label className="policy-check">
            <input type="checkbox" checked={on} disabled={busy} onChange={() => void toggle()}/>
            <span>May issue tickets as the travel desk: record supplier references and prices paid, attach e-tickets, mark items issued.</span>
          </label>
        )}
      {result && <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"}><Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div></div>}
    </section>
  );
}

function UserPanel({ user, seen, onClose, onUpdated, onStatusChanged, onOpenUser, onNavigate }: {
  user: AdminUser;
  seen: { departments: string[]; costCentres: string[] };
  onClose: () => void;
  onUpdated: (user: AdminUser) => void;
  onStatusChanged: (user: AdminUser) => void;
  onOpenUser: (user: AdminUser) => void;
  onNavigate: (id: string) => void;
}) {
  const { isCurrentUser } = useAuth();
  const lookup = useUsersById([user.managerId]);
  const [role, setRole] = useState<Role>(user.role);
  const [managerId, setManagerId] = useState<string | null>(user.managerId);
  const [department, setDepartment] = useState(user.department);
  const [baseCity, setBaseCity] = useState(user.baseCity ?? "");
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState<{ ok: boolean; message: string; field?: string } | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<Warnings | null>(null);
  const [policy, setPolicy] = useState<PolicyView["policy"] | undefined>(undefined);
  const pickedManager = lookup(managerId);
  const reportLookup = useUsersById(warnings?.directReports ?? []);

  const dirty = role !== user.role || managerId !== user.managerId || department.trim() !== user.department || baseCity !== (user.baseCity ?? "");
  const self = isCurrentUser(user.id);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !dirty) return;
    setSaving(true);
    setSaveResult(null);
    const body: Record<string, unknown> = {};
    if (role !== user.role) body.role = role;
    if (managerId !== user.managerId) body.managerId = managerId;
    if (department.trim() !== user.department) body.department = department;
    if (baseCity !== (user.baseCity ?? "")) body.baseCity = baseCity || null;
    try {
      const result = await apiJson<{ user: AdminUser; changed: string[] }>(`/api/admin/users/${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      onUpdated(result.user);
      setSaveResult({ ok: true, message: result.changed.length ? "Changes saved." : "Nothing changed." });
    } catch (e) {
      setSaveResult({ ok: false, message: errorMessage(e), field: errorField(e) });
    } finally {
      setSaving(false);
    }
  }

  async function createLink() {
    if (inviteBusy) return;
    setInviteBusy(true);
    setInviteError(null);
    setCopied(false);
    try {
      const result = await apiJson<{ url: string; expiresAt: string }>(`/api/admin/users/${encodeURIComponent(user.id)}/invite`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      setInvite({ userId: user.id, url: result.url, expiresAt: result.expiresAt });
      onUpdated({ ...user, pendingInvite: true });
    } catch (e) {
      setInviteError(errorMessage(e));
    } finally {
      setInviteBusy(false);
    }
  }

  async function copyLink() {
    if (!invite) return;
    try {
      await navigator.clipboard.writeText(invite.url);
      setCopied(true);
    } catch {
      const field = document.getElementById("admin-invite-url") as HTMLInputElement | null;
      field?.select();
      setCopied(document.execCommand?.("copy") ?? false);
    }
  }

  async function openDeactivate() {
    setConfirming(true);
    setStatusError(null);
    if (policy === undefined) {
      apiJson<PolicyView>("/api/admin/approval-policy").then((view) => setPolicy(view.policy)).catch(() => setPolicy(null));
    }
  }

  async function changeStatus(action: "deactivate" | "reactivate") {
    if (statusBusy) return;
    setStatusBusy(true);
    setStatusError(null);
    try {
      const result = await apiJson<{ user: AdminUser; warnings?: Warnings }>(`/api/admin/users/${encodeURIComponent(user.id)}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      setConfirming(false);
      setInvite(null);
      setWarnings(action === "deactivate" ? result.warnings ?? { approvalSettings: [], directReports: [], pendingApprovals: [] } : null);
      onStatusChanged(result.user);
    } catch (e) {
      setStatusError(errorMessage(e));
    } finally {
      setStatusBusy(false);
    }
  }

  const policyRoles = policy ? policyRolesOf(policy, user.id) : [];
  const off = user.status === "deactivated";

  return (
    <PanelShell
      title={<>{fullName(user)}{self && <span className="admin-you">You</span>}</>}
      sub={<>{user.email} · <span className="mono">{user.id}</span></>}
      onClose={onClose}
    >
      <div className="admin-panel-meta">
        <SignInStatus user={user}/>
        <span className="admin-muted">Tier {user.tier} · <span className="mono">{user.costCentreId}</span>{baseCityText(user) ? ` · Based in ${baseCityText(user)}` : ""}</span>
      </div>

      {off && (
        <div className="access-note">
          <Icon name="lock" size={14}/>
          <div><strong>Deactivated {formatDateTime(user.deactivatedAt)}.</strong> They can't sign in. Their trips, approvals and history are kept.</div>
        </div>
      )}

      {warnings && (
        <section className="admin-followup" aria-label="Follow-up after deactivation" data-testid="deactivation-warnings">
          {warnings.approvalSettings.length + warnings.directReports.length + warnings.pendingApprovals.length === 0 ? (
            <p><Icon name="check" size={13} color="var(--savanna)"/> No approval settings, direct reports or waiting approvals depend on {user.firstName}.</p>
          ) : (
            <>
              <strong>Follow-up needed</strong>
              {warnings.approvalSettings.length > 0 && (
                <div>
                  <p>Still named in the approval policy. New trips that need this decision are refused until you choose someone else:</p>
                  <ul>{warnings.approvalSettings.map((key) => <li key={key}>{settingLabel(key)}</li>)}</ul>
                  <button type="button" className="btn btn--secondary" onClick={() => onNavigate("admin-policy")}>Open approval policy</button>
                </div>
              )}
              {warnings.directReports.length > 0 && (
                <div>
                  <p>Still the manager of {warnings.directReports.length} active {warnings.directReports.length === 1 ? "person" : "people"}. Their trips can't be sent for approval until they get a new manager:</p>
                  <ul>
                    {warnings.directReports.map((id) => {
                      const report = reportLookup(id);
                      return (
                        <li key={id}>
                          {report ? <button type="button" className="admin-link" onClick={() => onOpenUser(report)}>{fullName(report)}</button> : <span className="mono">{id}</span>}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {warnings.pendingApprovals.length > 0 && (
                <div>
                  <p>Trips waiting on {user.firstName}'s decision, which they can no longer make:</p>
                  <ul>{warnings.pendingApprovals.map((id) => <li key={id} className="mono">{id}</li>)}</ul>
                </div>
              )}
            </>
          )}
        </section>
      )}

      <form className="admin-form" onSubmit={save} aria-label="Role, manager and department">
        <div className="section-label">Role and reporting</div>
        <label className="admin-field"><span>Role</span>
          <select className="input" value={role} disabled={off} onChange={(e) => { setRole(e.target.value as Role); setSaveResult(null); }}>
            {ROLES.map((value) => <option key={value} value={value}>{roleLabel(value)}</option>)}
          </select>
          {saveResult?.field === "role" && <FieldError message={saveResult.message}/>}
        </label>
        <div className="admin-field"><span>Manager</span>
          <PersonPicker
            label="Manager"
            value={managerId}
            person={pickedManager}
            allowClear
            clearLabel="No manager"
            excludeId={user.id}
            disabled={off}
            onChange={(picked) => { setManagerId(picked?.id ?? null); setSaveResult(null); }}
            testId="edit-manager"
          />
          {saveResult?.field === "managerId" && <FieldError message={saveResult.message}/>}
        </div>
        <label className="admin-field"><span>Department</span>
          <input className="input" required maxLength={100} list="admin-departments" disabled={off} value={department} onChange={(e) => { setDepartment(e.target.value); setSaveResult(null); }}/>
          {saveResult?.field === "department" && <FieldError message={saveResult.message}/>}
        </label>
        <label className="admin-field"><span>Base city</span>
          <CitySelect value={baseCity} ariaLabel="Base city" onChange={(code) => { setBaseCity(code); setSaveResult(null); }}
            emptyLabel={`Organisation default${user.effectiveBaseCitySource === "organisation" && user.effectiveBaseCityName ? ` (${user.effectiveBaseCityName})` : ""}`}/>
          {saveResult?.field === "baseCity" && <FieldError message={saveResult.message}/>}
        </label>
        <Suggestions seen={seen}/>
        {saveResult && !saveResult.field && (
          <div role={saveResult.ok ? "status" : "alert"} className={saveResult.ok ? "admin-saved" : "login-alert"}>
            <Icon name={saveResult.ok ? "check" : "alert"} size={14}/><div><strong>{saveResult.message}</strong></div>
          </div>
        )}
        {!off && (
          <div className="admin-actions">
            <button type="submit" className="btn btn--primary" disabled={!dirty || saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save changes"}</button>
            {dirty && <button type="button" className="btn btn--secondary" disabled={saving} onClick={() => { setRole(user.role); setManagerId(user.managerId); setDepartment(user.department); setBaseCity(user.baseCity ?? ""); setSaveResult(null); }}>Discard</button>}
          </div>
        )}
      </form>

      {!off && <TravelDeskSection user={user} onUpdated={onUpdated}/>}

      {!off && (
        <section className="admin-section" aria-label="Password setup link">
          <div className="section-label">Password setup link</div>
          <p className="admin-help">
            {user.hasPassword ? `${user.firstName} has a password. A new link lets them choose a new one (a reset).` : `${user.firstName} has no password yet. Create a link so they can choose one.`}
            {" "}No email is sent: pass the link on yourself.
          </p>
          {invite?.userId === user.id ? (
            <div className="admin-invite" data-testid="invite-link">
              <div className="admin-invite-row">
                <input id="admin-invite-url" className="input mono" readOnly value={invite.url} aria-label="Setup link" onFocus={(e) => e.currentTarget.select()}/>
                <button type="button" className="btn btn--primary" onClick={() => void copyLink()}><Icon name={copied ? "check" : "copy"} size={13}/> {copied ? "Copied" : "Copy"}</button>
              </div>
              <p className="admin-help" role="status">
                Valid for 72 hours (until {formatDateTime(invite.expiresAt)}) and works only once. Creating another link cancels this one. It won't be shown again after you leave this page.
              </p>
            </div>
          ) : (
            <button type="button" className="btn btn--secondary" disabled={inviteBusy} onClick={() => void createLink()}>
              {inviteBusy ? <><RunDot/> Creating link…</> : <><Icon name="lock" size={13}/> {user.pendingInvite ? "Create a new setup link" : "Create setup link"}</>}
            </button>
          )}
          {user.pendingInvite && invite?.userId !== user.id && <p className="admin-help">An earlier link is still unused. Creating a new one cancels it.</p>}
          {inviteError && <div role="alert" className="login-alert"><Icon name="alert" size={14}/><div><strong>{inviteError}</strong></div></div>}
        </section>
      )}

      <ProfileCompleteness userId={user.id} firstName={user.firstName}/>

      <section className="admin-section" aria-label="Access">
        <div className="section-label">Access</div>
        {off ? (
          <>
            <p className="admin-help">Reactivating restores sign-in with their existing password, if they have one. Otherwise create a setup link afterwards.</p>
            <button type="button" className="btn btn--secondary" disabled={statusBusy} onClick={() => void changeStatus("reactivate")}>
              {statusBusy ? <><RunDot/> Reactivating…</> : "Reactivate"}
            </button>
          </>
        ) : !confirming ? (
          <button type="button" className="btn btn--danger-ghost" onClick={() => void openDeactivate()}>Deactivate…</button>
        ) : (
          <div className="admin-confirm" role="group" aria-label={`Deactivate ${fullName(user)}`}>
            <strong>Deactivate {fullName(user)}?</strong>
            <ul>
              <li>They are signed out now and can't sign in again.</li>
              <li>Any unused setup link stops working.</li>
              <li>Their trips, approvals and history are kept.</li>
              {self && <li>This is your own account: you will be signed out.</li>}
            </ul>
            {policy === undefined && <p className="admin-help"><RunDot/> Checking the approval policy…</p>}
            {policyRoles.length > 0 && (
              <div className="admin-confirm-warn">
                <Icon name="alert" size={13}/>
                <div>
                  They are named in the approval policy as: {policyRoles.map(settingLabel).join("; ")}. New trips that need them will be refused until you choose someone else.
                </div>
              </div>
            )}
            <p className="admin-help">After deactivation you'll see anyone who still reports to them and any trips waiting on their decision.</p>
            <div className="admin-actions">
              <button type="button" className="btn btn--danger" disabled={statusBusy} onClick={() => void changeStatus("deactivate")}>
                {statusBusy ? <><RunDot color="currentColor"/> Deactivating…</> : "Deactivate"}
              </button>
              <button type="button" className="btn btn--secondary" disabled={statusBusy} onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          </div>
        )}
        {statusError && <div role="alert" className="login-alert"><Icon name="alert" size={14}/><div><strong>{statusError}</strong></div></div>}
      </section>
    </PanelShell>
  );
}
