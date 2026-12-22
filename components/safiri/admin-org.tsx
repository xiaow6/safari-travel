"use client";

/**
 * Round 10 (V1) administration pages for the organisation parcel's round-9
 * routes (see org-admin.md, "Round 9"):
 *   Organisation       GET/PATCH /api/admin/organisation
 *   Cost centres       GET/POST /api/admin/cost-centres, PATCH/DELETE /api/admin/cost-centres/:id
 *   Exchange rates     GET/PATCH /api/admin/fx-rates
 *   Audit trail        GET /api/admin/audit (read-only)
 * Every PATCH carries the updatedAt the page loaded; 409 settings_changed
 * brings the current document, and the page offers to load it.
 */

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { CITIES } from "@/lib/agents/inventory-gen";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { ApiError, apiJson } from "./demo-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { PersonPicker, formatDateTime, fullName, useUsersById } from "./admin-shared";
import { fmtDay, fmtZar } from "./format";

/* ------------------------------------------------------------ */
/* Shared                                                         */
/* ------------------------------------------------------------ */

class Changed<T> extends Error { constructor(readonly current: T) { super("Changed by someone else after you opened the page."); } }

/** PATCH (or POST/DELETE) with the loaded version; 409 settings_changed → Changed(current). */
async function send<T>(url: string, method: "PATCH" | "POST" | "DELETE", body?: Record<string, unknown>): Promise<T> {
  const response = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => null);
  if (response.status === 409 && data?.code === "settings_changed") throw new Changed(data.current ?? null);
  if (!response.ok) throw new ApiError(data?.error ?? `Request failed (${response.status}). Please try again.`, response.status, data?.code, data?.field);
  return data as T;
}

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

function Result({ result, testId }: { result: { ok: boolean; message: string } | null; testId: string }) {
  if (!result) return null;
  return (
    <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"} data-testid={testId}>
      <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
    </div>
  );
}

function ChangedNote({ who, at, onReload }: { who: string | null; at: string | null; onReload: () => void }) {
  return (
    <div role="alert" className="login-alert" data-testid="settings-changed">
      <Icon name="alert" size={14}/>
      <div><strong>Someone else changed this after you opened the page{who ? ` (${who}` : ""}{at ? `${who ? ", " : " ("}${formatDateTime(at)})` : who ? ")" : ""}.</strong> Nothing was saved. Load their version, then make your change again.</div>
      <button type="button" className="btn btn--secondary" onClick={onReload}>Load the current version</button>
    </div>
  );
}

const useName = (ids: Array<string | null | undefined>) => {
  const lookup = useUsersById(ids);
  return (id: string | null | undefined) => { if (!id) return null; const u = lookup(id); return u ? fullName(u) : id === "SYSTEM" ? "Safiri" : null; };
};

const CITY_OPTIONS = [...CITIES].sort((a, b) => a.name.localeCompare(b.name));

/** A city by name; stores the IATA code the server validates. */
export function CitySelect({ value, onChange, id, emptyLabel = "Not set", ariaLabel }: { value: string; onChange: (code: string) => void; id?: string; emptyLabel?: string; ariaLabel?: string }) {
  const known = CITY_OPTIONS.some((c) => c.iata === value);
  return (
    <select id={id} className="input" value={value} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {value && !known && <option value={value}>{value}</option>}
      {CITY_OPTIONS.map((c) => <option key={c.iata} value={c.iata}>{c.name}</option>)}
    </select>
  );
}

/* ------------------------------------------------------------ */
/* Organisation                                                   */
/* ------------------------------------------------------------ */

