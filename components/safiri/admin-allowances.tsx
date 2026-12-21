"use client";

/**
 * Administration → Expense rules → "Allowance rates"
 * (GET/PATCH /api/admin/allowances). The organisation's per-diem and mileage
 * rates, each from an effective date. Safiri ships none: the page carries the
 * server's "Confirm against the current SARS table" label, and the examples
 * are shown apart, marked as examples, and never filled into the form.
 */

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Chip, Icon, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { formatDateTime, fullName, useUsersById } from "./admin-shared";

type PerDiemRate = { effectiveFrom: string; amountZarPerDay: number; note?: string };
type MileageRate = { effectiveFrom: string; ratePerKmZar: number; note?: string };
type AllowancesView = {
  label: string; notice: string;
  perDiem: { domestic: PerDiemRate[]; international: PerDiemRate[] };
  mileage: MileageRate[];
  configured: { perDiemDomestic: boolean; perDiemInternational: boolean; mileage: boolean };
  updatedAt: string | null; updatedBy: string | null;
  examples: { label: string; perDiem: { domestic: PerDiemRate[]; international: PerDiemRate[] }; mileage: MileageRate[] };
  changed?: string[];
};
type ListKey = "domestic" | "international" | "mileage";
type Row = { key: number; from: string; amount: string; note: string };
type Draft = Record<ListKey, Row[]>;

const LISTS: Array<{ key: ListKey; title: string; unit: string; places: number; help: string }> = [
  { key: "domestic", title: "Per diem, South Africa", unit: "R per day", places: 2, help: "Daily allowance for days spent away in South Africa." },
  { key: "international", title: "Per diem, outside South Africa", unit: "R per day", places: 2, help: "Daily allowance for days spent away outside South Africa." },
  { key: "mileage", title: "Mileage", unit: "R per km", places: 3, help: "Business use of a private vehicle, per kilometre." },
];
const CHANGED_TEXT: Record<string, string> = { "perDiem.domestic": "Per diem, South Africa", "perDiem.international": "Per diem, outside South Africa", mileage: "Mileage" };

let nextKey = 1;
const rowsOf = (rates: Array<PerDiemRate | MileageRate>): Row[] => rates.map((r) => ({
  key: nextKey++, from: r.effectiveFrom, amount: String("amountZarPerDay" in r ? r.amountZarPerDay : r.ratePerKmZar), note: r.note ?? "",
}));
const toDraft = (v: AllowancesView): Draft => ({ domestic: rowsOf(v.perDiem.domestic), international: rowsOf(v.perDiem.international), mileage: rowsOf(v.mileage) });
const stored = (v: AllowancesView, key: ListKey) => key === "mileage" ? v.mileage : v.perDiem[key];

/** The list as the server wants it, or a problem per row key. */
function parse(rows: Row[], key: ListKey, places: number): { rates: Array<Record<string, unknown>>; problems: Record<number, string> } {
  const problems: Record<number, string> = {};
  const seen = new Set<string>();
  const rates: Array<Record<string, unknown>> = [];
  const max = key === "mileage" ? 1_000 : 100_000;
  for (const row of rows) {
    const amount = Number(row.amount.replace(/[\s,]/g, ""));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.from)) { problems[row.key] = "Choose the date this rate applies from."; continue; }
    if (seen.has(row.from)) { problems[row.key] = "Two rates start on the same day."; continue; }
    if (row.amount.trim() === "" || !Number.isFinite(amount) || amount <= 0 || amount > max || Math.abs(amount * 10 ** places - Math.round(amount * 10 ** places)) > 1e-6) {
      problems[row.key] = `Enter an amount above 0 and at most ${max.toLocaleString("en-ZA")}, with at most ${places} decimals.`; continue;
    }
    if (row.note.length > 200) { problems[row.key] = "The note can be at most 200 characters."; continue; }
    seen.add(row.from);
    rates.push({ effectiveFrom: row.from, [key === "mileage" ? "ratePerKmZar" : "amountZarPerDay"]: amount, ...(row.note.trim() ? { note: row.note.trim() } : {}) });
  }
  rates.sort((a, b) => String(a.effectiveFrom).localeCompare(String(b.effectiveFrom)));
  return { rates, problems };
}

