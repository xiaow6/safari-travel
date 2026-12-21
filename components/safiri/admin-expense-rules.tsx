"use client";

/**
 * Administration → Expense rules (GET/PATCH /api/admin/expense-rules).
 * Which rules screen expense receipts, and their thresholds. Only changed
 * rules are sent; decisions already made are kept.
 */

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Chip, Icon, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { AllowanceRatesSection } from "./admin-allowances";
import { formatDateTime, fullName, useUsersById } from "./admin-shared";

type ParamType = { type: "number"; min: number; max: number } | { type: "boolean" } | { type: "strings"; maxItems: number; maxLength: number };
type Rule = {
  id: string; title: string; description: string; severity: "high" | "medium" | "low"; suggestedAction: "approve" | "reject" | "request-info";
  enabled: boolean; params: Record<string, unknown>; defaults: { enabled: boolean; params: Record<string, unknown> };
  paramTypes: Record<string, ParamType>; source: string; needsFinanceConfirmation: string | null;
};
type RulesView = { rules: Rule[]; updatedAt: string | null; updatedBy: string | null; changed?: string[] };
/** Form values: numbers and word lists stay text while typed. */
type Draft = Record<string, { enabled: boolean; params: Record<string, string | boolean> }>;

const PARAM_LABELS: Record<string, string> = {
  mealsPerDayZar: "Meals per day (R)",
  hotelPerNightZar: "Hotel per night (R)",
  tolerancePct: "Allowed difference (%)",
  maxDaysAfterTrip: "Days allowed after the trip",
  minAmountZar: "From this amount (R)",
  keywords: "Words that suggest a personal expense",
  noInvoiceUpToZar: "No tax invoice needed up to (R)",
  fullInvoiceAboveZar: "Full tax invoice above (R)",
  weekends: "Weekends",
  publicHolidays: "Public holidays",
};
const paramLabel = (key: string) => PARAM_LABELS[key] ?? key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
const SUGGESTION: Record<Rule["suggestedAction"], string> = { approve: "Suggests approve", reject: "Suggests reject", "request-info": "Suggests asking the employee" };
const SEVERITY_TONE = { high: "rose", medium: "amber", low: "brand" } as const;

const toDraft = (rules: Rule[]): Draft => Object.fromEntries(rules.map((rule) => [rule.id, {
  enabled: rule.enabled,
  params: Object.fromEntries(Object.entries(rule.paramTypes).map(([key, spec]) => {
    const value = rule.params[key];
    return [key, spec.type === "boolean" ? Boolean(value) : spec.type === "strings" ? (Array.isArray(value) ? value.join(", ") : "") : String(value ?? "")];
  })),
}]));

/** PATCH body of changed rules, or problems by "rule.param". */
function diff(draft: Draft, rules: Rule[]): { body: Record<string, { enabled?: boolean; params?: Record<string, unknown> }>; problems: Record<string, string> } {
  const body: Record<string, { enabled?: boolean; params?: Record<string, unknown> }> = {};
  const problems: Record<string, string> = {};
  for (const rule of rules) {
    const entry = draft[rule.id];
    const change: { enabled?: boolean; params?: Record<string, unknown> } = {};
    if (entry.enabled !== rule.enabled) change.enabled = entry.enabled;
    for (const [key, spec] of Object.entries(rule.paramTypes)) {
      const raw = entry.params[key];
      let value: unknown;
      if (spec.type === "boolean") value = raw;
      else if (spec.type === "number") {
        const n = Number(String(raw).replace(/[\s,]/g, ""));
        if (String(raw).trim() === "" || !Number.isFinite(n) || n < spec.min || n > spec.max) { problems[`${rule.id}.${key}`] = `Enter a number from ${spec.min.toLocaleString("en-ZA")} to ${spec.max.toLocaleString("en-ZA")}.`; continue; }
        value = n;
      } else {
        const words = String(raw).split(",").map((w) => w.trim()).filter(Boolean);
        if (words.length > spec.maxItems || words.some((w) => w.length > spec.maxLength)) { problems[`${rule.id}.${key}`] = `Up to ${spec.maxItems} words of at most ${spec.maxLength} characters, separated by commas.`; continue; }
        value = words;
      }
      if (JSON.stringify(value) !== JSON.stringify(rule.params[key])) (change.params ??= {})[key] = value;
    }
    if (Object.keys(change).length) body[rule.id] = change;
  }
  return { body, problems };
}

