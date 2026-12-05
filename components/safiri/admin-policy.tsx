"use client";

/**
 * Administration → Approval policy. Reads and edits the organisation's
 * approval routing (GET/PATCH /api/admin/approval-policy). Only changed
 * fields are sent; trips already routed keep their approvers.
 */

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Chip, Icon, RunDot, formatZar } from "./atoms";
import { apiJson } from "./demo-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { ApprovalSlaSection } from "./admin-approval-sla";
import { PersonPicker, formatDateTime, fullName, rememberUsers, useUsersById, type AdminUser } from "./admin-shared";

type Policy = {
  noManagerApproverId: string | null;
  departmentHeadId: string | null;
  departmentHeads: Record<string, string>;
  financeApproverId: string | null;
  selfServiceCapZar: number;
  dualApproval: { minTotalZar: number | null; minTravellers: number | null };
};
type PolicyView = { configured: boolean; policy: Policy | null; updatedAt: string | null; updatedBy: string | null; changed?: string[] };

/** The editable form. Amounts stay strings so a half-typed number is not lost. */
type Draft = {
  noManagerApproverId: string | null;
  departmentHeadId: string | null;
  financeApproverId: string | null;
  heads: Array<{ key: number; department: string; userId: string | null }>;
  cap: string;
  totalOn: boolean;
  total: string;
  travellersOn: boolean;
  travellers: string;
};

const BLANK: Policy = {
  noManagerApproverId: null, departmentHeadId: null, departmentHeads: {}, financeApproverId: null,
  selfServiceCapZar: 0, dualApproval: { minTotalZar: null, minTravellers: null },
};

let nextKey = 1;
const toDraft = (policy: Policy): Draft => ({
  noManagerApproverId: policy.noManagerApproverId,
  departmentHeadId: policy.departmentHeadId,
  financeApproverId: policy.financeApproverId,
  heads: Object.entries(policy.departmentHeads).sort(([a], [b]) => a.localeCompare(b)).map(([department, userId]) => ({ key: nextKey++, department, userId })),
  cap: String(policy.selfServiceCapZar),
  totalOn: policy.dualApproval.minTotalZar !== null,
  total: policy.dualApproval.minTotalZar !== null ? String(policy.dualApproval.minTotalZar) : "",
  travellersOn: policy.dualApproval.minTravellers !== null,
  travellers: policy.dualApproval.minTravellers !== null ? String(policy.dualApproval.minTravellers) : "",
});

const MAX_ZAR = 10_000_000;
const parseAmount = (text: string) => {
  const cleaned = text.replace(/[\s,]/g, "");
  return cleaned === "" ? NaN : Number(cleaned);
};

/** Check the draft and build the PATCH body of changed fields. */
function diff(draft: Draft, base: Policy): { body: Record<string, unknown>; problems: Record<string, string> } {
  const problems: Record<string, string> = {};
  const body: Record<string, unknown> = {};
  for (const key of ["noManagerApproverId", "departmentHeadId", "financeApproverId"] as const) {
    if (draft[key] !== base[key]) body[key] = draft[key];
  }

  const heads: Record<string, string> = {};
  draft.heads.forEach((row) => {
    const department = row.department.trim();
    if (!department && !row.userId) return;
    if (!department || department.length > 100) problems[`head-${row.key}`] = "Enter a department name (up to 100 characters).";
    else if (!row.userId) problems[`head-${row.key}`] = "Choose a department head.";
    else if (heads[department]) problems[`head-${row.key}`] = `${department} is listed twice.`;
    else heads[department] = row.userId;
  });
  if (JSON.stringify(Object.entries(heads).sort()) !== JSON.stringify(Object.entries(base.departmentHeads).sort())) body.departmentHeads = heads;

  const cap = parseAmount(draft.cap);
  if (!Number.isFinite(cap) || cap < 0 || cap > MAX_ZAR) problems.cap = `Enter an amount from R 0 to ${formatZar(MAX_ZAR)}.`;
  else if (cap !== base.selfServiceCapZar) body.selfServiceCapZar = cap;

  const dual: Record<string, number | null> = {};
  const total = draft.totalOn ? parseAmount(draft.total) : null;
  if (total !== null && (!Number.isFinite(total) || total <= 0 || total > MAX_ZAR)) problems.total = `Enter an amount above R 0 and at most ${formatZar(MAX_ZAR)}.`;
  else if (total !== base.dualApproval.minTotalZar) dual.minTotalZar = total;
  const travellers = draft.travellersOn ? parseAmount(draft.travellers) : null;
  if (travellers !== null && (!Number.isInteger(travellers) || travellers < 2 || travellers > 1000)) problems.travellers = "Enter a whole number from 2 to 1,000.";
  else if (travellers !== base.dualApproval.minTravellers) dual.minTravellers = travellers;
  if (Object.keys(dual).length) body.dualApproval = dual;

  return { body, problems };
}

