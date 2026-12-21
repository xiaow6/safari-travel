"use client";

/**
 * Administration → Policy → Destinations (GET/PUT /api/admin/destinations,
 * Navan study R13). Cities (IATA, 3 letters) or countries (ISO, 2 letters)
 * that are blocked, need extra approval, or carry an advisory. Saving
 * replaces the whole list; submitted trips keep the list they were checked
 * against.
 */

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CITIES } from "@/lib/agents/inventory-gen";
import { Chip, Icon, RunDot } from "./atoms";
import { ApiError, apiJson } from "./demo-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { formatDateTime, fullName, useUsersById } from "./admin-shared";
import { putVersioned, SettingsChangedError, SettingsChangedPanel } from "./settings-version";

type Level = "blocked" | "extra-approval" | "advisory";
type Row = { code: string; level: Level; note: string; advisory: string | null; scope: "city" | "country"; name: string; country: string | null; knownCountry: boolean };
type DestView = { configured: boolean; levels: Level[]; destinations: Row[]; updatedAt: string | null; updatedBy: string | null; changed?: boolean };
type DraftRow = { key: string; code: string; level: Level; note: string; advisory: string };

export const LEVEL_TEXT: Record<Level, { label: string; help: string; tone: string }> = {
  blocked: { label: "Blocked", help: "Trips there cannot be submitted.", tone: "rose" },
  "extra-approval": { label: "Extra approval", help: "Trips there go to a two-step approval, whatever the amount.", tone: "amber" },
  advisory: { label: "Advisory", help: "No restriction; the note and advice are shown.", tone: "brand" },
};

const toDraft = (v: DestView): DraftRow[] => v.destinations.map((d) => ({ key: d.code, code: d.code, level: d.level, note: d.note, advisory: d.advisory ?? "" }));
const body = (rows: DraftRow[]) => ({
  destinations: rows.map((r) => ({ code: r.code.trim().toUpperCase(), level: r.level, note: r.note.trim(), advisory: r.advisory.trim() || null })),
});

/** What another administrator's saved list changed, compared with the one this page started from. */
function destinationDifferences(from: DestView, to: DestView): string[] {
  const out: string[] = [];
  const a = new Map(from.destinations.map((d) => [d.code, d]));
  const b = new Map(to.destinations.map((d) => [d.code, d]));
  for (const [code, d] of b) if (!a.has(code)) out.push(`${code} added (${LEVEL_TEXT[d.level].label}).`);
  for (const [code] of a) if (!b.has(code)) out.push(`${code} removed.`);
  for (const [code, d] of b) {
    const old = a.get(code);
    if (!old) continue;
    if (old.level !== d.level) out.push(`${code}: ${LEVEL_TEXT[old.level].label} → ${LEVEL_TEXT[d.level].label}.`);
    else if (old.note !== d.note || (old.advisory ?? "") !== (d.advisory ?? "")) out.push(`${code}: note or advice changed.`);
  }
  return out;
}

/** What the code names, as far as the page can tell (the server checks it). */
function describe(code: string): string {
  const c = code.trim().toUpperCase();
  if (c.length === 3) return CITIES.find((city) => city.iata === c)?.name ?? "Unknown city code";
  if (c.length === 2) {
    const name = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }).of(c); } catch { return undefined; } })();
    return name && name !== c ? `${name} (whole country)` : "Country code";
  }
  return "";
}

function problemsOf(rows: DraftRow[]): Record<string, string> {
  const problems: Record<string, string> = {};
  const seen = new Set<string>();
  for (const r of rows) {
    const code = r.code.trim().toUpperCase();
    if (!/^[A-Z]{2,3}$/.test(code)) problems[r.key] = "Enter a 3-letter city code (for example LOS) or a 2-letter country code (for example NG).";
    else if (seen.has(code)) problems[r.key] = `${code} is listed twice.`;
    else if (!r.note.trim() || r.note.trim().length > 500) problems[r.key] = "Write a note of up to 500 characters; travellers and approvers see it.";
    seen.add(code);
  }
  return problems;
}