export const AdminExpenseRulesPage = () => {
  const [view, setView] = useState<RulesView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const lookup = useUsersById([view?.updatedBy]);

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<RulesView>("/api/admin/expense-rules").then((j) => { if (!dead) { setView(j); setDraft(toDraft(j.rules)); } }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);

  const { body, problems } = useMemo(() => (view && draft ? diff(draft, view.rules) : { body: {}, problems: {} }), [view, draft]);
  const dirty = Object.keys(body).length > 0 || Object.keys(problems).length > 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!view) return;
    if (Object.keys(problems).length) { setShowProblems(true); setResult({ ok: false, message: "Fix the highlighted values, then save." }); return; }
    if (!Object.keys(body).length) return;
    setSaving(true);
    setResult(null);
    try {
      const next = await apiJson<RulesView>("/api/admin/expense-rules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ rules: body }) });
      setView(next);
      setDraft(toDraft(next.rules));
      setShowProblems(false);
      setResult({ ok: true, message: `Expense rules saved. New claims, and receipts re-checked after an employee's answer, use these settings; decisions already made stay as they are.` });
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : "The rules could not be saved." });
    } finally {
      setSaving(false);
    }
  };

  const edit = (id: string, change: Partial<Draft[string]>) => { setDraft((d) => d && ({ ...d, [id]: { ...d[id], ...change, params: { ...d[id].params, ...(change.params ?? {}) } } })); setResult(null); };
  const enabledCount = view ? view.rules.filter((r) => r.enabled).length : 0;
  const updatedBy = view?.updatedBy ? (lookup(view.updatedBy) ? fullName(lookup(view.updatedBy)!) : view.updatedBy) : null;

  return (
    <div className="page">
      <PageHeader section="Administration" title="Expense rules">
        {view && <Chip tone="savanna" dot>{enabledCount} of {view.rules.length} on</Chip>}
      </PageHeader>
      <div className="page-scroll">
        <div className="page-content admin-content admin-policy">
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {view == null && error == null && <PageLoading label="Loading expense rules…"/>}
          {view && draft && (
            <form onSubmit={save} aria-label="Expense rules">
              <p className="admin-intro">
                Expense receipts that match a switched-on rule wait for finance on the Expense review page; the rest pass automatically. A rule only suggests a decision: finance decides.
                {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{updatedBy ? ` by ${updatedBy}` : ""}.</>}
              </p>
              {view.rules.map((rule) => {
                const entry = draft[rule.id];
                return (
                  <section key={rule.id} className={`card rule-card${entry.enabled ? "" : " is-off"}`} aria-labelledby={`rule-title-${rule.id}`}>
                    <div className="rule-card-head">
                      <label className="rule-toggle">
                        <input type="checkbox" checked={entry.enabled} onChange={(e) => edit(rule.id, { enabled: e.target.checked })} aria-label={`${rule.title}: on`}/>
                        <h2 id={`rule-title-${rule.id}`}>{rule.title}</h2>
                      </label>
                      <Chip tone={SEVERITY_TONE[rule.severity]}>{rule.severity} priority</Chip>
                      <Chip>{SUGGESTION[rule.suggestedAction]}</Chip>
                      {!entry.enabled && <Chip>Off</Chip>}
                    </div>
                    <p className="rule-desc">{rule.description}</p>
                    {Object.keys(rule.paramTypes).length > 0 && (
                      <div className="rule-params">
                        {Object.entries(rule.paramTypes).map(([key, spec]) => {
                          const id = `param-${rule.id}-${key}`;
                          const problem = showProblems ? problems[`${rule.id}.${key}`] : undefined;
                          return (
                            <div key={key} className={`rule-param${spec.type === "strings" ? " is-wide" : ""}`}>
                              {spec.type === "boolean" ? (
                                <label className="policy-check"><input id={id} type="checkbox" disabled={!entry.enabled} checked={Boolean(entry.params[key])} onChange={(e) => edit(rule.id, { params: { [key]: e.target.checked } })}/><span>{paramLabel(key)}</span></label>
                              ) : (
                                <>
                                  <label htmlFor={id}>{paramLabel(key)}</label>
                                  {spec.type === "strings"
                                    ? <textarea id={id} className="input" rows={2} disabled={!entry.enabled} value={String(entry.params[key])} onChange={(e) => edit(rule.id, { params: { [key]: e.target.value } })} aria-invalid={Boolean(problem)}/>
                                    : <input id={id} className="input mono tnum" inputMode="decimal" disabled={!entry.enabled} value={String(entry.params[key])} onChange={(e) => edit(rule.id, { params: { [key]: e.target.value } })} aria-invalid={Boolean(problem)}/>}
                                  <span className="admin-help">Default {spec.type === "strings" ? `${(rule.defaults.params[key] as string[] | undefined)?.length ?? 0} words` : String(rule.defaults.params[key])}</span>
                                </>
                              )}
                              {problem && <div className="admin-field-error" role="alert">{problem}</div>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <details className="rule-source">
                      <summary>Basis</summary>
                      <p>{rule.source}</p>
                      {rule.needsFinanceConfirmation && <p><strong>Finance to confirm:</strong> {rule.needsFinanceConfirmation}</p>}
                    </details>
                  </section>
                );
              })}
              <div className="policy-savebar">
                {result && (
                  <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"}>
                    <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
                  </div>
                )}
                <div className="admin-actions">
                  <button type="submit" className="btn btn--primary" disabled={!dirty || saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save changes"}</button>
                  <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setDraft(toDraft(view.rules)); setShowProblems(false); setResult(null); }}>Discard</button>
                  {!dirty && !result && <span className="admin-muted">No unsaved changes.</span>}
                </div>
              </div>
            </form>
          )}
          {view && <AllowanceRatesSection/>}
        </div>
      </div>
    </div>
  );
};