type OrgView = {
  id: string; name: string; shortName: string | null; displayShortName: string; country: string; countryName: string;
  defaultBaseCity: string | null; defaultBaseCityName: string | null; updatedAt: string | null; updatedBy: string | null;
  financialYearStartMonth?: number; currentFinancialYear?: { year: number; label: string };
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ORG_COUNTRIES: Array<[string, string]> = [["ZA", "South Africa"], ["NG", "Nigeria"], ["KE", "Kenya"], ["EG", "Egypt"], ["MA", "Morocco"]];
type OrgDraft = { name: string; shortName: string; country: string; defaultBaseCity: string; fyStart: number };
const orgDraft = (o: OrgView): OrgDraft => ({ name: o.name, shortName: o.shortName ?? "", country: o.country, defaultBaseCity: o.defaultBaseCity ?? "", fyStart: o.financialYearStartMonth ?? 1 });

export function AdminOrganisationPage() {
  const [view, setView] = useState<OrgView | null>(null);
  const [draft, setDraft] = useState<OrgDraft | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const [changed, setChanged] = useState<OrgView | null>(null);
  const name = useName([view?.updatedBy, changed?.updatedBy]);

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<{ organization: OrgView }>("/api/admin/organisation")
      .then((j) => { if (!dead) { setView(j.organization); setDraft(orgDraft(j.organization)); } })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);

  const base = view ? orgDraft(view) : null;
  const dirty = Boolean(draft && base && JSON.stringify(draft) !== JSON.stringify(base));
  const nameProblem = draft && !draft.name.trim() ? "Enter the organisation's name." : null;
  const edit = (change: Partial<OrgDraft>) => { setDraft((d) => d && { ...d, ...change }); setResult(null); setFieldError(null); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!view || !draft || !base || !dirty || nameProblem) return;
    const body: Record<string, unknown> = { updatedAt: view.updatedAt };
    if (draft.name.trim() !== base.name) body.name = draft.name.trim();
    if (draft.shortName.trim() !== base.shortName) body.shortName = draft.shortName.trim() || null;
    if (draft.country !== base.country) body.country = draft.country;
    if (draft.defaultBaseCity !== base.defaultBaseCity) body.defaultBaseCity = draft.defaultBaseCity || null;
    if (draft.fyStart !== base.fyStart) body.financialYearStartMonth = draft.fyStart;
    setSaving(true); setResult(null); setChanged(null);
    try {
      const next = await send<{ organization: OrgView; changed: string[] }>("/api/admin/organisation", "PATCH", body);
      setView(next.organization); setDraft(orgDraft(next.organization));
      setResult({ ok: true, message: next.changed.length ? "Saved. The new name shows on every page the next time it loads." : "Saved. Nothing had changed." });
    } catch (err) {
      if (err instanceof Changed) { setChanged(err.current as OrgView); return; }
      if (err instanceof ApiError && err.field) setFieldError({ field: err.field, message: err.message });
      setResult({ ok: false, message: errorText(err, "The organisation could not be saved.") });
    } finally { setSaving(false); }
  };

  const fe = (field: string) => (fieldError?.field === field ? <div className="admin-field-error" role="alert">{fieldError.message}</div> : null);

  return (
    <div className="page">
      <PageHeader section="Administration · People" title="Organisation">
        {view && <Chip>{view.countryName}</Chip>}
      </PageHeader>
      <div className="page-scroll"><div className="page-content admin-content admin-narrow">
        {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
        {!view && error == null && <PageLoading label="Loading the organisation…"/>}
        {view && draft && (
          <form className="card admin-card admin-form" onSubmit={save} aria-label="Organisation" noValidate>
            <p className="admin-intro">
              How your organisation appears in Safiri, and where trips start when a person has no base city of their own.
              {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{name(view.updatedBy) ? ` by ${name(view.updatedBy)}` : ""}.</>}
            </p>
            <label className="admin-field"><span>Name</span>
              <input className="input" value={draft.name} maxLength={120} onChange={(e) => edit({ name: e.target.value })} aria-invalid={Boolean(nameProblem)}/>
              {nameProblem ? <div className="admin-field-error">{nameProblem}</div> : fe("name")}
            </label>
            <label className="admin-field"><span>Short name <small className="admin-muted">(optional; used where space is short, such as the sidebar)</small></span>
              <input className="input" value={draft.shortName} maxLength={40} placeholder={draft.name.replace(/\s*\([^)]*\)\s*/g, " ").trim()} onChange={(e) => edit({ shortName: e.target.value })}/>
              {fe("shortName")}
            </label>
            <div className="admin-form-row">
              <label className="admin-field"><span>Home country</span>
                <select className="input" value={draft.country} onChange={(e) => edit({ country: e.target.value })}>
                  {ORG_COUNTRIES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                </select>
                {fe("country")}
              </label>
              <label className="admin-field"><span>Default base city</span>
                <CitySelect value={draft.defaultBaseCity} onChange={(code) => edit({ defaultBaseCity: code })} emptyLabel="None (people set their own)"/>
                <small className="admin-muted">Where trips start for people without a base city of their own.</small>
                {fe("defaultBaseCity")}
              </label>
            </div>
            <div className="admin-form-row">
              <label className="admin-field"><span>Financial year starts in</span>
                <select className="input" value={draft.fyStart} onChange={(e) => edit({ fyStart: Number(e.target.value) })} data-testid="financial-year-start">
                  {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
                <small className="admin-muted">
                  {view?.currentFinancialYear && draft.fyStart === base?.fyStart ? `Current financial year: ${view.currentFinancialYear.label}. ` : ""}
                  Cost-centre budgets and spend count over these twelve months. A year is named by the calendar year it ends in.
                </small>
                {fe("financialYearStartMonth")}
              </label>
            </div>
            {changed && <ChangedNote who={name(changed.updatedBy)} at={changed.updatedAt} onReload={() => { setView(changed); setDraft(orgDraft(changed)); setChanged(null); setResult(null); }}/>}
            <Result result={changed ? null : result} testId="organisation-result"/>
            <div className="admin-actions">
              <button type="submit" className="btn btn--primary" disabled={!dirty || saving || Boolean(nameProblem)}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save organisation"}</button>
              <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setDraft(orgDraft(view)); setResult(null); setFieldError(null); }}>Discard</button>
            </div>
          </form>
        )}
        {view && <ToleranceSection/>}
        {view && <DigestSection/>}
        {view && <SignInSection/>}
      </div></div>
    </div>
  );
}