export const AdminPolicyPage = () => {
  const [view, setView] = useState<PolicyView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [showProblems, setShowProblems] = useState(false);

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<PolicyView>("/api/admin/approval-policy")
      .then((body) => { if (!dead) { setView(body); setDraft(toDraft(body.policy ?? BLANK)); } })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);

  const base = view?.policy ?? BLANK;
  const ids = draft ? [draft.noManagerApproverId, draft.departmentHeadId, draft.financeApproverId, ...draft.heads.map((h) => h.userId), view?.updatedBy] : [];
  const lookup = useUsersById(ids);
  const changes = draft ? diff(draft, base) : null;
  const dirty = !!changes && (Object.keys(changes.body).length > 0 || Object.keys(changes.problems).length > 0);
  const problems = showProblems ? changes?.problems ?? {} : {};

  const edit = (patch: Partial<Draft>) => { setDraft((prev) => prev && { ...prev, ...patch }); setResult(null); };
  const pick = (key: "noManagerApproverId" | "departmentHeadId" | "financeApproverId") => (user: AdminUser | null) => {
    if (user) rememberUsers([user]);
    edit({ [key]: user?.id ?? null });
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!changes || saving) return;
    if (Object.keys(changes.problems).length) { setShowProblems(true); return; }
    if (Object.keys(changes.body).length === 0) return;
    setSaving(true);
    setResult(null);
    try {
      const next = await apiJson<PolicyView>("/api/admin/approval-policy", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(changes.body),
      });
      setView(next);
      setDraft(toDraft(next.policy ?? BLANK));
      setShowProblems(false);
      setResult({ ok: true, message: "Approval policy saved. New trips use these settings; trips already sent for approval keep their approvers." });
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : "Could not save. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  const updatedBy = view?.updatedBy === "SYSTEM" ? "the system" : view?.updatedBy ? (lookup(view.updatedBy) ? fullName(lookup(view.updatedBy)!) : view.updatedBy) : null;

  return (
    <div className="page">
      <PageHeader section="Administration" title="Approval policy">
        {view && (view.configured ? <Chip tone="savanna" dot>Configured</Chip> : <Chip tone="amber" dot>Not configured</Chip>)}
      </PageHeader>
      <div className="page-scroll">
        <div className="page-content admin-content admin-policy">
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {view == null && error == null && <PageLoading label="Loading approval policy…"/>}
          {view && draft && (
            <form onSubmit={save} aria-label="Approval policy">
              <p className="admin-intro">
                Who decides a booking, and when it needs two decisions. A traveller's own manager always makes single approvals; set managers on the Users page.
                {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{updatedBy ? ` by ${updatedBy}` : ""}.</>}
              </p>
              {!view.configured && (
                <div className="access-note"><Icon name="alert" size={14}/><div><strong>No approval settings yet.</strong> Trips that need an approver are refused until you save them.</div></div>
              )}

              <PolicySection title="Approvers" icon="shield">
                <PolicyField label="Approver for travellers without a manager" help="Makes single-step decisions for people with no manager, such as executives.">
                  <ApproverPicker label="Approver for travellers without a manager" value={draft.noManagerApproverId} person={lookup(draft.noManagerApproverId)} onChange={pick("noManagerApproverId")} testId="policy-no-manager"/>
                </PolicyField>
                <PolicyField label="Department head" help="First decision of two-step approval, unless a department below has its own.">
                  <ApproverPicker label="Department head" value={draft.departmentHeadId} person={lookup(draft.departmentHeadId)} onChange={pick("departmentHeadId")} testId="policy-department-head"/>
                </PolicyField>
                <PolicyField label="Finance approver" help="Second decision of two-step approval (CFO or finance lead).">
                  <ApproverPicker label="Finance approver" value={draft.financeApproverId} person={lookup(draft.financeApproverId)} onChange={pick("financeApproverId")} testId="policy-finance"/>
                </PolicyField>
              </PolicySection>

              <PolicySection title="Department heads by department" icon="building" aside={<Chip>{draft.heads.length} override{draft.heads.length === 1 ? "" : "s"}</Chip>}>
                <p className="admin-help">For travellers in these departments, this person makes the first decision instead of the default department head. Department names must match the user's department exactly.</p>
                {draft.heads.length > 0 && (
                  <div className="policy-heads" role="list">
                    {draft.heads.map((row) => (
                      <div key={row.key} className="policy-head-row" role="listitem">
                        <input
                          className="input"
                          aria-label="Department"
                          placeholder="Department"
                          maxLength={100}
                          value={row.department}
                          onChange={(e) => edit({ heads: draft.heads.map((h) => (h.key === row.key ? { ...h, department: e.target.value } : h)) })}
                        />
                        <ApproverPicker
                          label={`Department head for ${row.department || "this department"}`}
                          value={row.userId}
                          person={lookup(row.userId)}
                          required
                          onChange={(user) => { if (user) rememberUsers([user]); edit({ heads: draft.heads.map((h) => (h.key === row.key ? { ...h, userId: user?.id ?? null } : h)) }); }}
                        />
                        <button type="button" className="btn btn--ghost btn--icon" aria-label={`Remove ${row.department || "this row"}`} onClick={() => edit({ heads: draft.heads.filter((h) => h.key !== row.key) })}>
                          <Icon name="trash" size={14}/>
                        </button>
                        {problems[`head-${row.key}`] && <div className="admin-field-error policy-head-error" role="alert">{problems[`head-${row.key}`]}</div>}
                      </div>
                    ))}
                  </div>
                )}
                <button type="button" className="btn btn--secondary" onClick={() => edit({ heads: [...draft.heads, { key: nextKey++, department: "", userId: null }] })}>
                  <Icon name="plus" size={13}/> Add department
                </button>
              </PolicySection>

              <PolicySection title="Self-service allowance" icon="wallet">
                <PolicyField label="Self-service limit (ZAR)" help="Self-service bookings at or below this total skip human approval after the automatic policy check. 0 turns self-service off.">
                  <div className="policy-amount">
                    <span className="rand-prefix">R</span>
                    <input className="input mono tnum" inputMode="decimal" aria-label="Self-service limit in rand" value={draft.cap} onChange={(e) => edit({ cap: e.target.value })}/>
                  </div>
                  {problems.cap && <div className="admin-field-error" role="alert">{problems.cap}</div>}
                </PolicyField>
              </PolicySection>

              <PolicySection title="When two decisions are needed" icon="workflow">
                <p className="admin-help">A trip that would get a single approval goes to the department head and then the finance approver when any switched-on rule matches. A traveller can also ask for two-step approval.</p>
                <div className="policy-trigger">
                  <label className="policy-check">
                    <input type="checkbox" checked={draft.totalOn} onChange={(e) => edit({ totalOn: e.target.checked })}/>
                    <span>Trip total is at or above</span>
                  </label>
                  <div className="policy-amount">
                    <span className="rand-prefix">R</span>
                    <input className="input mono tnum" inputMode="decimal" aria-label="Two-step approval from this total in rand" disabled={!draft.totalOn} value={draft.total} onChange={(e) => edit({ total: e.target.value })}/>
                  </div>
                  {problems.total && <div className="admin-field-error" role="alert">{problems.total}</div>}
                </div>
                <div className="policy-trigger">
                  <label className="policy-check">
                    <input type="checkbox" checked={draft.travellersOn} onChange={(e) => edit({ travellersOn: e.target.checked })}/>
                    <span>Number of travellers is at least</span>
                  </label>
                  <input className="input mono tnum policy-small" inputMode="numeric" aria-label="Two-step approval from this many travellers" disabled={!draft.travellersOn} value={draft.travellers} onChange={(e) => edit({ travellers: e.target.value })}/>
                  {problems.travellers && <div className="admin-field-error" role="alert">{problems.travellers}</div>}
                </div>
                {!draft.totalOn && !draft.travellersOn && <p className="admin-help">Both rules are off: two-step approval happens only when a traveller asks for it.</p>}
              </PolicySection>

              <div className="policy-savebar">
                {result && (
                  <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"}>
                    <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
                  </div>
                )}
                <div className="admin-actions">
                  <button type="submit" className="btn btn--primary" disabled={!dirty || saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save changes"}</button>
                  <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setDraft(toDraft(base)); setShowProblems(false); setResult(null); }}>Discard</button>
                  {!dirty && !result && <span className="admin-muted">No unsaved changes.</span>}
                </div>
              </div>
            </form>
          )}
          {view && <ApprovalSlaSection/>}
        </div>
      </div>
    </div>
  );
};

