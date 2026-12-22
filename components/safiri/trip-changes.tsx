"use client";

/**
 * Changes after booking (Navan study R14, simulated) and traveller readiness.
 *
 * - ChangeRequestPanel: the owner asks to change dates, swap one booking for
 *   an offer issued to this trip, or cancel (opKey request-change /
 *   request-cancellation on /advance, at distribute or done).
 * - ChangeRequestCard: the pending request (owner and approver: before → after
 *   per leg, the refund or extra charge) and, once decided, the result with
 *   the payment adjustments. Everything here is simulated.
 * - TravellerReadiness: whose profile is ready for booking and what each
 *   still needs (GET /api/profile/readiness), never the values.
 */

import { useEffect, useState, type FormEvent } from "react";
import type { BookingLeg, PaymentAdjustment, TripChangeRequest } from "@/lib/db/schema";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { useAuth } from "./auth-context";
import { MISSING_TEXT } from "./my-profile";
import { fmtDay as sharedFmtDay, fmtZar } from "./format";

const MIN_REASON = 10;

type ChangeTrip = {
  id: string; ownerId: string; stage?: string; status?: string; destination?: string; startDate?: string; endDate?: string;
  travellerIds?: string[]; bookings: BookingLeg[];
  changeRequests?: TripChangeRequest[];
  paymentRecord?: { chargedZar: number; reference: string; settledAt: string; adjustments?: PaymentAdjustment[] };
};

const legName = (leg?: BookingLeg) => {
  if (!leg) return "—";
  const m = (leg.metadata ?? {}) as Record<string, unknown>;
  if (leg.kind === "flight") return `${leg.vendor}${m.flightCode ? ` ${m.flightCode}` : ""}${m.from && m.to ? ` · ${m.from} → ${m.to}` : ""}${m.date ? ` · ${sharedFmtDay(String(m.date))}` : ""}`;
  if (leg.kind === "hotel") return `${leg.vendor}${m.checkIn ? ` · ${sharedFmtDay(String(m.checkIn))}` : ""}${m.nights ? ` · ${m.nights} night${Number(m.nights) === 1 ? "" : "s"}` : ""}`;
  return `${leg.vendor} (${leg.kind})`;
};
const fmtDay = (iso?: string) => (iso ? sharedFmtDay(iso) : "—");
const fmtWhen = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" }) : "");

export const pendingChange = (trip: ChangeTrip) => (trip.changeRequests ?? []).find((r) => r.status === "pending") ?? null;

/** "Refund R 1 200" / "Extra charge R 300" / "No price difference". */
export function DeltaText({ delta }: { delta: number }) {
  if (delta === 0) return <>No price difference</>;
  return delta < 0 ? <>Refund <Rand amount={-delta}/></> : <>Extra charge <Rand amount={delta}/></>;
}

/* ------------------------------------------------------------------ */
/* Pending request and its result                                      */
/* ------------------------------------------------------------------ */