/* W1: how much more the travel desk may pay than approved before the approver decides. */
type Tolerance = { percent: number; zar: number; updatedAt: string | null; updatedBy: string | null; isDefault: boolean };
function ToleranceSection() {
  const [t, setT] = useState<Tolerance | null>(null);
  const [draft, setDraft] = useState({ percent: "", zar: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const load = (v: Tolerance) => { setT(v); setDraft({ percent: String(v.percent), zar: String(v.zar) }); };
  useEffect(() => {
    let dead = false;
    apiJson<{ tolerance: Tolerance }>("/api/admin/fulfilment-tolerance").then((j) => { if (!dead) load(j.tolerance); }).catch((e) => { if (!dead) setError(errorText(e, "The price tolerance could not be loaded.")); });
    return () => { dead = true; };
  }, []);
  if (error) return <section className="card admin-card" aria-label="Price tolerance"><div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{error}</div></div></section>;
  if (!t) return null;
  const percent = Number(draft.percent.replace(",", "."));
  const zar = Number(draft.zar.replace(/\s/g, "").replace(",", "."));
  const problem = !Number.isFinite(percent) || percent < 0 || percent > 100 ? "Enter a percentage from 0 to 100."
    : !Number.isFinite(zar) || zar < 0 || zar > 1_000_000 ? "Enter a rand amount from 0 to 1 000 000." : null;
  const dirty = draft.percent !== String(t.percent) || draft.zar !== String(t.zar);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (problem || !dirty) return;
    setBusy(true); setResult(null);
    try {
      const j = await send<{ tolerance: Tolerance }>("/api/admin/fulfilment-tolerance", "PATCH", { percent, zar, updatedAt: t.updatedAt });
      load(j.tolerance);
      setResult({ ok: true, message: "Saved. Prices recorded from now on are checked against it." });
    } catch (err) {
      if (err instanceof Changed && err.current) { load(err.current as Tolerance); setResult({ ok: false, message: "Someone else changed the tolerance meanwhile; their values are loaded. Change it again if needed." }); return; }
      setResult({ ok: false, message: errorText(err, "The tolerance could not be saved.") });
    } finally { setBusy(false); }
  };
  const example = Math.max(20_000 * (Number.isFinite(percent) ? percent : 0) / 100, 0);
  return (
    <form className="card admin-card admin-form" onSubmit={save} aria-label="Price tolerance for the travel desk" data-testid="fulfilment-tolerance" noValidate>
      <h2 className="caps-title">Travel desk price tolerance</h2>
      <p className="admin-intro">
        When the travel desk pays more than was approved, the approver decides first if the increase is above either limit. Decreases are only recorded.
        {t.isDefault && " These are the defaults."}
      </p>
      <div className="admin-form-row">
        <label className="admin-field"><span>Percentage above the approved amount</span><input className="input mono" inputMode="decimal" value={draft.percent} onChange={(e) => { setDraft({ ...draft, percent: e.target.value }); setResult(null); }}/></label>
        <label className="admin-field"><span>Or rand above it (R)</span><input className="input mono" inputMode="decimal" value={draft.zar} onChange={(e) => { setDraft({ ...draft, zar: e.target.value }); setResult(null); }}/></label>
      </div>
      {problem ? <div className="admin-field-error">{problem}</div>
        : <p className="admin-muted">Example: on an approved R 20 000, an increase above {fmtZar(Math.min(example, zar))} needs a decision.</p>}
      <Result result={result} testId="tolerance-result"/>
      <div className="admin-actions"><button type="submit" className="btn btn--secondary" disabled={!dirty || busy || Boolean(problem)}>{busy ? <><RunDot color="currentColor"/> Saving…</> : "Save tolerance"}</button></div>
    </form>
  );
}

/* Round 11: single sign-on status and who may still use a password (GET/PATCH /api/admin/sign-in). */
type SignIn = {
  sso: { enabled: boolean; label: string | null; issuer: string | null; provider: string | null; allowedDomains: string[]; redirectUri: string | null; problem: string | null };
  passwordSignIn: "allowed" | "administrators" | "off"; updatedAt: string | null; updatedBy: string | null;
};
const PASSWORD_CHOICES: Array<[SignIn["passwordSignIn"], string, string]> = [
  ["allowed", "Everyone with a password", "Passwords and single sign-on both work."],
  ["administrators", "Administrators only", "Everyone else signs in with single sign-on; administrators keep a password as a way in."],
  ["off", "Nobody", "Single sign-on only. If it stops working, passwords work again so nobody is locked out."],
];
function SignInSection() {
  const [v, setV] = useState<SignIn | null>(null);
  const [choice, setChoice] = useState<SignIn["passwordSignIn"]>("allowed");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const load = (x: SignIn) => { setV(x); setChoice(x.passwordSignIn); };
  useEffect(() => {
    let dead = false;
    apiJson<{ settings: SignIn }>("/api/admin/sign-in").then((j) => { if (!dead) load(j.settings); }).catch((e) => { if (!dead) setError(errorText(e, "The sign-in settings could not be loaded.")); });
    return () => { dead = true; };
  }, []);
  if (error) return <section className="card admin-card" aria-label="Sign-in"><div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{error}</div></div></section>;
  if (!v) return null;
  const sso = v.sso;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (choice === v.passwordSignIn) return;
    setBusy(true); setResult(null);
    try {
      const j = await send<{ settings: SignIn }>("/api/admin/sign-in", "PATCH", { passwordSignIn: choice, updatedAt: v.updatedAt });
      load(j.settings);
      setResult({ ok: true, message: "Saved. It applies to the next sign-in; nobody already signed in is signed out." });
    } catch (err) {
      if (err instanceof Changed && err.current) { load(err.current as SignIn); setResult({ ok: false, message: "Someone else changed this meanwhile; their setting is loaded." }); return; }
      setResult({ ok: false, message: err instanceof ApiError && err.code === "sso_not_configured" ? "Set up single sign-on first: passwords can only be restricted when it works." : errorText(err, "The sign-in setting could not be saved.") });
    } finally { setBusy(false); }
  };
  return (
    <form className="card admin-card admin-form" onSubmit={save} aria-label="Sign-in" data-testid="sign-in-settings" noValidate>
      <h2 className="caps-title">Sign-in</h2>
      <div className={`sso-status${sso.enabled ? " is-on" : ""}`} data-testid="sso-status">
        <Icon name={sso.enabled ? "check" : "lock"} size={14}/>
        <div>
          {sso.enabled
            ? <><strong>Single sign-on is on: “Sign in with {sso.label}”.</strong>
                <span>{sso.provider ? `${sso.provider} · ` : ""}<span className="mono">{sso.issuer}</span></span>
                {sso.allowedDomains.length > 0 && <span>Allowed e-mail domains: {sso.allowedDomains.join(", ")}. Only people who already have a Safiri account can sign in this way; none are created.</span>}
                {sso.redirectUri && <span>Redirect address registered with the provider: <span className="mono">{sso.redirectUri}</span></span>}</>
            : <><strong>Single sign-on is not set up.</strong>
                <span>{sso.problem ? `${sso.problem} ` : ""}It is configured on the server (issuer, client ID, client secret and allowed domains), not on this page. Google Workspace and Microsoft Entra ID are supported.</span></>}
        </div>
      </div>
      <fieldset className="sign-in-choices">
        <legend>Who may sign in with a password</legend>
        {PASSWORD_CHOICES.map(([key, label, help]) => (
          <label key={key} className="policy-check">
            <input type="radio" name="password-sign-in" value={key} checked={choice === key} disabled={key !== "allowed" && !sso.enabled} onChange={() => { setChoice(key); setResult(null); }}/>
            <span><strong>{label}</strong> <span className="admin-muted">{help}</span></span>
          </label>
        ))}
      </fieldset>
      <Result result={result} testId="sign-in-result"/>
      <div className="admin-actions"><button type="submit" className="btn btn--secondary" disabled={busy || choice === v.passwordSignIn}>{busy ? <><RunDot color="currentColor"/> Saving…</> : "Save sign-in setting"}</button></div>
    </form>
  );
}