const PolicySection = ({ title, icon, aside, children }: { title: string; icon: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="card policy-section" aria-label={title}>
    <div className="finance-section-heading">
      <Icon name={icon} size={16} color="var(--brand)"/>
      <h2 className="section-label">{title}</h2>
      {aside}
    </div>
    <div className="policy-section-body">{children}</div>
  </section>
);

const PolicyField = ({ label, help, children }: { label: string; help: string; children: ReactNode }) => (
  <div className="policy-field">
    <div>
      <div className="policy-field-label">{label}</div>
      <div className="admin-help">{help}</div>
    </div>
    <div>{children}</div>
  </div>
);

function ApproverPicker({ label, value, person, onChange, required, testId }: {
  label: string;
  value: string | null;
  person: AdminUser | null | undefined;
  onChange: (user: AdminUser | null) => void;
  required?: boolean;
  testId?: string;
}) {
  return (
    <>
      <PersonPicker label={label} value={value} person={person} onChange={onChange} allowClear={!required} clearLabel={required ? "Choose a person" : "Not set"} testId={testId}/>
      {person?.status === "deactivated" && <div className="admin-field-error" role="alert">{fullName(person)} is deactivated. Choose someone else, or trips that need this decision are refused.</div>}
      {!value && !required && <div className="admin-help admin-help--warn">Not set: trips that need this decision are refused.</div>}
    </>
  );
}
