"use client";
/**
 * Round 12 (V4): the trip brief as form controls on the review page.
 *
 * Saves with the `update-brief` operation (POST /api/trips/{id}/advance,
 * args = only the changed fields; offers-vat.md "Round 12" Z4). A refusal is
 * 400 { code: "invalid_brief", field } and is shown beside that field.
 * Applying an edit re-plans the trip: the cart is chosen again and priced.
 *
 * Travellers: the people picker reads GET /api/people?q= (colleagues of the
 * organisation). Adding someone while seats are still "to be named" fills
 * one of those seats rather than adding a seat.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./atoms";
import { apiJson } from "./demo-context";

type Person = { id: string; name: string; department?: string | null; email?: string };
type BriefTrip = {
  id: string; ownerId: string; origin?: string | null; destination?: string | null; startDate?: string | null; endDate?: string | null;
  travellerIds?: string[]; unnamedTravellers?: number; brief?: { purpose?: string | null } | null; stage?: string;
  travellers?: Array<{ id: string; firstName?: string; lastName?: string; department?: string }>;
};
type Draft = { origin: string; destination: string; startDate: string; endDate: string; purpose: string; people: Person[]; unnamed: number };

const nameOf = (t: BriefTrip, id: string): Person => {
  const p = t.travellers?.find((u) => u.id === id);
  return { id, name: p ? [p.firstName, p.lastName].filter(Boolean).join(" ") || id : id, department: p?.department ?? null };
};
const draftOf = (t: BriefTrip): Draft => ({
  origin: t.origin ?? "", destination: t.destination ?? "", startDate: (t.startDate ?? "").slice(0, 10), endDate: (t.endDate ?? "").slice(0, 10),
  purpose: t.brief?.purpose ?? "", people: (t.travellerIds ?? [t.ownerId]).map((id) => nameOf(t, id)), unnamed: t.unnamedTravellers ?? 0,
});
const FIELD_OF: Record<string, keyof Draft> = { origin: "origin", destination: "destination", startDate: "startDate", endDate: "endDate", purpose: "purpose", travellerIds: "people", unnamedTravellers: "unnamed" };

export function BriefForm({ trip, onClose }: { trip: BriefTrip; onClose: () => void }) {
  const start = useMemo(() => draftOf(trip), [trip]);
  const [d, setD] = useState<Draft>(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ text: string; field: keyof Draft | null } | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setD((cur) => ({ ...cur, [k]: v })); if (error?.field === k) setError(null); };

  const changes: Record<string, unknown> = {};
  if (d.origin.trim() !== start.origin) changes.origin = d.origin.trim();
  if (d.destination.trim() !== start.destination) changes.destination = d.destination.trim();
  if (d.startDate !== start.startDate) changes.startDate = d.startDate;
  if (d.endDate !== start.endDate) changes.endDate = d.endDate;
  if (d.purpose.trim() !== start.purpose.trim()) changes.purpose = d.purpose.trim();
  const ids = d.people.map((p) => p.id);
  if (ids.join() !== start.people.map((p) => p.id).join()) changes.travellerIds = ids;
  if (d.unnamed !== start.unnamed) changes.unnamedTravellers = d.unnamed;
  const changed = Object.keys(changes).length > 0;
  const party = d.people.length + d.unnamed;

  const save = async () => {
    if (!changed || saving) return;
    setSaving(true);
    setError(null);
    try {
      const r = await fetch(`/api/trips/${trip.id}/advance`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ opKey: "update-brief", args: changes, expectedStage: trip.stage ?? "plan" }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setError({ text: j.error || `The trip could not be changed (HTTP ${r.status}).`, field: (j.field && FIELD_OF[j.field]) || null });
        return;
      }
      // The GET carries the names and the route preview the action response leaves out.
      const fresh = await apiJson<{ trip: BriefTrip; approvalPreview?: unknown }>(`/api/trips/${trip.id}`).catch(() => null);
      const next = fresh ? (fresh.approvalPreview ? { ...fresh.trip, approvalPreview: fresh.approvalPreview } : fresh.trip) : j.trip;
      if (next) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: next }));
      onClose();
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : String(e), field: null });
    } finally {
      setSaving(false);
    }
  };

  const err = (k: keyof Draft) => (error?.field === k ? <span className="brief-form-error" role="alert">{error.text}</span> : null);
  const today = new Date().toISOString().slice(0, 10);
  return (
    <form className="brief-form" data-testid="brief-form" onSubmit={(e) => { e.preventDefault(); void save(); }} aria-label="Change the trip details">
      <div className="brief-form-grid">
        <label className={error?.field === "origin" ? "is-invalid" : undefined}>
          <span>From</span>
          <input className="input" value={d.origin} onChange={(e) => set("origin", e.target.value)} placeholder="City or airport code" data-testid="brief-origin"/>
          {err("origin")}
        </label>
        <label className={error?.field === "destination" ? "is-invalid" : undefined}>
          <span>Destination</span>
          <input className="input" value={d.destination} onChange={(e) => set("destination", e.target.value)} placeholder="City or airport code" data-testid="brief-destination"/>
          {err("destination")}
        </label>
        <label className={error?.field === "startDate" ? "is-invalid" : undefined}>
          <span>Start</span>
          <input className="input" type="date" min={today} value={d.startDate} onChange={(e) => { const v = e.target.value; setD((cur) => ({ ...cur, startDate: v, endDate: cur.endDate && v && cur.endDate < v ? v : cur.endDate })); }} data-testid="brief-start"/>
          {err("startDate")}
        </label>
        <label className={error?.field === "endDate" ? "is-invalid" : undefined}>
          <span>End</span>
          <input className="input" type="date" min={d.startDate || today} value={d.endDate} onChange={(e) => set("endDate", e.target.value)} data-testid="brief-end"/>
          {err("endDate")}
        </label>
        <label className={`brief-form-wide${error?.field === "purpose" ? " is-invalid" : ""}`}>
          <span>Purpose</span>
          <input className="input" value={d.purpose} maxLength={200} onChange={(e) => set("purpose", e.target.value)} placeholder="Why the trip is needed" data-testid="brief-purpose"/>
          {err("purpose")}
        </label>
      </div>

      <fieldset className={`brief-form-people${error?.field === "people" || error?.field === "unnamed" ? " is-invalid" : ""}`}>
        <legend>Travellers · {party}</legend>
        <ul data-testid="brief-form-travellers">
          {d.people.map((p) => (
            <li key={p.id}>
              <span className="brief-traveller-name">{p.name}</span>
              {p.id === trip.ownerId && <span className="brief-traveller-tag">Requester</span>}
              {p.department && <span className="brief-traveller-sub">{p.department}</span>}
              <button type="button" className="btn btn--ghost btn--sm" aria-label={`Remove ${p.name}`} disabled={d.people.length + d.unnamed <= 1 || (d.people.length === 1 && d.unnamed === 0)}
                onClick={() => set("people", d.people.filter((x) => x.id !== p.id))}><Icon name="x" size={12}/></button>
            </li>
          ))}
          {Array.from({ length: d.unnamed }, (_, k) => (
            <li key={`seat-${k}`} className="is-unnamed" data-testid="brief-unnamed-seat">
              <span className="brief-traveller-name">To be named</span>
              <span className="brief-traveller-sub">Choose who below</span>
              <button type="button" className="btn btn--ghost btn--sm" aria-label="Remove this seat" onClick={() => set("unnamed", d.unnamed - 1)}><Icon name="x" size={12}/></button>
            </li>
          ))}
        </ul>
        <PeoplePicker exclude={ids} filling={d.unnamed > 0} onPick={(p) => setD((cur) => ({ ...cur, people: [...cur.people, p], unnamed: Math.max(0, cur.unnamed - 1) }))}/>
        {err("people") ?? err("unnamed")}
      </fieldset>

      {error && !error.field && <div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{error.text}</div></div>}
      <div className="brief-form-actions">
        <span className="admin-muted">{changed ? "Saving chooses the travel options again and re-prices the trip." : "Nothing changed yet."}</span>
        <button type="button" className="btn btn--ghost" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" className="btn btn--primary" disabled={!changed || saving} data-testid="brief-save">{saving ? "Saving…" : "Save changes"}</button>
      </div>
    </form>
  );
}

/** Search colleagues by name, e-mail or department. */
function PeoplePicker({ exclude, filling, onPick }: { exclude: string[]; filling: boolean; onPick: (p: Person) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Person[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setResults(null); return; }
    const mine = ++seq.current;
    const t = setTimeout(() => {
      apiJson<{ people: Person[] }>(`/api/people?q=${encodeURIComponent(text)}&limit=8`)
        .then((j) => { if (mine === seq.current) setResults(j.people); })
        .catch(() => { if (mine === seq.current) { setResults(null); setUnavailable(true); } });
    }, 200);
    return () => clearTimeout(t);
  }, [q]);
  if (unavailable) return <p className="admin-muted">Searching colleagues is not available here. Add people by name with Edit brief instead.</p>;
  const shown = (results ?? []).filter((p) => !exclude.includes(p.id));
  return (
    <div className="people-picker">
      <label>
        <span>{filling ? "Name a traveller to be named" : "Add a traveller"}</span>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, e-mail or department" data-testid="people-search" autoComplete="off"/>
      </label>
      {results && (
        <ul className="people-picker-results" data-testid="people-results">
          {shown.length === 0 && <li className="admin-muted">No one else matches “{q.trim()}”.</li>}
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => { onPick(p); setQ(""); setResults(null); }} data-testid="people-result">
                <strong>{p.name}</strong>
                <span className="admin-muted">{[p.department, p.email].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