/* W3 (G5): one e-mail a day to approvers with something waiting. */
type Digest = { enabled: boolean; hour: number; timeZone: string; updatedAt: string | null; updatedBy: string | null };
function DigestSection() {
  const [d, setD] = useState<Digest | null>(null);
  const [draft, setDraft] = useState({ enabled: false, hour: 7 });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const load = (v: Digest) => { setD(v); setDraft({ enabled: v.enabled, hour: v.hour }); };
  useEffect(() => {
    let dead = false;
    apiJson<{ settings: Digest }>("/api/admin/approval-digest").then((j) => { if (!dead) load(j.settings); }).catch((e) => { if (!dead) setError(errorText(e, "The digest setting could not be loaded.")); });
    return () => { dead = true; };
  }, []);
  if (error) return <section className="card admin-card" aria-label="Daily digest"><div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{error}</div></div></section>;
  if (!d) return null;
  const dirty = draft.enabled !== d.enabled || (draft.enabled && draft.hour !== d.hour);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty) return;
    setBusy(true); setResult(null);
    try {
      const j = await send<{ settings: Digest }>("/api/admin/approval-digest", "PATCH", { enabled: draft.enabled, ...(draft.enabled ? { hour: draft.hour } : {}), updatedAt: d.updatedAt });
      load(j.settings);
      setResult({ ok: true, message: j.settings.enabled ? `Saved. Approvers with something waiting get one e-mail a day at ${String(j.settings.hour).padStart(2, "0")}:00.` : "Saved. No daily digest is sent." });
    } catch (err) {
      if (err instanceof Changed && err.current) { load(err.current as Digest); setResult({ ok: false, message: "Someone else changed this meanwhile; their setting is loaded." }); return; }
      setResult({ ok: false, message: errorText(err, "The digest setting could not be saved.") });
    } finally { setBusy(false); }
  };
  return (
    <form className="card admin-card admin-form" onSubmit={save} aria-label="Daily approval digest" data-testid="approval-digest" noValidate>
      <h2 className="caps-title">Daily approval digest</h2>
      <p className="admin-intro">One e-mail a day to each approver who has something waiting: approvals (how long they have waited, which are overdue) and travel desk prices for their decision. People with nothing waiting get nothing. It has no decision links.</p>
      <label className="policy-check"><input type="checkbox" checked={draft.enabled} onChange={(e) => { setDraft({ ...draft, enabled: e.target.checked }); setResult(null); }}/><span>Send the daily digest</span></label>
      {draft.enabled && (
        <label className="admin-field" style={{ maxWidth: 240 }}><span>At (South African time)</span>
          <select className="input" value={draft.hour} onChange={(e) => { setDraft({ ...draft, hour: Number(e.target.value) }); setResult(null); }}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}
          </select>
        </label>
      )}
      <Result result={result} testId="digest-result"/>
      <div className="admin-actions"><button type="submit" className="btn btn--secondary" disabled={!dirty || busy}>{busy ? <><RunDot color="currentColor"/> Saving…</> : "Save digest setting"}</button></div>
    </form>
  );
}

/* ------------------------------------------------------------ */
/* Cost centres                                                   */
/* ------------------------------------------------------------ */

type CostCentre = {
  id: string; code: string; name: string | null; ownerId: string | null; ownerName: string | null; fiscalYear: number;
  financialYear?: { from: string; to: string; startMonth: number; label: string }; spentTripCount?: number;
  budgetZarFy: number; spentZarFy: number; committedZarFy?: number; remainingZarFy: number; utilisation: number | null; people: number;
  inUse: { people: number; trips: number }; updatedAt: string | null; updatedBy: string | null;
};
type CcDraft = { code: string; name: string; ownerId: string | null; budget: string; fiscalYear: string };
const ccDraft = (c?: CostCentre, year?: number): CcDraft => c
  ? { code: c.code, name: c.name ?? "", ownerId: c.ownerId, budget: String(c.budgetZarFy), fiscalYear: String(c.fiscalYear) }
  : { code: "", name: "", ownerId: null, budget: "", fiscalYear: String(year ?? new Date().getUTCFullYear()) };

function ccProblems(d: CcDraft): Record<string, string> {
  const out: Record<string, string> = {};
  if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(d.code.trim().toUpperCase())) out.code = "Enter a code of 2 to 40 letters, digits or hyphens, such as CC-OPS-JHB.";
  const budget = Number(d.budget.replace(/\s/g, "").replace(",", "."));
  if (!d.budget.trim() || !Number.isFinite(budget) || budget < 0) out.budget = "Enter the year's budget in rand (0 or more).";
  const year = Number(d.fiscalYear);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) out.fiscalYear = "Enter a year such as 2026.";
  return out;
}