export function AllowanceRatesSection() {
  const [view, setView] = useState<AllowancesView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const lookup = useUsersById([view?.updatedBy]);

  useEffect(() => {
    let dead = false;
    apiJson<AllowancesView>("/api/admin/allowances")
      .then((v) => { if (!dead) { setView(v); setDraft(toDraft(v)); } })
      .catch((e) => { if (!dead) setError(e instanceof Error ? e.message : "The allowance rates could not be loaded."); });
    return () => { dead = true; };
  }, []);

  const parsed = useMemo(() => {
    if (!view || !draft) return null;
    return Object.fromEntries(LISTS.map(({ key, places }) => {
      const p = parse(draft[key], key, places);
      const changed = JSON.stringify(p.rates) !== JSON.stringify(stored(view, key).map((r) => ({ ...r })));
      return [key, { ...p, changed }];
    })) as Record<ListKey, { rates: Array<Record<string, unknown>>; problems: Record<number, string>; changed: boolean }>;
  }, [view, draft]);

  if (error) return <section className="card policy-section" aria-label="Allowance rates"><div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{error}</div></div></section>;
  if (!view || !draft || !parsed) return null;

  const problemCount = LISTS.reduce((n, { key }) => n + Object.keys(parsed[key].problems).length, 0);
  const dirty = LISTS.some(({ key }) => parsed[key].changed) || problemCount > 0;
  const updatedBy = view.updatedBy ? (lookup(view.updatedBy) ? fullName(lookup(view.updatedBy)!) : view.updatedBy) : null;
  const editRow = (list: ListKey, key: number, change: Partial<Row>) => { setDraft((d) => d && { ...d, [list]: d[list].map((r) => r.key === key ? { ...r, ...change } : r) }); setResult(null); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (problemCount) { setShowProblems(true); setResult({ ok: false, message: "Fix the highlighted rates, then save." }); return; }
    const body: Record<string, unknown> = {};
    const perDiem: Record<string, unknown> = {};
    if (parsed.domestic.changed) perDiem.domestic = parsed.domestic.rates;
    if (parsed.international.changed) perDiem.international = parsed.international.rates;
    if (Object.keys(perDiem).length) body.perDiem = perDiem;
    if (parsed.mileage.changed) body.mileage = parsed.mileage.rates;
    if (!Object.keys(body).length) return;
    setSaving(true);
    setResult(null);
    try {
      const next = await apiJson<AllowancesView>("/api/admin/allowances", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      setView(next);
      setDraft(toDraft(next));
      setShowProblems(false);
      const names = (next.changed ?? []).map((c) => CHANGED_TEXT[c] ?? c);
      setResult({ ok: true, message: `${names.length ? `Saved: ${names.join(", ")}.` : "Saved."} New allowance lines use these rates; lines already on a claim keep the rate they were worked out with.` });
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : "The rates could not be saved." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} aria-label="Allowance rates" className="card policy-section allowance-section" data-testid="allowance-rates">
      <div className="finance-section-heading">
        <Icon name="receipt" size={16} color="var(--brand)"/>
        <h2 className="section-label">Allowance rates</h2>
        <Chip tone="amber" dot>{view.label}</Chip>
      </div>
      <div className="policy-section-body">
        <p className="admin-help">
          {view.notice}
          {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{updatedBy ? ` by ${updatedBy}` : ""}.</>}
        </p>
        {LISTS.map(({ key, title, unit, help }) => (
          <fieldset key={key} className="allowance-list" aria-label={title}>
            <legend>{title} {stored(view, key).length === 0 && <Chip>No rate yet: employees cannot claim this</Chip>}</legend>
            <p className="admin-help">{help}</p>
            {draft[key].length > 0 && (
              <div className="allowance-rows">
                <div className="allowance-row allowance-row--head" aria-hidden><span>Applies from</span><span>{unit}</span><span>Note</span><span/></div>
                {draft[key].map((row, i) => {
                  const problem = showProblems ? parsed[key].problems[row.key] : undefined;
                  const n = i + 1;
                  return (
                    <div key={row.key}>
                      <div className="allowance-row">
                        <input type="date" className="input" aria-label={`${title} rate ${n} applies from`} value={row.from} onChange={(e) => editRow(key, row.key, { from: e.target.value })}/>
                        <input className="input mono tnum" inputMode="decimal" aria-label={`${title} rate ${n} ${unit}`} value={row.amount} onChange={(e) => editRow(key, row.key, { amount: e.target.value })} aria-invalid={Boolean(problem)}/>
                        <input className="input" aria-label={`${title} rate ${n} note`} maxLength={200} value={row.note} onChange={(e) => editRow(key, row.key, { note: e.target.value })}/>
                        <button type="button" className="btn btn--ghost btn--sm" aria-label={`Remove ${title} rate ${n}`} onClick={() => { setDraft((d) => d && { ...d, [key]: d[key].filter((r) => r.key !== row.key) }); setResult(null); }}><Icon name="x" size={12}/></button>
                      </div>
                      {problem && <div className="admin-field-error" role="alert">{problem}</div>}
                    </div>
                  );
                })}
              </div>
            )}
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setDraft((d) => d && { ...d, [key]: [...d[key], { key: nextKey++, from: "", amount: "", note: "" }] }); setResult(null); }}>
              <Icon name="plus" size={12}/> Add a {key === "mileage" ? "mileage" : "per-diem"} rate
            </button>
          </fieldset>
        ))}
        <div className="allowance-examples" data-testid="allowance-examples" aria-label="Examples">
          <strong>{view.examples.label}</strong>
          <ul>
            {view.examples.perDiem.domestic.map((r) => <li key={`d${r.effectiveFrom}`}>Per diem, South Africa: from {r.effectiveFrom}, R {r.amountZarPerDay} per day</li>)}
            {view.examples.perDiem.international.map((r) => <li key={`i${r.effectiveFrom}`}>Per diem, outside South Africa: from {r.effectiveFrom}, R {r.amountZarPerDay} per day</li>)}
            {view.examples.mileage.map((r) => <li key={`m${r.effectiveFrom}`}>Mileage: from {r.effectiveFrom}, R {r.ratePerKmZar} per km</li>)}
          </ul>
          <span>These only show the format. They are never saved or used.</span>
        </div>
        <div className="admin-actions">
          {result && (
            <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"} data-testid="allowance-result">
              <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
            </div>
          )}
          <button type="submit" className="btn btn--primary" disabled={!dirty || saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save rates"}</button>
          <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setDraft(toDraft(view)); setShowProblems(false); setResult(null); }}>Discard</button>
        </div>
      </div>
    </form>
  );
}