export function ChangeRequestCard({ request, trip, audience }: { request: TripChangeRequest; trip: ChangeTrip; audience: "owner" | "approver" | "other" }) {
  const cancel = request.type === "cancellation";
  const title = request.status === "pending"
    ? (cancel ? "Cancellation requested" : "Change requested")
    : request.status === "declined" ? (cancel ? "Cancellation declined" : "Change declined")
    : (cancel ? "Trip cancelled" : "Change made");
  const adjustments = (trip.paymentRecord?.adjustments ?? []).filter((a) => a.changeRequestId === request.id);
  return (
    <section className={`card change-card is-${request.status}`} aria-label={title} data-testid={request.status === "pending" ? "change-request" : "change-result"}>
      <div className="change-card-head">
        <Icon name={cancel ? "x" : "refresh"} size={15} color={request.status === "declined" ? "var(--rose)" : "var(--brand)"}/>
        <h2>{title}</h2>
        <Chip tone="brand">Simulated</Chip>
        <span className="change-card-id mono">{request.id}</span>
      </div>
      <p className="change-reason">&ldquo;{request.reason}&rdquo; <small>— requested {fmtWhen(request.requestedAt)}</small></p>
      {request.newStartDate && <p className="change-dates">New dates: {fmtDay(request.newStartDate)} – {fmtDay(request.newEndDate)} {request.status === "pending" && <> (were {fmtDay(trip.startDate)} – {fmtDay(trip.endDate)})</>}</p>}
      <table className="change-legs">
        <caption className="sr-only">Bookings before and after</caption>
        <thead><tr><th scope="col">Booking</th><th scope="col">{request.status === "pending" ? "Now" : "Before"}</th><th scope="col">{request.status === "completed" ? "After" : "Proposed"}</th><th scope="col" className="num">Difference</th></tr></thead>
        <tbody>
          {request.legs.map((leg) => (
            <tr key={leg.legIndex}>
              <td>{leg.from.kind}</td>
              <td>{legName(leg.from)}<span className="change-amount"><Rand amount={leg.from.amountZar}/></span></td>
              <td>{leg.action === "cancel" ? <span className="change-cancelled">Cancelled</span> : <>{legName(leg.to)}<span className="change-amount"><Rand amount={leg.to?.amountZar ?? 0}/></span></>}</td>
              <td className="num">{(() => { const d = (leg.action === "cancel" ? 0 : leg.to?.amountZar ?? 0) - leg.from.amountZar; return d === 0 ? "—" : <>{d > 0 ? "+" : "−"}<Rand amount={Math.abs(d)}/></>; })()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="change-totals">
        <div><dt>{request.status === "pending" ? "Trip total now" : cancel ? "Before cancelling" : "Before the change"}</dt><dd><Rand amount={request.currentTotalZar}/></dd></div>
        <div><dt>{cancel ? "After cancelling" : "After the change"}</dt><dd><Rand amount={request.proposedTotalZar}/></dd></div>
        <div><dt>Payment</dt><dd className={request.deltaZar > 0 ? "is-charge" : request.deltaZar < 0 ? "is-refund" : undefined} data-testid="change-delta"><DeltaText delta={request.deltaZar}/></dd></div>
      </dl>
      {request.status === "pending" && (
        <p className="change-note">
          {audience === "owner" ? "Waiting for approval. Nothing is changed or charged until it is approved; the bookings stay as they are."
            : audience === "approver" ? `Approving ${cancel ? "cancels every booking and refunds the whole net charge" : "rebooks the changed legs and settles the difference"} in the simulation. Declining leaves the trip as booked.`
            : "Waiting for approval."}
        </p>
      )}
      {request.status === "declined" && <p className="change-note">Declined{request.decidedAt ? ` ${fmtWhen(request.decidedAt)}` : ""}{request.note ? `: “${request.note}”` : "."} The trip stays as booked.</p>}
      {request.status === "completed" && request.result && (
        <div className="change-result-body">
          <p className="change-note">Done {fmtWhen(request.result.completedAt)}. {request.result.paymentDeltaZar === 0 ? "No payment was needed." : <>{request.result.paymentDeltaZar < 0 ? "Refunded" : "Charged"} <Rand amount={Math.abs(request.result.paymentDeltaZar)}/> to the card (simulated{request.result.paymentReference ? `, ${request.result.paymentReference}` : ""}).</>}</p>
          {(() => {
            // A rebooking that kept its reference (same flight on a new date) lists it on both sides; say so once.
            const kept = request.result.newReferences.filter((r) => request.result!.cancelledReferences.includes(r));
            const cancelled = request.result.cancelledReferences.filter((r) => !kept.includes(r));
            const added = request.result.newReferences.filter((r) => !kept.includes(r));
            if (!kept.length && !cancelled.length && !added.length) return null;
            return (
              <p className="change-refs">
                {cancelled.length > 0 && <>Cancelled: <span className="mono">{cancelled.join(", ")}</span>. </>}
                {added.length > 0 && <>New: <span className="mono">{added.join(", ")}</span>. </>}
                {kept.length > 0 && <>Rebooked under the same reference: <span className="mono">{kept.join(", ")}</span>.</>}
              </p>
            );
          })()}
          {adjustments.length > 0 && (
            <ul className="change-adjustments" aria-label="Payment adjustments">
              {adjustments.map((a) => <li key={a.reference}><span>{a.kind === "refund" ? "Refund" : "Additional charge"}</span> <Rand amount={a.amountZar}/> <span className="mono">{a.reference}</span> <small>{fmtWhen(a.settledAt)}</small></li>)}
            </ul>
          )}
          {trip.paymentRecord && <p className="change-refs">Net charged for this trip now: <Rand amount={trip.paymentRecord.chargedZar}/>.</p>}
        </div>
      )}
    </section>
  );
}

/** The latest request: pending first, otherwise the last decided one. */
export function ChangeRequestHistory({ trip, audience }: { trip: ChangeTrip; audience: "owner" | "approver" | "other" }) {
  const list = trip.changeRequests ?? [];
  if (!list.length) return null;
  const shown = pendingChange(trip) ?? list[list.length - 1];
  return <ChangeRequestCard request={shown} trip={trip} audience={audience}/>;
}

/* ------------------------------------------------------------------ */
/* Owner's form                                                         */
/* ------------------------------------------------------------------ */

type Option = { offerId: string; label: string; amountZar: number; expires?: string };

/** Other offers for one leg, issued to this trip by the inventory search. */
async function optionsFor(trip: ChangeTrip, leg: BookingLeg): Promise<Option[]> {
  const m = (leg.metadata ?? {}) as Record<string, unknown>;
  const pax = Math.max(1, trip.travellerIds?.length ?? 1);
  if (leg.kind === "flight" && m.from && m.to) {
    const date = String(m.date ?? trip.startDate ?? "").slice(0, 10);
    const q = new URLSearchParams({ from: String(m.from), to: String(m.to), pax: String(Number(m.pax) || pax), cabin: String(m.class ?? m.cabin ?? "eco"), tripId: trip.id, ...(date ? { date } : {}) });
    const r = await apiJson<{ fares?: Array<{ offerId: string; carrier?: string; flightCode?: string; depTime?: string; arrTime?: string; totalForPaxZar?: number; quoteExpiresAt?: string }> }>(`/api/inventory/flights?${q}`);
    return (r.fares ?? []).filter((f) => f.offerId !== leg.offerId).slice(0, 6).map((f) => ({ offerId: f.offerId, label: `${f.carrier ?? ""} ${f.flightCode ?? ""}${f.depTime ? ` · ${f.depTime}–${f.arrTime ?? ""}` : ""}`.trim(), amountZar: Number(f.totalForPaxZar ?? 0), expires: f.quoteExpiresAt }));
  }
  if (leg.kind === "hotel") {
    const city = String(m.city ?? trip.destination ?? "");
    if (!city) return [];
    const q = new URLSearchParams({ city, nights: String(Number(m.nights) || 1), rooms: String(Number(m.rooms) || Math.max(1, Math.ceil(pax / 2))), tripId: trip.id, ...(m.checkIn ? { checkIn: String(m.checkIn).slice(0, 10) } : {}) });
    const r = await apiJson<{ hotels?: Array<{ offerId: string; name?: string; area?: string; totalForStayZar?: number; quoteExpiresAt?: string }> }>(`/api/inventory/hotels?${q}`);
    return (r.hotels ?? []).filter((h) => h.offerId !== leg.offerId && h.name !== leg.vendor).slice(0, 6).map((h) => ({ offerId: h.offerId, label: `${h.name ?? "Hotel"}${h.area ? ` · ${h.area}` : ""}`, amountZar: Number(h.totalForStayZar ?? 0), expires: h.quoteExpiresAt }));
  }
  return [];
}

export function ChangeRequestPanel({ trip, pending, onRequest }: {
  trip: ChangeTrip; pending: boolean;
  onRequest: (opKey: "request-change" | "request-cancellation", args: Record<string, unknown>) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<null | "dates" | "swap" | "cancel">(null);
  const [reason, setReason] = useState("");
  const [start, setStart] = useState(trip.startDate?.slice(0, 10) ?? "");
  const [end, setEnd] = useState(trip.endDate?.slice(0, 10) ?? "");
  const [legIndex, setLegIndex] = useState<number | null>(null);
  const [options, setOptions] = useState<Option[] | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [offerId, setOfferId] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const swappable = trip.bookings.map((leg, i) => ({ leg, i })).filter(({ leg }) => (leg.kind === "flight" || leg.kind === "hotel") && leg.status !== "cancelled");
  useEffect(() => {
    if (mode !== "swap" || legIndex == null) return;
    let dead = false;
    setOptions(null); setOfferId(""); setLoadingOptions(true);
    optionsFor(trip, trip.bookings[legIndex]).then((o) => { if (!dead) setOptions(o); }).catch(() => { if (!dead) setOptions([]); }).finally(() => { if (!dead) setLoadingOptions(false); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, legIndex, trip.id]);

  const reset = () => { setMode(null); setReason(""); setProblem(null); setLegIndex(null); setOptions(null); setOfferId(""); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if ([...reason.trim()].length < MIN_REASON) { setProblem(`Write a reason of at least ${MIN_REASON} characters; your approver sees it.`); return; }
    let args: Record<string, unknown>;
    if (mode === "dates") {
      if (!start || !end || end < start) { setProblem("Choose the new departure and return dates (the return on or after departure)."); return; }
      if (start === trip.startDate?.slice(0, 10) && end === trip.endDate?.slice(0, 10)) { setProblem("These are the dates already booked. Choose different dates."); return; }
      args = { reason: reason.trim(), startDate: start, endDate: end };
    } else if (mode === "swap") {
      if (legIndex == null || !offerId) { setProblem("Choose the booking to replace and one of the options for it."); return; }
      args = { reason: reason.trim(), legIndex, offerId };
    } else args = { reason: reason.trim() };
    setProblem(null);
    const ok = await onRequest(mode === "cancel" ? "request-cancellation" : "request-change", args);
    if (ok) reset();
  };

  if (!mode) {
    return (
      <section className="card change-panel" aria-label="Change or cancel this trip" data-testid="change-panel">
        <div className="change-card-head"><Icon name="refresh" size={15} color="var(--brand)"/><h2>Need to change this trip?</h2><Chip tone="brand">Simulated</Chip></div>
        <p className="change-note">Ask for new dates, a different flight or hotel, or a cancellation. Your approver decides; the simulated booking and payment change only once it is approved.</p>
        <div className="admin-actions">
          <button type="button" className="btn btn--secondary" onClick={() => setMode("dates")}>Change dates</button>
          <button type="button" className="btn btn--secondary" disabled={swappable.length === 0} onClick={() => setMode("swap")}>Swap a flight or hotel</button>
          <button type="button" className="btn btn--ghost change-danger" onClick={() => setMode("cancel")}>Cancel this trip</button>
        </div>
      </section>
    );
  }

  const heading = mode === "dates" ? "Change the travel dates" : mode === "swap" ? "Swap a flight or hotel" : "Cancel this trip";
  const chosen = options?.find((o) => o.offerId === offerId);
  const swapDelta = chosen && legIndex != null ? chosen.amountZar - trip.bookings[legIndex].amountZar : null;
  return (
    <form className="card change-panel" aria-label={heading} onSubmit={submit} data-testid="change-form" noValidate>
      <div className="change-card-head"><Icon name={mode === "cancel" ? "x" : "refresh"} size={15} color="var(--brand)"/><h2>{heading}</h2><Chip tone="brand">Simulated</Chip></div>
      {mode === "dates" && (
        <div className="profile-grid">
          <label className="profile-field"><span>New departure date</span><input className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)}/></label>
          <label className="profile-field"><span>New return date</span><input className="input" type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)}/></label>
          <p className="change-note change-span">The same flights and hotel are searched again on the new dates; the price difference is shown to your approver before anything is rebooked.</p>
        </div>
      )}
      {mode === "swap" && (
        <div className="change-swap">
          <label className="profile-field"><span>Booking to replace</span>
            <select className="input" value={legIndex ?? ""} onChange={(e) => setLegIndex(e.target.value === "" ? null : Number(e.target.value))}>
              <option value="">Choose a booking…</option>
              {swappable.map(({ leg, i }) => <option key={i} value={i}>{legName(leg)} — {fmtZar(leg.amountZar)}</option>)}
            </select>
          </label>
          {legIndex != null && loadingOptions && <div role="status" className="admin-muted"><RunDot/> Loading options…</div>}
          {legIndex != null && options && options.length === 0 && <p className="change-note">No other option is offered for this booking in the simulated inventory.</p>}
          {options && options.length > 0 && (
            <fieldset className="change-options">
              <legend>Replace it with</legend>
              {options.map((o) => {
                const d = o.amountZar - trip.bookings[legIndex!].amountZar;
                return (
                  <label key={o.offerId} className={offerId === o.offerId ? "is-chosen" : undefined}>
                    <input type="radio" name="change-offer" value={o.offerId} checked={offerId === o.offerId} onChange={() => setOfferId(o.offerId)}/>
                    <span>{o.label}</span>
                    <span className="change-amount"><Rand amount={o.amountZar}/> <small>({d === 0 ? "same price" : <>{d > 0 ? "+" : "−"}<Rand amount={Math.abs(d)}/></>})</small></span>
                  </label>
                );
              })}
            </fieldset>
          )}
          {swapDelta != null && <p className="change-note">Price difference for your approver: <strong><DeltaText delta={swapDelta}/></strong>.</p>}
        </div>
      )}
      {mode === "cancel" && (
        <p className="change-note">Every booking on this trip is cancelled and the whole net charge{trip.paymentRecord ? <> (<Rand amount={trip.paymentRecord.chargedZar}/>)</> : null} is refunded in the simulation once your approver agrees. An expense claim already started stays open for costs you have had.</p>
      )}
      <label className="profile-field">
        <span>Reason for your approver</span>
        <textarea className="input" rows={2} maxLength={2000} value={reason} onChange={(e) => { setReason(e.target.value); setProblem(null); }} placeholder={mode === "cancel" ? "For example: the client postponed the workshop to next quarter." : "For example: the client moved the meeting by two days."}/>
        <small className="admin-muted">{[...reason.trim()].length} / at least {MIN_REASON} characters</small>
      </label>
      {problem && <div className="admin-field-error" role="alert">{problem}</div>}
      <div className="admin-actions">
        <button type="submit" className="btn btn--primary" disabled={pending}>{pending ? <><RunDot color="currentColor"/> Sending…</> : mode === "cancel" ? "Ask to cancel" : "Ask for this change"}</button>
        <button type="button" className="btn btn--secondary" disabled={pending} onClick={reset}>Back</button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Traveller readiness                                                  */
/* ------------------------------------------------------------------ */

type Readiness = { tripId: string; ready: boolean; travellers: Array<{ travellerId: string; name: string; ready: boolean; missing: string[] }> };

export function TravellerReadiness({ tripId, tick, variant = "card" }: { tripId: string; tick?: number; variant?: "card" | "footer" }) {
  const { sessionRequired, isCurrentUser } = useAuth();
  const [data, setData] = useState<Readiness | null>(null);
  useEffect(() => {
    let dead = false;
    const q = new URLSearchParams({ tripId, ...(sessionRequired ? {} : { actorId: "USR-sipho" }) });
    fetch(`/api/profile/readiness?${q}`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (!dead) setData(j); }).catch(() => { if (!dead) setData(null); });
    return () => { dead = true; };
  }, [tripId, tick, sessionRequired]);
  if (!data || !data.travellers?.length) return null;
  const readyCount = data.travellers.filter((t) => t.ready).length;
  const missing = data.travellers.filter((t) => !t.ready);
  const mine = sessionRequired && missing.some((t) => isCurrentUser(t.travellerId));
  // V6: beside the Submit bar on the review page, only when something is missing, with what it means.
  if (variant === "footer") {
    if (data.ready) return null;
    return (
      <div className="readiness-footer" role="note" data-testid="traveller-readiness">
        <Icon name="user" size={13} color="var(--amber)"/>
        <span>
          <strong>Traveller details missing for {missing.map((t) => t.name).join(", ")}</strong> ({readyCount} of {data.travellers.length} ready).
          {" "}You can submit now; the travel desk cannot issue the tickets until {missing.length === 1 ? "this profile is" : "these profiles are"} complete.
        </span>
        {mine && <a className="link-button" href="#profile">Complete my profile</a>}
      </div>
    );
  }
  // U5: one compact line by the trip; the per-traveller list opens on request.
  return (
    <details className="readiness readiness--compact" data-testid="traveller-readiness">
      <summary>
        <Icon name="user" size={13} color={data.ready ? "var(--savanna)" : "var(--amber)"}/>
        <span>{data.ready ? "Traveller details are ready for booking" : `Traveller details: ${readyCount} of ${data.travellers.length} ready · missing for ${missing.map((t) => t.name).join(", ")}`}</span>
        {mine && <a className="link-button" href="#profile" onClick={(e) => e.stopPropagation()}>Complete my profile</a>}
      </summary>
      <ul aria-label="Travellers' profile readiness">
        {data.travellers.map((t) => (
          <li key={t.travellerId}>
            <strong>{t.name}</strong>
            {t.ready ? <span className="readiness-ok"><Icon name="check" size={11}/> Ready</span>
              : <span className="readiness-missing">Missing: {t.missing.map((m) => (MISSING_TEXT[m] ?? m).toLowerCase()).join("; ")}</span>}
          </li>
        ))}
      </ul>
      <p className="readiness-note">Only whether each profile is complete is shown here, never the details themselves. Travellers complete their own profile under My profile.</p>
    </details>
  );
}