export function AdminCostCentresPage() {
  const [list, setList] = useState<CostCentre[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<{ costCentres: CostCentre[] }>("/api/admin/cost-centres")
      .then((j) => { if (!dead) setList(j.costCentres); })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);

  const totals = useMemo(() => (list ?? []).reduce((t, c) => ({ budget: t.budget + c.budgetZarFy, spent: t.spent + c.spentZarFy }), { budget: 0, spent: 0 }), [list]);
  const done = (message: string) => { setEditing(null); setResult({ ok: true, message }); setReload((n) => n + 1); };

  const remove = async (c: CostCentre) => {
    setResult(null);
    try {
      await send(`/api/admin/cost-centres/${encodeURIComponent(c.id)}`, "DELETE");
      done(`Cost centre ${c.code} deleted.`);
    } catch (err) {
      setResult({ ok: false, message: err instanceof ApiError && err.code === "cost_centre_in_use"
        ? `${c.code} is still used by ${c.inUse.people} ${c.inUse.people === 1 ? "person" : "people"} and ${c.inUse.trips} trip${c.inUse.trips === 1 ? "" : "s"}, so it cannot be deleted. Move them to another cost centre first.`
        : errorText(err, "The cost centre could not be deleted.") });
    }
  };

  return (
    <div className="page">
      <PageHeader section="Administration · Finance" title="Cost centres">
        {list && <Chip>{list.length} cost centre{list.length === 1 ? "" : "s"}</Chip>}
      </PageHeader>
      <div className="page-scroll"><div className="page-content admin-content">
        {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
        {!list && error == null && <PageLoading label="Loading cost centres…"/>}
        {list && (
          <>
            <p className="admin-intro">
              Each person and trip is charged to a cost centre. The budget is for the financial year{list[0]?.financialYear ? ` (${list[0].financialYear.label} for the current year)` : ""}; spend is the simulated payments of the trips charged to it in that year, the same figure as Reports, and cannot be edited here.
              Trips are checked against the remaining budget when they are submitted.
            </p>
            <Result result={result} testId="cost-centres-result"/>
            <section className="card admin-table" aria-label="Cost centres">
              <table className="admin-grid-table">
                <thead><tr>
                  <th scope="col">Code</th><th scope="col">Name</th><th scope="col">Owner</th><th scope="col">Financial year</th>
                  <th scope="col" className="num">Budget</th><th scope="col" className="num">Spent</th><th scope="col" className="num">Left</th>
                  <th scope="col">Used</th><th scope="col" className="num">People</th><th scope="col"><span className="sr-only">Actions</span></th>
                </tr></thead>
                <tbody>
                  {list.map((c) => editing === c.id
                    ? <tr key={c.id}><td colSpan={10}><CostCentreForm centre={c} onCancel={() => setEditing(null)} onSaved={(m) => done(m)}/></td></tr>
                    : (
                      <tr key={c.id}>
                        <th scope="row" className="mono">{c.code}</th>
                        {/* W5: no name → the code alone (empty cell), never "No name". */}
                        <td>{c.name ?? ""}</td>
                        <td>{c.ownerName ?? <span className="admin-muted">No owner</span>}</td>
                        <td className="tnum"><span>FY {c.fiscalYear}</span>{c.financialYear && <small className="admin-cell-sub">{c.financialYear.label}</small>}</td>
                        <td className="num"><Rand amount={c.budgetZarFy}/></td>
                        <td className="num"><Rand amount={c.spentZarFy}/>{c.spentTripCount != null && <small className="admin-cell-sub">{c.spentTripCount} trip{c.spentTripCount === 1 ? "" : "s"}</small>}{c.committedZarFy ? <div className="admin-muted">+ <Rand amount={c.committedZarFy}/> approved, not paid</div> : null}</td>
                        <td className={`num${c.remainingZarFy < 0 ? " is-over" : ""}`}><Rand amount={c.remainingZarFy}/></td>
                        <td><BudgetBar share={c.utilisation}/></td>
                        <td className="num tnum">{c.people}</td>
                        <td className="admin-row-actions">
                          <button type="button" className="btn btn--ghost" aria-label={`Change ${c.code}`} onClick={() => { setEditing(c.id); setResult(null); }}><Icon name="edit" size={12}/></button>
                          <button type="button" className="btn btn--ghost" aria-label={`Delete ${c.code}`} title={c.inUse.people + c.inUse.trips > 0 ? "In use: move its people and trips first" : "Delete"} onClick={() => void remove(c)}><Icon name="trash" size={12}/></button>
                        </td>
                      </tr>
                    ))}
                  {list.length === 0 && <tr><td colSpan={10} className="admin-muted">No cost centres yet.</td></tr>}
                </tbody>
                {list.length > 0 && (
                  <tfoot><tr><th scope="row" colSpan={4}>All cost centres</th><td className="num"><Rand amount={totals.budget}/></td><td className="num"><Rand amount={totals.spent}/></td><td className="num"><Rand amount={totals.budget - totals.spent}/></td><td colSpan={3}/></tr></tfoot>
                )}
              </table>
            </section>
            {editing === "new"
              ? <section className="card admin-card"><h2 className="caps-title">New cost centre</h2><CostCentreForm year={list[0]?.fiscalYear} onCancel={() => setEditing(null)} onSaved={(m) => done(m)}/></section>
              : <button type="button" className="btn btn--secondary" onClick={() => { setEditing("new"); setResult(null); }}><Icon name="plus" size={12}/> Add cost centre</button>}
          </>
        )}
      </div></div>
    </div>
  );
}

function BudgetBar({ share }: { share: number | null }) {
  if (share == null) return <span className="admin-muted">No budget</span>;
  const pct = Math.round(share * 100);
  return (
    <span className={`budget-bar${share > 1 ? " is-over" : share > 0.85 ? " is-near" : ""}`} title={`${pct}% of the budget used`}>
      <span style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}/><em>{pct}%</em>
    </span>
  );
}

