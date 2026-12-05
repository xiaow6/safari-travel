"use client";

/**
 * Administration → Approval policy → "Approval due time"
 * (GET/PATCH /api/admin/approval-sla). How many working hours an approval may
 * wait before it shows as overdue in the approvals inbox, and whether the
 * approver gets one reminder. Nothing is ever decided automatically.
 */

import { useEffect, useState, type FormEvent } from "react";
import { Chip, Icon, RunDot } from "./atoms";
import { ApiError, apiJson } from "./demo-context";
import { formatDateTime, fullName, useUsersById } from "./admin-shared";

type SlaView = {
  enabled: boolean; workingHours: number | null; dayStartHour: number; dayEndHour: number; remind: boolean;
  timeZone: string; calendar: { note: string; holidayListYears: number[] }; automaticDecisions: false;
  updatedAt: string | null; updatedBy: string | null; changed?: boolean;
};
type Draft = { enabled: boolean; hours: string; start: number; end: number; remind: boolean };

const toDraft = (v: SlaView): Draft => ({ enabled: v.enabled, hours: v.workingHours != null ? String(v.workingHours) : "16", start: v.dayStartHour, end: v.dayEndHour, remind: v.remind });
const hourText = (h: number) => `${String(h).padStart(2, "0")}:00`;
const HOURS = Array.from({ length: 25 }, (_, h) => h);

export function ApprovalSlaSection() {
  const [view, setView] = useState<SlaView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const lookup = useUsersById([view?.updatedBy]);

  useEffect(() => {
    let dead = false;
    apiJson<SlaView>("/api/admin/approval-sla")
      .then((v) => { if (!dead) { setView(v); setDraft(toDraft(v)); } })
      .catch((e) => { if (!dead) setError(e instanceof Error ? e.message : "The due-time setting could not be loaded."); });
    return () => { dead = true; };
  }, []);

  if (error) return <section className="card policy-section" aria-label="Approval due time"><div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{error}</div></div></section>;
  if (!view || !draft) return null;

  const hours = Number(draft.hours.replace(",", "."));
  const hoursProblem = draft.enabled && (!Number.isFinite(hours) || hours <= 0 || hours > 720 || Math.round(hours * 4) !== hours * 4)
    ? "Enter working hours above 0 and at most 720, in quarter hours (for example 8 or 4.25)." : null;
  const dayProblem = draft.enabled && draft.end <= draft.start ? "The working day must end after it starts." : null;
  const base = toDraft(view);
  const dirty = draft.enabled !== base.enabled || (draft.enabled && (draft.hours !== base.hours || draft.start !== base.start || draft.end !== base.end || draft.remind !== base.remind));
  const edit = (change: Partial<Draft>) => { setDraft((d) => d && { ...d, ...change }); setResult(null); };
  const updatedBy = view.updatedBy ? (lookup(view.updatedBy) ? fullName(lookup(view.updatedBy)!) : view.updatedBy) : null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (hoursProblem || dayProblem || !dirty) return;
    setSaving(true);
    setResult(null);
    try {
      const body = draft.enabled ? { workingHours: hours, dayStartHour: draft.start, dayEndHour: draft.end, remind: draft.remind } : { workingHours: null };
      const next = await apiJson<SlaView>("/api/admin/approval-sla", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      setView(next);
      setDraft(toDraft(next));
      setResult({
        ok: true,
        message: !next.enabled
          ? "Due times are off. Approvals show how long they have waited, but none is marked overdue."
          : `Saved. An approval is overdue after ${next.workingHours} working hours${next.remind ? "; the approver then gets one reminder" : ""}. Approvals already waiting use the new time from now on.`,
      });
    } catch (err) {
      setResult({ ok: false, message: err instanceof ApiError || err instanceof Error ? err.message : "The due time could not be saved." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} aria-label="Approval due time" className="card policy-section sla-section" data-testid="approval-sla">
      <div className="finance-section-heading">
        <Icon name="clock" size={16} color="var(--brand)"/>
        <h2 className="section-label">Approval due time</h2>
        {view.enabled ? <Chip tone="savanna" dot>{view.workingHours} working hours</Chip> : <Chip>Off</Chip>}
      </div>
      <div className="policy-section-body">
        <p className="admin-help">
          An approval that waits longer than this shows as overdue in the approvals inbox. Safiri never approves, declines or passes a request on by itself: a person always decides.
          {view.updatedAt && <> Last changed {formatDateTime(view.updatedAt)}{updatedBy ? ` by ${updatedBy}` : ""}.</>}
        </p>
        <label className="policy-check">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => edit({ enabled: e.target.checked })}/>
          <span>Give approvals a due time</span>
        </label>
        <div className="sla-fields">
          <label>
            <span>Overdue after (working hours)</span>
            <input className="input mono tnum policy-small" inputMode="decimal" disabled={!draft.enabled} value={draft.hours} onChange={(e) => edit({ hours: e.target.value })} aria-invalid={Boolean(hoursProblem)}/>
          </label>
          <label>
            <span>Working day starts</span>
            <select className="input" disabled={!draft.enabled} value={draft.start} onChange={(e) => edit({ start: Number(e.target.value) })}>
              {HOURS.slice(0, 24).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
            </select>
          </label>
          <label>
            <span>Working day ends</span>
            <select className="input" disabled={!draft.enabled} value={draft.end} onChange={(e) => edit({ end: Number(e.target.value) })} aria-invalid={Boolean(dayProblem)}>
              {HOURS.slice(1).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
            </select>
          </label>
        </div>
        {hoursProblem && <div className="admin-field-error" role="alert">{hoursProblem}</div>}
        {dayProblem && <div className="admin-field-error" role="alert">{dayProblem}</div>}
        <label className="policy-check">
          <input type="checkbox" disabled={!draft.enabled} checked={draft.remind} onChange={(e) => edit({ remind: e.target.checked })}/>
          <span>Send the approver one reminder e-mail when an approval becomes overdue</span>
        </label>
        <p className="admin-help">Times are in {view.timeZone}. {view.calendar.note}</p>
        <div className="admin-actions">
          {result && (
            <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"} data-testid="sla-result">
              <Icon name={result.ok ? "check" : "alert"} size={14}/><div><strong>{result.message}</strong></div>
            </div>
          )}
          <button type="submit" className="btn btn--primary" disabled={!dirty || saving || Boolean(hoursProblem || dayProblem)}>{saving ? <><RunDot color="currentColor"/> Saving…</> : "Save due time"}</button>
          <button type="button" className="btn btn--secondary" disabled={!dirty || saving} onClick={() => { setDraft(toDraft(view)); setResult(null); }}>Discard</button>
        </div>
      </div>
    </form>
  );
}
