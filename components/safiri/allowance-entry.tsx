"use client";

/**
 * Per-diem and mileage lines on an open expense claim
 * (POST /api/expenses/allowances). The amount is worked out by the server
 * from the organisation's rates; the person never types it. A line cannot be
 * changed (PATCH answers 409 allowance_line): remove it and add it again.
 */

import { useState, type FormEvent } from "react";
import { Icon, RunDot } from "./atoms";
import { useAuth } from "./auth-context";
import { useBusinessNow } from "./policy-display";

export type AllowanceDetails =
  | { kind: "per-diem"; region: "domestic" | "international"; days: Array<{ date: string; rateZar: number; effectiveFrom: string }> }
  | { kind: "mileage"; date: string; distanceKm: number; route: string; vehicle: string; ratePerKmZar: number; effectiveFrom: string };

type AllowanceTrip = { id: string; ownerId?: string; startDate?: string | null; endDate?: string | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Saved = { receipt: any; item?: any; tripTotalZar?: number | null; rechecked?: string[]; notice?: string };

const zar = (n: number) => `R ${n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One line under the row: how the server worked the amount out. */
export function allowanceSummary(a: AllowanceDetails): string {
  if (a.kind === "mileage") return `${a.distanceKm} km × R ${a.ratePerKmZar} per km (rate from ${a.effectiveFrom}) · ${a.route} · ${a.vehicle}`;
  const rates = [...new Set(a.days.map((d) => d.rateZar))];
  const region = a.region === "domestic" ? "South Africa" : "outside South Africa";
  return `${a.days.length} day${a.days.length === 1 ? "" : "s"} ${region} at ${rates.map((r) => zar(r)).join(" / ")} per day (${a.days[0]?.date}${a.days.length > 1 ? ` to ${a.days[a.days.length - 1].date}` : ""})`;
}

function tripDays(trip: AllowanceTrip): string[] {
  const first = (trip.startDate ?? "").slice(0, 10);
  const last = (trip.endDate || trip.startDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || !/^\d{4}-\d{2}-\d{2}$/.test(last) || last < first) return [];
  const days: string[] = [];
  for (let ms = Date.parse(`${first}T00:00:00Z`); ms <= Date.parse(`${last}T00:00:00Z`) && days.length < 366; ms += 86_400_000) days.push(new Date(ms).toISOString().slice(0, 10));
  return days;
}

const ERROR_TEXT: Record<string, string> = {
  no_rate: "Your organisation has no allowance rate for this yet, so the amount cannot be worked out. Ask an administrator to enter the rate (Administration → Expense rules → Allowance rates).",
  per_diem_overlap: "A per diem is already on this claim for some of these days. Untick those days, or remove the earlier line first.",
  no_trip_dates: "This claim has no trip dates, so a per diem cannot be worked out. Add mileage or a receipt instead.",
};

export function AllowanceForm({ trip, onSaved, onCancel, onClosed }: {
  trip: AllowanceTrip; onSaved: (saved: Saved) => void; onCancel: () => void; onClosed: (code: string, message: string) => void;
}) {
  const { sessionRequired } = useAuth();
  const today = new Date(useBusinessNow()).toISOString().slice(0, 10);
  const days = tripDays(trip);
  const pastDays = days.filter((d) => d <= today);
  const [kind, setKind] = useState<"per-diem" | "mileage">(days.length ? "per-diem" : "mileage");
  const [picked, setPicked] = useState<string[]>(pastDays);
  const [region, setRegion] = useState<"" | "domestic" | "international">("");
  const [date, setDate] = useState(pastDays[0] ?? today);
  const [km, setKm] = useState("");
  const [route, setRoute] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problems: Record<string, string> = {};
    const body: Record<string, unknown> = { tripId: trip.id, kind };
    if (kind === "per-diem") {
      if (days.length && picked.length === 0) problems.dates = "Tick at least one day.";
      if (days.length && picked.length !== days.length) body.dates = [...picked].sort();
      if (region) body.region = region;
    } else {
      const distance = Number(km.replace(",", "."));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) problems.date = "Choose the date of the drive.";
      else if (date > today) problems.date = `The date cannot be after today (${today}).`;
      if (!Number.isFinite(distance) || distance <= 0 || distance > 5000 || Math.round(distance * 10) !== distance * 10) problems.distanceKm = "Enter the distance in km, above 0 and at most 5,000, with at most one decimal.";
      if (route.trim().length < 3) problems.route = "Say where you drove from and to.";
      if (!vehicle.trim()) problems.vehicle = "Say which vehicle you used.";
      Object.assign(body, { date, distanceKm: distance, route: route.trim(), vehicle: vehicle.trim() });
    }
    if (description.trim()) body.description = description.trim();
    if (!sessionRequired && trip.ownerId) body.actorId = trip.ownerId;
    setErrors(problems);
    setFormError(null);
    if (Object.keys(problems).length) { setFormError("Check the highlighted fields."); return; }
    setSaving(true);
    try {
      const response = await fetch("/api/expenses/allowances", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const json = await response.json().catch(() => null);
      if (response.ok && json?.receipt) { onSaved(json as Saved); return; }
      const message: string = json?.error ?? `The allowance could not be added (${response.status}).`;
      if (response.status === 409 && (json?.code === "claim_closed" || json?.code === "not_expense_claim")) { onClosed(json.code, message); return; }
      if (json?.code && ERROR_TEXT[json.code]) { setFormError(`${ERROR_TEXT[json.code]} (${message})`); return; }
      if (response.status === 400 && typeof json?.field === "string" && ["dates", "region", "date", "distanceKm", "route", "vehicle", "description"].includes(json.field)) {
        setErrors({ [json.field]: message }); setFormError("Check the highlighted fields."); return;
      }
      setFormError(response.status === 403 ? "You can't add allowances on this claim. Only the claim's owner, finance or an administrator can." : message);
    } catch {
      setFormError("The allowance could not be added. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const err = (name: string) => (errors[name] ? <div className="field-error" role="alert">{errors[name]}</div> : null);

  return (
    <form className="entry-form" onSubmit={submit} aria-label="New allowance" noValidate data-testid="allowance-form">
      <p className="entry-note"><Icon name="info" size={13} color="var(--brand)"/> No receipt is needed. The amount is worked out from your organisation&apos;s rates; no VAT is claimed on it.</p>
      <div className="allowance-kind" role="radiogroup" aria-label="Allowance type">
        <label><input type="radio" name="allowance-kind" checked={kind === "per-diem"} disabled={!days.length} onChange={() => setKind("per-diem")}/> Per diem (daily allowance)</label>
        <label><input type="radio" name="allowance-kind" checked={kind === "mileage"} onChange={() => setKind("mileage")}/> Mileage (own vehicle)</label>
      </div>
      {kind === "per-diem" ? (
        <div className="entry-grid">
          <fieldset className="entry-field is-wide allowance-days">
            <legend>Days away</legend>
            <div>
              {days.map((d) => (
                <label key={d} className={d > today ? "is-future" : ""}>
                  <input type="checkbox" disabled={d > today} checked={picked.includes(d)} onChange={(e) => setPicked((p) => e.target.checked ? [...p, d] : p.filter((x) => x !== d))}/>
                  <span className="mono">{d}</span>
                </label>
              ))}
            </div>
            {days.some((d) => d > today) && <small className="entry-help">Days after today cannot be claimed yet.</small>}
            {err("dates")}
          </fieldset>
          <div className="entry-field">
            <label htmlFor="allowance-region">Where</label>
            <select id="allowance-region" className="input" value={region} onChange={(e) => setRegion(e.target.value as typeof region)}>
              <option value="">From the trip&apos;s destination</option>
              <option value="domestic">South Africa</option>
              <option value="international">Outside South Africa</option>
            </select>
            {err("region")}
          </div>
        </div>
      ) : (
        <div className="entry-grid">
          <div className="entry-field">
            <label htmlFor="allowance-date">Date of the drive</label>
            <input id="allowance-date" type="date" className="input mono" max={today} value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={Boolean(errors.date)}/>
            {err("date")}
          </div>
          <div className="entry-field">
            <label htmlFor="allowance-km">Distance (km)</label>
            <input id="allowance-km" className="input mono tnum" inputMode="decimal" value={km} onChange={(e) => setKm(e.target.value)} aria-invalid={Boolean(errors.distanceKm)}/>
            {err("distanceKm")}
          </div>
          <div className="entry-field">
            <label htmlFor="allowance-vehicle">Vehicle</label>
            <input id="allowance-vehicle" className="input" maxLength={120} placeholder="e.g. own car" value={vehicle} onChange={(e) => setVehicle(e.target.value)} aria-invalid={Boolean(errors.vehicle)}/>
            {err("vehicle")}
          </div>
          <div className="entry-field is-wide">
            <label htmlFor="allowance-route">Route (from → to)</label>
            <input id="allowance-route" className="input" maxLength={200} value={route} onChange={(e) => setRoute(e.target.value)} aria-invalid={Boolean(errors.route)}/>
            {err("route")}
          </div>
        </div>
      )}
      <div className="entry-grid" style={{ marginTop: 12 }}>
        <div className="entry-field is-wide">
          <label htmlFor="allowance-description">Note (optional)</label>
          <input id="allowance-description" className="input" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)}/>
          {err("description")}
        </div>
      </div>
      {formError && <div className="entry-form-error" role="alert" data-testid="allowance-error"><Icon name="alert" size={13}/> {formError}</div>}
      <div className="entry-actions">
        <button type="submit" className="btn btn--primary" disabled={saving}>{saving ? <><RunDot color="currentColor"/> Adding…</> : kind === "per-diem" ? "Add per diem" : "Add mileage"}</button>
        <button type="button" className="btn btn--secondary" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