function CostCentreForm({ centre, year, onCancel, onSaved }: { centre?: CostCentre; year?: number; onCancel: () => void; onSaved: (message: string) => void }) {
  const [draft, setDraft] = useState<CcDraft>(() => ccDraft(centre, year));
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const lookup = useUsersById([draft.ownerId]);
  const problems = ccProblems(draft);
  const p = (key: string, apiKey = key) => (show && problems[key]) || (fieldError?.field === apiKey ? fieldError.message : null);
  const edit = (change: Partial<CcDraft>) => { setDraft((d) => ({ ...d, ...change })); setMessage(null); setFieldError(null); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (Object.keys(problems).length) { setShow(true); return; }
    const fields = {
      code: draft.code.trim().toUpperCase(), name: draft.name.trim() || null, ownerId: draft.ownerId,
      budgetZarFy: Number(draft.budget.replace(/\s/g, "").replace(",", ".")), fiscalYear: Number(draft.fiscalYear),
    };
    setSaving(true); setMessage(null);
    try {
      if (centre) {
        const was: Record<string, unknown> = { code: centre.code, name: centre.name ?? null, ownerId: centre.ownerId ?? null, budgetZarFy: centre.budgetZarFy, fiscalYear: centre.fiscalYear };
        const changes = Object.fromEntries(Object.entries(fields).filter(([k, v]) => was[k] !== v));
        if (Object.keys(changes).length === 0) { onSaved("Saved. Nothing had changed."); return; }
        await send(`/api/admin/cost-centres/${encodeURIComponent(centre.id)}`, "PATCH", { updatedAt: centre.updatedAt, ...changes });
        onSaved(`Cost centre ${fields.code} saved.`);
      } else {
        const body: Record<string, unknown> = { code: fields.code, budgetZarFy: fields.budgetZarFy, fiscalYear: fields.fiscalYear };
        if (fields.name) body.name = fields.name;
        if (fields.ownerId) body.ownerId = fields.ownerId;
        await send("/api/admin/cost-centres", "POST", body);
        onSaved(`Cost centre ${fields.code} added.`);
      }
    } catch (err) {
      if (err instanceof Changed) { setMessage("Someone else changed this cost centre after you opened it. Nothing was saved; cancel and open it again."); return; }
      if (err instanceof ApiError && err.field) setFieldError({ field: err.field, message: err.message });
      setMessage(errorText(err, "The cost centre could not be saved."));
    } finally { setSaving(false); }
  };

  return (
    <form className="admin-form cc-form" onSubmit={save} aria-label={centre ? `Change cost centre ${centre.code}` : "New cost centre"} noValidate>
      <div className="cc-form-grid">
        <label className="admin-field"><span>Code</span><input className="input mono" value={draft.code} maxLength={40} onChange={(e) => edit({ code: e.target.value.toUpperCase() })} aria-invalid={Boolean(p("code"))}/>{p("code") && <div className="admin-field-error">{p("code")}</div>}</label>
        <label className="admin-field"><span>Name (optional)</span><input className="input" value={draft.name} maxLength={120} onChange={(e) => edit({ name: e.target.value })}/></label>
        <label className="admin-field"><span>Budget for the year (R)</span><input className="input mono" inputMode="decimal" value={draft.budget} onChange={(e) => edit({ budget: e.target.value })} aria-invalid={Boolean(p("budget", "budgetZarFy"))}/>{p("budget", "budgetZarFy") && <div className="admin-field-error">{p("budget", "budgetZarFy")}</div>}</label>
        <label className="admin-field"><span>Financial year (the year it ends in)</span><input className="input mono" inputMode="numeric" value={draft.fiscalYear} maxLength={4} onChange={(e) => edit({ fiscalYear: e.target.value })} aria-invalid={Boolean(p("fiscalYear"))}/>{p("fiscalYear") && <div className="admin-field-error">{p("fiscalYear")}</div>}</label>
      </div>
      <PersonPicker label="Owner (optional)" value={draft.ownerId} person={lookup(draft.ownerId)} allowClear clearLabel="No owner" onChange={(u) => edit({ ownerId: u?.id ?? null })}/>
      {message && <div className="login-alert" role="alert"><Icon name="alert" size={14}/><div>{message}</div></div>}
      <div className="admin-actions">
        <button type="submit" className="btn btn--primary" disabled={saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : centre ? "Save cost centre" : "Add cost centre"}</button>
        <button type="button" className="btn btn--secondary" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------ */
/* Reference exchange rates                                       */
/* ------------------------------------------------------------ */

type Rate = { currency: string; date: string; zarPerUnit: number; note?: string | null };
type FxView = { rates: Rate[]; latest: Rate[]; lookbackDays: number; source: string; updatedAt: string | null; updatedBy: string | null; changed?: number };
const FX_CURRENCIES = ["USD", "EUR", "GBP", "KES", "NGN", "GHS", "BWP", "NAD", "LSL", "SZL", "MUR", "MZN", "ZMW", "TZS", "UGX", "RWF", "EGP", "MAD", "AED"];

export function AdminFxRatesPage({ today }: { today?: string }) {
  const [view, setView] = useState<FxView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState({ currency: "USD", date: today ?? new Date().toISOString().slice(0, 10), rate: "", note: "" });
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [changed, setChanged] = useState<FxView | null>(null);
  const [filter, setFilter] = useState("");
  const name = useName([view?.updatedBy, changed?.updatedBy]);

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<FxView>("/api/admin/fx-rates").then((j) => { if (!dead) setView(j); }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);

  const rate = Number(draft.rate.replace(/\s/g, "").replace(",", "."));
  const problems: Record<string, string> = {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) problems.date = "Choose the date the rate applies to.";
  if (!draft.rate.trim() || !Number.isFinite(rate) || rate <= 0) problems.rate = "Enter how many rand one unit buys, such as 18.25.";

  const patch = async (body: Record<string, unknown>, ok: (v: FxView) => string) => {
    if (!view) return;
    setSaving(true); setResult(null); setChanged(null);
    try {
      const next = await send<FxView>("/api/admin/fx-rates", "PATCH", { updatedAt: view.updatedAt, ...body });
      setView(next);
      setResult({ ok: true, message: ok(next) });
      return true;
    } catch (err) {
      if (err instanceof Changed) { setChanged(err.current as FxView); return false; }
      setResult({ ok: false, message: errorText(err, "The rates could not be saved.") });
      return false;
    } finally { setSaving(false); }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (Object.keys(problems).length) { setShow(true); return; }
    const okd = await patch({ set: [{ currency: draft.currency, date: draft.date, zarPerUnit: rate, ...(draft.note.trim() ? { note: draft.note.trim() } : {}) }] },
      () => `Saved: 1 ${draft.currency} = ${fmtZar(rate, { cents: "always" })} on ${fmtDay(draft.date)}.`);
    if (okd) { setDraft((d) => ({ ...d, rate: "", note: "" })); setShow(false); }
  };

  const shown = (view?.rates ?? []).filter((r) => !filter || r.currency === filter);

  return (
    <div className="page">
      <PageHeader section="Administration · Finance" title="Exchange rates">
        {view && <Chip>{view.latest.length} currenc{view.latest.length === 1 ? "y" : "ies"}</Chip>}
      </PageHeader>
      <div className="page-scroll"><div className="page-content admin-content">
        {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
        {!view && error == null && <PageLoading label="Loading exchange rates…"/>}
        {view && (
          <>
            <p className="admin-intro">
              The company&apos;s reference rates: how many rand one unit of a currency buys on a day. A receipt in another currency without a rand amount
              uses the latest rate on or before its date, if it is at most {view.lookbackDays} days older. Safiri does not fetch rates from any service.
              {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{name(view.updatedBy) ? ` by ${name(view.updatedBy)}` : ""}.</>}
            </p>
            {view.latest.length > 0 && (
              <ul className="fx-latest" aria-label="Latest rate per currency">
                {view.latest.map((r) => <li key={r.currency}><strong>1 {r.currency}</strong> = {fmtZar(r.zarPerUnit, { cents: "always" })}<small>{fmtDay(r.date)}</small></li>)}
              </ul>
            )}
            <form className="card admin-card fx-form" onSubmit={add} aria-label="Add a rate" noValidate>
              <h2 className="caps-title">Add or replace a rate</h2>
              <div className="fx-form-grid">
                <label className="admin-field"><span>Currency</span>
                  <select className="input" value={draft.currency} onChange={(e) => { setDraft({ ...draft, currency: e.target.value }); setResult(null); }}>
                    {FX_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label className="admin-field"><span>Date</span><input type="date" className="input" value={draft.date} onChange={(e) => setDraft({ ...draft, date: e.target.value })} aria-invalid={show && Boolean(problems.date)}/>{show && problems.date && <div className="admin-field-error">{problems.date}</div>}</label>
                <label className="admin-field"><span>Rand for 1 {draft.currency}</span><input className="input mono" inputMode="decimal" value={draft.rate} placeholder="18.25" onChange={(e) => setDraft({ ...draft, rate: e.target.value })} aria-invalid={show && Boolean(problems.rate)}/>{show && problems.rate && <div className="admin-field-error">{problems.rate}</div>}</label>
                <label className="admin-field"><span>Note (optional)</span><input className="input" value={draft.note} maxLength={200} placeholder="For example: bank statement of 30 Sept" onChange={(e) => setDraft({ ...draft, note: e.target.value })}/></label>
              </div>
              <p className="admin-muted">A rate for a currency and date that already exists is replaced. Receipts already converted keep the rate they were given until they are changed.</p>
              {changed && <ChangedNote who={name(changed.updatedBy)} at={changed.updatedAt} onReload={() => { setView(changed); setChanged(null); setResult(null); }}/>}
              <Result result={changed ? null : result} testId="fx-result"/>
              <div className="admin-actions"><button type="submit" className="btn btn--primary" disabled={saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save rate"}</button></div>
            </form>
            <section className="card admin-table" aria-label="All rates">
              <div className="admin-table-head">
                <h2 className="caps-title">All rates</h2>
                <label className="admin-inline-filter">Currency
                  <select className="input" value={filter} onChange={(e) => setFilter(e.target.value)}>
                    <option value="">All</option>{view.latest.map((r) => <option key={r.currency} value={r.currency}>{r.currency}</option>)}
                  </select>
                </label>
              </div>
              <table className="admin-grid-table">
                <thead><tr><th scope="col">Currency</th><th scope="col">Date</th><th scope="col" className="num">Rand for 1 unit</th><th scope="col">Note</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={`${r.currency}-${r.date}`}>
                      <th scope="row" className="mono">{r.currency}</th>
                      <td>{fmtDay(r.date)}</td>
                      <td className="num mono">{fmtZar(r.zarPerUnit, { cents: "always" })}</td>
                      <td>{r.note || <span className="admin-muted">—</span>}</td>
                      <td className="admin-row-actions">
                        <button type="button" className="btn btn--ghost" disabled={saving} aria-label={`Remove ${r.currency} rate of ${fmtDay(r.date)}`}
                          onClick={() => void patch({ remove: [{ currency: r.currency, date: r.date }] }, () => `Removed the ${r.currency} rate of ${fmtDay(r.date)}.`)}><Icon name="trash" size={12}/></button>
                      </td>
                    </tr>
                  ))}
                  {shown.length === 0 && <tr><td colSpan={5} className="admin-muted">No rates yet. Receipts in another currency then need their rand amount typed in.</td></tr>}
                </tbody>
              </table>
            </section>
          </>
        )}
      </div></div>
    </div>
  );
}

/* ------------------------------------------------------------ */
/* Audit trail                                                    */
/* ------------------------------------------------------------ */

type AuditEntry = {
  id: string; at: string; businessAt?: string | null; actorId: string | null; actorName: string | null; actorKind?: string | null;
  action: string; subjectKind: string | null; subjectId: string | null; payload?: unknown;
};
type AuditPage = { entries: AuditEntry[]; page: number; pageSize: number; total: number; actions: string[]; subjectKinds: string[]; chainOk?: boolean };
type AuditFilters = { action: string; subjectKind: string; subjectId: string; from: string; to: string; q: string };
const NO_AUDIT_FILTERS: AuditFilters = { action: "", subjectKind: "", subjectId: "", from: "", to: "", q: "" };
const AUDIT_PAGE = 50;

/** "admin:cost-centre:create" → "Admin · cost centre · create"; the raw action stays in the title. */
const actionWords = (action: string) => action.split(":").map((part, i) => { const w = part.replace(/-/g, " "); return i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w; }).join(" · ");
const SUBJECT_WORDS: Record<string, string> = { trip: "Trip", user: "Person", policy: "Policy", receipt: "Receipt", org: "Organisation", organization: "Organisation", notification: "Notification", session: "Sign-in" };

export function AdminAuditPage({ onOpenTrip }: { onOpenTrip?: (id: string) => void }) {
  const [draft, setDraft] = useState<AuditFilters>(NO_AUDIT_FILTERS);
  const [filters, setFilters] = useState<AuditFilters>(NO_AUDIT_FILTERS);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditPage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const dateProblem = draft.from && draft.to && draft.from > draft.to ? "The first day must be on or before the last day." : null;

  useEffect(() => {
    if (dateProblem || JSON.stringify(draft) === JSON.stringify(filters)) return;
    const typed = draft.q !== filters.q || draft.subjectId !== filters.subjectId;
    const timer = window.setTimeout(() => { setFilters(draft); setPage(1); }, typed ? 400 : 0);
    return () => window.clearTimeout(timer);
  }, [draft, filters, dateProblem]);

  useEffect(() => {
    let dead = false;
    setError(null);
    const q = new URLSearchParams({ page: String(page), pageSize: String(AUDIT_PAGE) });
    for (const [k, v] of Object.entries(filters)) if (v.trim()) q.set(k, v.trim());
    apiJson<AuditPage>(`/api/admin/audit?${q}`).then((j) => { if (!dead) setData(j); }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [filters, page, reload]);

  const first = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_AUDIT_FILTERS);
  const personIds = (data?.entries ?? []).filter((e) => e.subjectKind === "user" && e.subjectId).map((e) => e.subjectId);
  const personName = useName(personIds);
  const actionGroups = useMemo(() => [...new Set((data?.actions ?? []).map((a) => a.split(":")[0]))].sort(), [data?.actions]);

  return (
    <div className="page">
      <PageHeader section="Administration · System" title="Audit trail">
        {data && <Chip>{data.total.toLocaleString("en-ZA")} entr{data.total === 1 ? "y" : "ies"}</Chip>}
        {data?.chainOk === false && <Chip tone="rose" dot>Chain check failed</Chip>}
        {data?.chainOk === true && <Chip tone="savanna" dot>Chain intact</Chip>}
      </PageHeader>
      <div className="page-scroll"><div className="page-content admin-content">
        <p className="admin-intro">Everything people and Safiri did in this organisation, newest first. Read-only. Protected values (document numbers, legal names, dates of birth, secrets) show as [protected].</p>
        <form className="inbox-filters audit-filters" aria-label="Filter the audit trail" onSubmit={(e) => e.preventDefault()}>
          <label><span>Action</span>
            <select className="input" value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })}>
              <option value="">Any</option>
              {actionGroups.map((g) => <option key={`${g}:`} value={`${g}:`}>{actionWords(g)} (all)</option>)}
              {(data?.actions ?? []).map((a) => <option key={a} value={a}>{actionWords(a)}</option>)}
            </select>
          </label>
          <label><span>About</span>
            <select className="input" value={draft.subjectKind} onChange={(e) => setDraft({ ...draft, subjectKind: e.target.value })}>
              <option value="">Anything</option>{(data?.subjectKinds ?? []).map((k) => <option key={k} value={k}>{SUBJECT_WORDS[k] ?? k}</option>)}
            </select>
          </label>
          <label><span>Reference</span><input className="input mono" value={draft.subjectId} placeholder="TRIP-001825" onChange={(e) => setDraft({ ...draft, subjectId: e.target.value })}/></label>
          <label><span>From</span><input type="date" className="input" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })}/></label>
          <label><span>To</span><input type="date" className="input" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })}/></label>
          <label className="audit-search"><span>Search</span><input className="input" value={draft.q} placeholder="Name, reference or detail" onChange={(e) => setDraft({ ...draft, q: e.target.value })}/></label>
          {filtered && <div className="inbox-filter-actions"><button type="button" className="btn btn--ghost" onClick={() => { setDraft(NO_AUDIT_FILTERS); setFilters(NO_AUDIT_FILTERS); setPage(1); }}>Clear</button></div>}
          {dateProblem && <div className="admin-field-error inbox-filter-problem" role="alert">{dateProblem}</div>}
        </form>
        {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
        {!data && error == null && <PageLoading label="Loading the audit trail…"/>}
        {data && (
          <section className="card admin-table" aria-label="Audit entries" data-testid="audit-entries">
            <table className="admin-grid-table audit-table">
              <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">About</th><th scope="col"><span className="sr-only">Details</span></th></tr></thead>
              <tbody>
                {data.entries.map((e) => (
                  <AuditRow key={e.id} entry={e} subjectName={e.subjectKind === "user" ? personName(e.subjectId) : null} open={open === e.id} onToggle={() => setOpen(open === e.id ? null : e.id)} onOpenTrip={onOpenTrip}/>
                ))}
                {data.entries.length === 0 && <tr><td colSpan={5} className="admin-muted">{filtered ? "No entry matches these filters." : "Nothing recorded yet."}</td></tr>}
              </tbody>
            </table>
            <div className="admin-pager">
              <span>{data.total === 0 ? "0 entries" : `${first.toLocaleString("en-ZA")}–${last.toLocaleString("en-ZA")} of ${data.total.toLocaleString("en-ZA")}`}</span>
              <button type="button" className="btn btn--secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <button type="button" className="btn btn--secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          </section>
        )}
      </div></div>
    </div>
  );
}