export const AdminDestinationsPage = () => {
  const [view, setView] = useState<DestView | null>(null);
  const [rows, setRows] = useState<DraftRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [conflict, setConflict] = useState<DestView | null>(null);
  const lookup = useUsersById([view?.updatedBy, conflict?.updatedBy]);

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<DestView>("/api/admin/destinations").then((j) => { if (!dead) { setView(j); setRows(toDraft(j)); } }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);

  const problems = useMemo(() => (rows ? problemsOf(rows) : {}), [rows]);
  const dirty = Boolean(view && rows && JSON.stringify(body(rows)) !== JSON.stringify(body(toDraft(view))));
  const edit = (key: string, change: Partial<DraftRow>) => { setRows((rs) => rs && rs.map((r) => (r.key === key ? { ...r, ...change } : r))); setResult(null); };
  const add = () => { setRows((rs) => [...(rs ?? []), { key: `new-${Date.now()}`, code: "", level: "advisory", note: "", advisory: "" }]); setResult(null); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!rows) return;
    if (Object.keys(problems).length) { setShowProblems(true); setResult({ ok: false, message: "Fix the highlighted rows, then save." }); return; }
    setSaving(true);
    setResult(null);
    setConflict(null);
    try {
      const next = await putVersioned<DestView>("/api/admin/destinations", body(rows), view?.updatedAt ?? null);
      setView(next);
      setRows(toDraft(next));
      setShowProblems(false);
      setResult({ ok: true, message: next.changed ? "Destinations saved. Trips submitted from now on are checked against this list; trips already submitted keep the list they were checked against." : "Saved. Nothing had changed." });
    } catch (err) {
      if (err instanceof SettingsChangedError) { setConflict(err.current as DestView); return; }
      const message = err instanceof Error ? err.message : "The destinations could not be saved.";
      setResult({ ok: false, message: err instanceof ApiError && err.status === 400 ? `Not saved: ${message}` : message });
    } finally {
      setSaving(false);
    }
  };

  const updatedBy = view?.updatedBy ? (lookup(view.updatedBy) ? fullName(lookup(view.updatedBy)!) : view.updatedBy) : null;
  const counts = view ? view.destinations.reduce((acc, d) => ({ ...acc, [d.level]: (acc[d.level] ?? 0) + 1 }), {} as Record<Level, number>) : null;

  return (
    <div className="page">
      <PageHeader section="Administration · Policy" title="Destinations">
        {counts && (view?.destinations.length ? (
          <>
            {counts.blocked ? <Chip tone="rose" dot>{counts.blocked} blocked</Chip> : null}
            {counts["extra-approval"] ? <Chip tone="amber" dot>{counts["extra-approval"]} extra approval</Chip> : null}
            {counts.advisory ? <Chip tone="brand" dot>{counts.advisory} advisory</Chip> : null}
          </>
        ) : <Chip>No restricted destinations</Chip>)}
      </PageHeader>
      <div className="page-scroll">
        <div className="page-content admin-content admin-policy">
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {view == null && error == null && <PageLoading label="Loading destinations…"/>}
          {view && rows && (
            <form onSubmit={save} aria-label="Restricted destinations" className="caps-form">
              <p className="admin-intro">
                Places your organisation restricts. A city row wins over its country&apos;s row. The note is shown to the traveller while planning and to the approver.
                {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{updatedBy ? ` by ${updatedBy}` : ""}.</>}
              </p>
              <ul className="dest-levels" aria-label="Levels">
                {(Object.keys(LEVEL_TEXT) as Level[]).map((level) => <li key={level}><Chip tone={LEVEL_TEXT[level].tone}>{LEVEL_TEXT[level].label}</Chip> {LEVEL_TEXT[level].help}</li>)}
              </ul>
              <section className="card caps-section" aria-labelledby="dest-list-title">
                <h2 id="dest-list-title" className="caps-title">Restricted destinations</h2>
                {rows.length === 0 && (
                  <p className="admin-muted">No destinations are restricted. Add one to block it, require a two-step approval, or show travellers an advisory.</p>
                )}
                {rows.length > 0 && (
                  <table className="caps-seasons dest-table">
                    <thead><tr><th scope="col">Code</th><th scope="col">Level</th><th scope="col">Note for travellers and approvers</th><th scope="col">Practical advice (optional)</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody>
                      {rows.map((r, i) => {
                        const label = r.code.trim().toUpperCase() || `row ${i + 1}`;
                        const problem = showProblems ? problems[r.key] : undefined;
                        return (
                          <tr key={r.key}>
                            <td>
                              <input className="input mono" value={r.code} maxLength={3} aria-label={`Destination ${i + 1} code`} placeholder="LOS or NG"
                                onChange={(e) => edit(r.key, { code: e.target.value.toUpperCase() })} aria-invalid={Boolean(problem)}/>
                              <span className="caps-id">{describe(r.code)}</span>
                            </td>
                            <td>
                              <select className="input" value={r.level} aria-label={`${label} level`} onChange={(e) => edit(r.key, { level: e.target.value as Level })}>
                                {(Object.keys(LEVEL_TEXT) as Level[]).map((level) => <option key={level} value={level}>{LEVEL_TEXT[level].label}</option>)}
                              </select>
                            </td>
                            <td>
                              <textarea className="input" rows={2} maxLength={500} value={r.note} aria-label={`${label} note`} onChange={(e) => edit(r.key, { note: e.target.value })}/>
                              {problem && <div className="admin-field-error" role="alert">{problem}</div>}
                            </td>
                            <td><textarea className="input" rows={2} maxLength={500} value={r.advisory} aria-label={`${label} advice`} placeholder="For example: confirm the hotel has backup power." onChange={(e) => edit(r.key, { advisory: e.target.value })}/></td>
                            <td><button type="button" className="btn btn--ghost" aria-label={`Remove ${label}`} onClick={() => { setRows((rs) => rs && rs.filter((x) => x.key !== r.key)); setResult(null); }}><Icon name="x" size={12}/></button></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
                <button type="button" className="btn btn--secondary" onClick={add}><Icon name="plus" size={12}/> Add destination</button>
              </section>
              <div className="policy-savebar">
                {conflict && view && (
                  <SettingsChangedPanel testId="destinations-result" updatedAt={conflict.updatedAt}
                    updatedBy={conflict.updatedBy ? (lookup(conflict.updatedBy) ? fullName(lookup(conflict.updatedBy)!) : conflict.updatedBy) : null}
                    differences={destinationDifferences(view, conflict)}
                    onReload={() => { setView(conflict); setRows(toDraft(conflict)); setConflict(null); setShowProblems(false); setResult({ ok: true, message: "Loaded the current destinations. Make your change again, then save." }); }}/>
                )}
                {result && !conflict && (
                  <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"} data-testid="destinations-result">
                    <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
                  </div>
                )}
                <div className="admin-actions">
                  <button type="submit" className="btn btn--primary" disabled={!dirty || saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save destinations"}</button>
                  <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setRows(toDraft(view)); setShowProblems(false); setResult(null); }}>Discard</button>
                  {!dirty && !result && <span className="admin-muted">No unsaved changes.</span>}
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