function AuditRow({ entry, subjectName, open, onToggle, onOpenTrip }: { entry: AuditEntry; subjectName?: string | null; open: boolean; onToggle: () => void; onOpenTrip?: (id: string) => void }) {
  const who = entry.actorName ?? (entry.actorKind === "system" || entry.actorId === "SYSTEM" ? "Safiri" : entry.actorId ?? "—");
  const about: ReactNode = entry.subjectId
    ? (entry.subjectKind === "trip" && onOpenTrip && /^TRIP-/.test(entry.subjectId)
      ? <button type="button" className="link-button mono" onClick={() => onOpenTrip(entry.subjectId!)}>{entry.subjectId}</button>
      : subjectName ? <span title={entry.subjectId}>{subjectName}</span> : <span className="mono">{entry.subjectId}</span>)
    : null;
  const hasPayload = entry.payload != null && (typeof entry.payload !== "object" || Object.keys(entry.payload as object).length > 0);
  return (
    <>
      <tr>
        <td className="tnum">{formatDateTime(entry.at)}{entry.businessAt && entry.businessAt.slice(0, 10) !== entry.at.slice(0, 10) && <small className="admin-muted"> · business day {fmtDay(entry.businessAt)}</small>}</td>
        <td>{who}</td>
        <td title={entry.action}>{actionWords(entry.action)}</td>
        <td>{entry.subjectKind ? <span className="admin-muted">{SUBJECT_WORDS[entry.subjectKind] ?? entry.subjectKind} </span> : null}{about}</td>
        <td className="admin-row-actions">{hasPayload && <button type="button" className="btn btn--ghost" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} details of ${actionWords(entry.action)}`} onClick={onToggle}><Icon name={open ? "x" : "chevron"} size={12}/></button>}</td>
      </tr>
      {open && hasPayload && <tr className="audit-detail"><td colSpan={5}><pre>{JSON.stringify(entry.payload, null, 2)}</pre></td></tr>}
    </>
  );
}
