"use client";

/**
 * Round 11 (W1): the travel desk (org-admin.md "Round 10", G1).
 *   TravelDeskPage      GET /api/travel-desk/trips — the queue, and the sheet of one trip
 *   DeskSheet           PATCH …/items/{legKey} (JSON or multipart with the e-ticket),
 *                       POST …/issue, POST …/reopen
 *   PriceDecisions      GET /api/travel-desk/price-reviews + POST …/price-decision (Approvals)
 *   TripIssueStatus     GET /api/travel-desk/trips/{id} on the traveller's booked trip
 * Everything here needs required sign-in; nothing is called in the demonstration.
 * Issuing is recorded in Safiri only: no airline or hotel is contacted.
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { ApiError, apiJson } from "./demo-context";
import { useAuth } from "./auth-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { formatDateTime } from "./admin-shared";
import { fmtDay, fmtDayRange, fmtZar } from "./format";
import { CURRENCIES } from "./receipt-entry";
import { useLiveTick } from "./live-refresh";
import { FactLine } from "./flight-facts";
import { COUNTRIES } from "./countries";

/* ---------- shapes ---------- */

type PriceReview = {
  state: "pending" | "approved" | "declined" | string; approverId: string | null; approverName: string | null; requestedAt: string | null;
  amountZar: number | null; decidedAt: string | null; decidedBy: string | null; decidedByName: string | null; note: string | null;
};
/** Round 12 (V1, org-admin.md "Round 12" O1): what identifies the booking with the supplier. Unknown parts are null. */
type Segment = { flightNumber: string | null; from: string | null; to: string | null; date: string | null; departs: string | null; arrives: string | null; arrivalDayOffset?: number | null; cabin?: string | null };
type ItemDetails = {
  kind?: string; route: string | null; date: string | null; departs: string | null; arrives: string | null; flightNumber: string | null;
  segments?: Segment[]; passengers?: number | null; checkIn?: string | null; checkOut?: string | null; nights?: number | null; rooms?: number | null; transfers?: number | null;
};
type Identity = { complete: boolean; incompleteCount: number; travellers: Array<{ travellerId: string; name: string; missing: string[]; complete: boolean }>; url: string | null };
export type DeskItem = {
  details?: ItemDetails;
  legKey: string; kind: string; vendor: string; simulatedReference: string | null; supplier: string | null; supplierReference: string | null;
  approvedZar: number | null; paid: { amount: number; currency: string; amountZar: number; paidOn: string; fx?: unknown } | null;
  differenceZar: number | null; differencePercent: number | null; overTolerance: boolean;
  priceReview: PriceReview | null; file: { name: string; contentType: string; size: number; uploadedAt: string } | null; fileUrl: string | null;
  note: string | null; status: "open" | "issued"; issuedAt: string | null; issuedBy: string | null; issuedByName: string | null;
  missing: string[]; canIssue: boolean; updatedAt: string | null;
};
export type Fulfilment = {
  tripId: string; state: "to-issue" | "waiting-on-approver" | "change-pending" | "issued" | "not-open";
  ownerId: string; ownerName: string; travellers: Array<{ id: string; name: string; isOwner: boolean }>;
  origin: string; destination: string; startDate: string; endDate: string; stage: string; status: string;
  departureDate?: string; departed?: boolean; identity?: Identity | null;
  approvedTotalZar: number | null; paidTotalZar: number | null; issuedCount: number; itemCount: number;
  items: DeskItem[]; superseded: Array<{ legKey: string; kind: string; supplierReference: string | null; status: string }>;
  completedAt: string | null; updatedAt: string | null;
};
type DeskList = { trips: Fulfilment[]; counts: { toIssue: number; waitingOnApprover: number; changePending: number; issued: number; departed?: number; departedNotIssued?: number }; tolerance: { percent: number; zar: number } | null };
type DeskFilter = "" | "to-issue" | "waiting-on-approver" | "issued" | "departed" | "all";

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
/** V2: days to departure (the desk works on the real calendar: a pilot). */
const daysTo = (t: Fulfilment, today: string) => dayDiff(today, (t.departureDate ?? t.startDate).slice(0, 10));
function departureText(days: number): string {
  if (days < 0) return days === -1 ? "Departed yesterday" : "Departed";
  if (days === 0) return "Departs today";
  if (days === 1) return "Departs tomorrow";
  return `Departs in ${days} days`;
}
const shortDay = (iso: string | null | undefined) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : null);
const times = (s: { departs: string | null; arrives: string | null; arrivalDayOffset?: number | null }) => (s.departs ? `${s.departs}${s.arrives ? `–${s.arrives}${s.arrivalDayOffset ? ` (+${s.arrivalDayOffset})` : ""}` : ""}` : null);
/** One list of facts per flight segment, or the hotel's stay; rendered as a FactLine (no stray separators). */
export function itemDetailLines(i: Pick<DeskItem, "kind" | "details">): string[][] {
  const d = i.details;
  if (!d) return [];
  const pax = d.passengers && d.passengers > 1 ? `${d.passengers} passengers` : null;
  if (i.kind === "flight") {
    if (d.segments?.length) return d.segments.map((g, k) => [g.from && g.to ? `${g.from} → ${g.to}` : null, shortDay(g.date), times(g), g.flightNumber, g.cabin, k === 0 ? pax : null].filter((x): x is string => Boolean(x)));
    return [[d.route, shortDay(d.date), times(d), d.flightNumber, pax].filter((x): x is string => Boolean(x))];
  }
  if (i.kind === "hotel") {
    const stay = d.checkIn && d.checkOut ? fmtDayRange(d.checkIn, d.checkOut) : shortDay(d.checkIn ?? d.date);
    return [[stay, d.nights ? `${d.nights} night${d.nights === 1 ? "" : "s"}` : null, d.rooms ? `${d.rooms} room${d.rooms === 1 ? "" : "s"}` : null, pax].filter((x): x is string => Boolean(x))];
  }
  return [[shortDay(d.date), d.route, d.transfers ? `${d.transfers} transfer${d.transfers === 1 ? "" : "s"}` : null, pax].filter((x): x is string => Boolean(x))];
}
const travelOrder = (items: DeskItem[]) => items; // the server lists items in travel order

const STATE_TEXT: Record<Fulfilment["state"], { label: string; tone: "amber" | "rose" | "savanna" | "brand" | undefined }> = {
  "to-issue": { label: "To issue", tone: "amber" },
  "waiting-on-approver": { label: "Price decision pending", tone: "rose" },
  "change-pending": { label: "Change waiting for approval", tone: "brand" },
  issued: { label: "Issued", tone: "savanna" },
  "not-open": { label: "Not booked yet", tone: undefined },
};
const KIND: Record<string, string> = { flight: "Flight", hotel: "Hotel", ground: "Transfer", car: "Car", other: "Other" };
const itemName = (i: Pick<DeskItem, "kind" | "vendor" | "supplier">) => `${KIND[i.kind] ?? "Item"} · ${i.supplier || i.vendor}`;
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** Desk access: administrators, and people the administrator gave the travel desk permission. */
export const mayUseTravelDesk = (user: unknown) => {
  const u = user as { role?: string; travelDesk?: unknown } | null | undefined;
  return Boolean(u && (u.role === "admin" || u.travelDesk === true || (u.travelDesk && typeof u.travelDesk === "object")));
};

/* ---------- queue ---------- */

export function TravelDeskPage({ onOpenTrip }: { onOpenTrip: (id: string) => void }) {
  const [filter, setFilter] = useState<DeskFilter>("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<DeskList | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const tick = useLiveTick();

  useEffect(() => { const t = window.setTimeout(() => setQuery(q.trim()), 350); return () => window.clearTimeout(t); }, [q]);
  useEffect(() => {
    let dead = false;
    setError(null);
    // V2: departed trips have their own tab; every other tab shows trips not yet departed.
    const params = new URLSearchParams({
      ...(filter === "departed" ? { when: "departed" } : filter === "all" ? { state: "all", when: "all" } : { when: "upcoming", ...(filter ? { state: filter } : {}) }),
      ...(query ? { q: query } : {}),
    });
    apiJson<DeskList>(`/api/travel-desk/trips${params.size ? `?${params}` : ""}`)
      .then((j) => { if (!dead) setData(j); })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [filter, query, reload, tick]);

  const tabs: Array<[DeskFilter, string, number | null]> = [
    ["", "Not issued yet", data ? data.counts.toIssue + data.counts.waitingOnApprover + data.counts.changePending : null],
    ["to-issue", "To issue", data?.counts.toIssue ?? null],
    ["waiting-on-approver", "Price decision pending", data?.counts.waitingOnApprover ?? null],
    ["issued", "Issued", data?.counts.issued ?? null],
    // V2: trips that already left, kept out of the default view and the header count.
    ["departed", "Departed, not issued", data?.counts.departedNotIssued ?? null],
    ["all", "All", null],
  ];
  const today = new Date().toISOString().slice(0, 10);
  // Soonest departure first, already-left trips last.
  const rows = data ? [...data.trips].sort((a, b) => {
    const da = daysTo(a, today); const db = daysTo(b, today);
    return (da < 0 ? 1 : 0) - (db < 0 ? 1 : 0) || (da < 0 ? db - da : da - db) || a.tripId.localeCompare(b.tripId);
  }) : [];

  return (
    <div className="page">
      <PageHeader section="Work" title="Travel desk">
        {data && data.counts.toIssue > 0 && <Chip tone="amber" dot>{data.counts.toIssue} to issue</Chip>}
        {data && data.counts.waitingOnApprover > 0 && <Chip tone="rose" dot>{data.counts.waitingOnApprover} waiting on a price decision</Chip>}
      </PageHeader>
      <div className="page-scroll"><div className={`page-content admin-content desk-layout${selected ? " has-sheet" : ""}`}>
        <div className="desk-list-col">
          <p className="admin-intro">
            Approved and paid trips (simulated) that the desk issues with the real suppliers. Record each item&apos;s supplier reference and the price paid, attach the e-ticket or voucher, then mark it issued.
            {data?.tolerance && <> A price more than {data.tolerance.percent}% or {fmtZar(data.tolerance.zar)} above the approved amount goes to the approver first.</>}
          </p>
          <div className="desk-tools">
            <div className="admin-segmented" role="tablist" aria-label="Which trips">
              {tabs.map(([key, label, count]) => (
                <button key={key || "open"} type="button" role="tab" aria-selected={filter === key} className={filter === key ? "is-active" : undefined} onClick={() => { setFilter(key); setSelected(null); }}>
                  {label}{count != null ? ` (${count})` : ""}
                </button>
              ))}
            </div>
            <input className="input desk-search" type="search" aria-label="Search trips" placeholder="Traveller, city or TRIP-…" value={q} onChange={(e) => setQ(e.target.value)}/>
          </div>
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {!data && error == null && <PageLoading label="Loading the travel desk…"/>}
          {data && (
            <section className="card admin-table" aria-label="Trips for the travel desk" data-testid="desk-queue">
              <table className="admin-grid-table desk-table">
                <thead><tr><th scope="col">Trip</th><th scope="col">Traveller</th><th scope="col">Route</th><th scope="col">Dates</th><th scope="col">Issued</th><th scope="col">State</th></tr></thead>
                <tbody>
                  {rows.map((t) => {
                    const others = t.travellers.filter((p) => !p.isOwner).length;
                    const days = daysTo(t, today);
                    return (
                      <tr key={t.tripId} className={selected === t.tripId ? "is-selected" : undefined}>
                        <th scope="row"><button type="button" className="link-button mono" aria-label={`Open the desk sheet for ${t.tripId}`} onClick={() => setSelected(t.tripId)}>{t.tripId}</button></th>
                        <td>{t.ownerName}{others > 0 && <small className="admin-muted"> +{others}</small>}</td>
                        <td>{t.origin} → {t.destination}</td>
                        <td className="tnum">{fmtDayRange(t.startDate, t.endDate)}<small className={`admin-cell-sub desk-departs${days < 0 ? " is-past" : days <= 2 ? " is-soon" : ""}`} data-testid="desk-departs">{departureText(days)}</small></td>
                        <td className="tnum" data-testid="desk-issued-count">{t.issuedCount} of {t.itemCount}</td>
                        <td><Chip tone={STATE_TEXT[t.state]?.tone} dot>{STATE_TEXT[t.state]?.label ?? t.state}</Chip></td>
                      </tr>
                    );
                  })}
                  {rows.length === 0 && <tr><td colSpan={6} className="admin-muted">{query ? "No trip matches the search." : filter === "issued" ? "Nothing issued yet." : filter === "departed" ? "No departed trip is waiting to be issued." : "Nothing to issue. Trips appear here once they are approved and paid."}</td></tr>}
                </tbody>
              </table>
            </section>
          )}
        </div>
        {selected && (
          <DeskSheet key={selected} tripId={selected} onClose={() => setSelected(null)} onChanged={() => setReload((n) => n + 1)} onOpenTrip={onOpenTrip}/>
        )}
      </div></div>
    </div>
  );
}

/* ---------- one trip ---------- */

function DeskSheet({ tripId, onClose, onChanged, onOpenTrip }: { tripId: string; onClose: () => void; onChanged: () => void; onOpenTrip: (id: string) => void }) {
  const [f, setF] = useState<Fulfilment | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [done, setDone] = useState<string | null>(null);
  const tick = useLiveTick();
  useEffect(() => {
    let dead = false;
    apiJson<{ fulfilment: Fulfilment }>(`/api/travel-desk/trips/${encodeURIComponent(tripId)}`)
      .then((j) => { if (!dead) setF(j.fulfilment); })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [tripId, reload, tick]);

  const updated = (next: Fulfilment, message?: string) => { setF(next); onChanged(); if (message) setDone(message); };

  return (
    <aside className="card admin-panel desk-sheet" aria-label={`Desk sheet for ${tripId}`} data-testid="desk-sheet">
      <div className="admin-panel-head">
        <div>
          <h2 className="admin-panel-title">{f ? `${f.ownerName} · ${f.origin} → ${f.destination}` : tripId}</h2>
          <div className="admin-panel-sub"><span className="mono">{tripId}</span>{f && <> · {fmtDayRange(f.startDate, f.endDate)} · {f.travellers.length} traveller{f.travellers.length === 1 ? "" : "s"}</>}</div>
        </div>
        <button type="button" className="btn btn--ghost" aria-label="Close the desk sheet" onClick={onClose}><Icon name="x" size={14}/></button>
      </div>
      {error != null && <PageError error={error} onRetry={() => { setError(null); setReload((n) => n + 1); }}/>}
      {!f && error == null && <PageLoading label="Loading the trip…"/>}
      {f && (
        <>
          <div className="desk-sheet-meta">
            <Chip tone={STATE_TEXT[f.state]?.tone} dot>{STATE_TEXT[f.state]?.label ?? f.state}</Chip>
            <span>{f.issuedCount} of {f.itemCount} issued</span>
            {f.approvedTotalZar != null && <span>Approved <Rand amount={f.approvedTotalZar}/></span>}
            {(() => {
              // V3: what was entered, and how much of it still waits for the approver.
              const entered = f.items.reduce((sum, i) => sum + (i.paid?.amountZar ?? 0), 0);
              const waiting = f.items.filter((i) => i.priceReview?.state === "pending").reduce((sum, i) => sum + (i.paid?.amountZar ?? 0), 0);
              if (!entered) return null;
              return <span data-testid="desk-entered">Entered so far <Rand amount={entered}/>{waiting > 0 && <> · <span className="is-up"><Rand amount={waiting}/> of it waits for a price decision</span></>}</span>;
            })()}
            <span className="admin-muted">{departureText(daysTo(f, new Date().toISOString().slice(0, 10)))}</span>
            <button type="button" className="link-button" onClick={() => onOpenTrip(f.tripId)}>Open the trip</button>
          </div>
          <WhoToTicket tripId={f.tripId} travellers={f.travellers} identity={f.identity ?? null}/>
          {f.state === "change-pending" && <div className="approval-alert" role="note"><Icon name="clock" size={14} color="var(--amber)"/><span>A change or cancellation is waiting for its decision. Nothing can be recorded until it is decided.</span></div>}
          {done && <div role="status" className="admin-saved" data-testid="desk-result"><Icon name="check" size={14}/><div><strong>{done}</strong></div></div>}
          {travelOrder(f.items).map((item) => <DeskItemForm key={item.legKey} tripId={f.tripId} item={item} startDate={f.startDate} locked={f.state === "change-pending"} onUpdated={updated}/>)}
          {f.superseded.length > 0 && (
            <details className="desk-superseded"><summary>{f.superseded.length} replaced item{f.superseded.length === 1 ? "" : "s"} (not issued)</summary>
              <ul>{f.superseded.map((s) => <li key={s.legKey}>{KIND[s.kind] ?? s.kind}{s.supplierReference ? ` · ${s.supplierReference}` : ""}</li>)}</ul>
            </details>
          )}
        </>
      )}
    </aside>
  );
}

/* ---------- V1: who to ticket (GET /api/travel-desk/trips/{id}/travellers) ---------- */

type DeskTraveller = {
  travellerId: string; name: string; nameOnDocument: { givenNames: string; surname: string } | null; dateOfBirth: string | null;
  document: { type: string; number: string | null; numberMasked: string | null; country: string | null; expiresOn: string | null; validForTrip: boolean | null } | null;
  nationality: string | null; loyalty: Array<{ airline: string; number: string }>; seatPreference: string | null; mealPreference: string | null;
  incomplete: boolean; missing: string[]; missingWords: string[]; unreadable: string[];
};
const DOC_TYPE: Record<string, string> = { passport: "Passport", "national-id": "National ID" };
const countryName = (code: string | null | undefined) => (code ? COUNTRIES.find(([c]) => c === code)?.[1] ?? code : null);
const PREF: Record<string, string> = { window: "Window seat", aisle: "Aisle seat", none: "" };

function WhoToTicket({ tripId, travellers, identity }: { tripId: string; travellers: Fulfilment["travellers"]; identity: Identity | null }) {
  const { user } = useAuth();
  // Only the travel desk permission opens document details (administrators too need it, audited).
  const mayRead = Boolean((user as { travelDesk?: unknown } | null)?.travelDesk === true);
  const [rows, setRows] = useState<DeskTraveller[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!mayRead) return;
    let dead = false;
    apiJson<{ travellers: DeskTraveller[] }>(`/api/travel-desk/trips/${encodeURIComponent(tripId)}/travellers`)
      .then((j) => { if (!dead) setRows(j.travellers); })
      .catch((e) => { if (!dead) setProblem(e instanceof ApiError && e.code === "data_key_missing" ? "Document details cannot be read: the server's data key is not set. Tell your Safiri administrator." : errText(e, "The travellers' details could not be loaded.")); });
    return () => { dead = true; };
  }, [tripId, mayRead]);

  const summary = identity?.travellers ?? travellers.map((t) => ({ travellerId: t.id, name: t.name, missing: [] as string[], complete: true }));
  return (
    <section className="desk-travellers" aria-label="Who to ticket" data-testid="desk-travellers">
      <div className="section-label">Who to ticket{identity && !identity.complete ? ` · ${identity.incompleteCount} profile${identity.incompleteCount === 1 ? "" : "s"} incomplete` : ""}</div>
      {problem && <div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{problem}</div></div>}
      {mayRead && !rows && !problem && <PageLoading label="Loading the travellers' documents…"/>}
      {mayRead && rows && (
        <ul>
          {rows.map((t) => {
            const expired = t.missing.includes("document-expired") || t.document?.validForTrip === false;
            return (
              <li key={t.travellerId} className={t.incomplete ? "is-incomplete" : undefined} data-testid="desk-traveller">
                <div className="desk-traveller-head">
                  <strong>{t.nameOnDocument ? `${t.nameOnDocument.givenNames} ${t.nameOnDocument.surname.toUpperCase()}` : t.name}</strong>
                  {t.nameOnDocument && <span className="admin-muted">{t.name} in Safiri</span>}
                  {t.incomplete && <Chip tone="amber" dot>Profile incomplete</Chip>}
                  {expired && <Chip tone="rose" dot>Document not valid for this trip</Chip>}
                </div>
                <dl className="desk-traveller-facts">
                  <div><dt>Name as on the document</dt><dd>{t.nameOnDocument ? <>{t.nameOnDocument.givenNames} <strong>{t.nameOnDocument.surname}</strong></> : <span className="is-missing">Missing</span>}</dd></div>
                  <div><dt>Date of birth</dt><dd>{t.dateOfBirth ? fmtDay(t.dateOfBirth) : <span className="is-missing">{t.unreadable.includes("dateOfBirth") ? "Unreadable" : "Missing"}</span>}</dd></div>
                  <div><dt>Document</dt><dd>{t.document ? <>{DOC_TYPE[t.document.type] ?? t.document.type} <span className="mono">{t.document.number ?? t.document.numberMasked ?? "—"}</span>{t.document.country ? <span className="admin-muted"> · {countryName(t.document.country)}</span> : null}</> : <span className="is-missing">Missing</span>}</dd></div>
                  <div><dt>Expires</dt><dd className={expired ? "is-missing" : undefined}>{t.document?.expiresOn ? fmtDay(t.document.expiresOn) : <span className="is-missing">Missing</span>}{expired && t.document?.expiresOn ? " (before the trip ends)" : ""}</dd></div>
                  <div><dt>Nationality</dt><dd>{countryName(t.nationality) ?? <span className="is-missing">Missing</span>}</dd></div>
                  {(t.loyalty.length > 0 || t.seatPreference || t.mealPreference) && (
                    <div><dt>Preferences</dt><dd>{[...t.loyalty.map((l) => `${l.airline} ${l.number}`), t.seatPreference ? PREF[t.seatPreference] ?? t.seatPreference : null, t.mealPreference ? `${t.mealPreference} meal` : null].filter(Boolean).join(" · ") || "—"}</dd></div>
                  )}
                </dl>
                {t.incomplete && <p className="admin-muted">Still needed: {t.missingWords.join(", ") || t.missing.join(", ")}. Ask {t.name} to complete their traveller profile; the ticket cannot be issued in the right name until then.</p>}
              </li>
            );
          })}
        </ul>
      )}
      {!mayRead && (
        <>
          <ul>
            {summary.map((t) => (
              <li key={t.travellerId} className={t.complete ? undefined : "is-incomplete"} data-testid="desk-traveller">
                <div className="desk-traveller-head">
                  <strong>{t.name}</strong>
                  {t.complete ? <span className="admin-muted">Profile complete</span> : <Chip tone="amber" dot>Profile incomplete</Chip>}
                </div>
                {!t.complete && t.missing.length > 0 && <p className="admin-muted">Still needed: {t.missing.map((m) => MISSING_WORDS[m] ?? m).join(", ")}.</p>}
              </li>
            ))}
          </ul>
          <p className="admin-muted">Document details show only to people with the travel desk permission. An administrator can give it on the Users page (it is recorded in the audit trail).</p>
        </>
      )}
    </section>
  );
}
const MISSING_WORDS: Record<string, string> = { "legal-name": "the name as on the travel document", "travel-document": "the travel document", "document-expired": "a travel document valid for the trip", "date-of-birth": "the date of birth", nationality: "the nationality" };

type ItemDraft = { supplier: string; supplierReference: string; paidAmount: string; paidCurrency: string; paidAmountZar: string; paidOn: string; note: string };
const draftOf = (i: DeskItem, today: string): ItemDraft => ({
  supplier: i.supplier ?? i.vendor ?? "", supplierReference: i.supplierReference ?? "",
  paidAmount: i.paid ? String(i.paid.amount) : "", paidCurrency: i.paid?.currency ?? "ZAR",
  paidAmountZar: i.paid && i.paid.currency !== "ZAR" ? String(i.paid.amountZar) : "", paidOn: i.paid?.paidOn ?? today, note: i.note ?? "",
});
const money = (raw: string) => { const t = raw.replace(/[\s,]/g, ""); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n > 0 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? n : NaN; };

function DeskItemForm({ tripId, item, startDate, locked, onUpdated }: { tripId: string; item: DeskItem; startDate: string; locked: boolean; onUpdated: (f: Fulfilment, message?: string) => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [draft, setDraft] = useState<ItemDraft>(() => draftOf(item, today));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ message: string; field?: string } | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState("");
  const [rate, setRate] = useState<{ zarPerUnit: number; rateDate: string; amountZar: number | null } | null | "none">(null);
  const [zarTyped, setZarTyped] = useState(Boolean(item.paid && item.paid.currency !== "ZAR" && (item.paid.fx as { source?: string } | undefined)?.source === "typed"));
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { setDraft(draftOf(item, today)); setFile(null); if (fileRef.current) fileRef.current.value = ""; }, [item.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const issued = item.status === "issued";
  const set = (k: keyof ItemDraft, v: string) => { setDraft((d) => ({ ...d, [k]: v })); setProblem(null); if (k === "paidAmountZar") setZarTyped(v.trim() !== ""); if (k === "paidCurrency") { setZarTyped(false); setDraft((d) => ({ ...d, paidAmountZar: "" })); } };

  // Rand prefill from the company's reference rates (the server uses the same table when no rand amount is sent).
  const amount = money(draft.paidAmount);
  const rateKey = draft.paidCurrency !== "ZAR" && /^\d{4}-\d{2}-\d{2}$/.test(draft.paidOn) && draft.paidOn <= today
    ? `${draft.paidCurrency}|${draft.paidOn}|${typeof amount === "number" && amount < 1e7 ? amount.toFixed(2) : ""}` : "";
  useEffect(() => {
    if (!rateKey) { setRate(null); return; }
    const [currency, date, amt] = rateKey.split("|");
    let dead = false;
    const t = window.setTimeout(() => {
      fetch(`/api/expenses/fx-rate?${new URLSearchParams({ currency, date, ...(amt ? { amount: amt } : {}), tripId })}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (!dead) setRate(j?.rate ? { zarPerUnit: j.rate.zarPerUnit, rateDate: j.rate.rateDate, amountZar: j.amountZar } : "none"); })
        .catch(() => { if (!dead) setRate(null); });
    }, 250);
    return () => { dead = true; window.clearTimeout(t); };
  }, [rateKey, tripId]);
  useEffect(() => {
    if (zarTyped || !rate || rate === "none" || rate.amountZar == null) return;
    const v = rate.amountZar.toFixed(2);
    setDraft((d) => (d.paidAmountZar === v ? d : { ...d, paidAmountZar: v }));
  }, [rate, zarTyped]);

  const zar = draft.paidCurrency === "ZAR" ? amount : money(draft.paidAmountZar);
  const preview = typeof zar === "number" && item.approvedZar != null ? zar - item.approvedZar : null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || locked || issued) return;
    if (draft.paidAmount.trim() && (amount === null || Number.isNaN(amount))) { setProblem({ message: "Enter the price paid, above 0, with at most two decimals.", field: "paidAmount" }); return; }
    const body: Record<string, unknown> = { updatedAt: item.updatedAt ?? null };
    if (draft.supplier.trim()) body.supplier = draft.supplier.trim();
    if (draft.supplierReference.trim()) body.supplierReference = draft.supplierReference.trim();
    if (typeof amount === "number") {
      body.paidAmount = amount; body.paidCurrency = draft.paidCurrency; body.paidOn = draft.paidOn;
      if (draft.paidCurrency !== "ZAR" && zarTyped && typeof money(draft.paidAmountZar) === "number") body.paidAmountZar = money(draft.paidAmountZar);
    }
    body.note = draft.note.trim() || null;
    setBusy("save"); setProblem(null);
    try {
      let init: RequestInit;
      if (file) { const fd = new FormData(); fd.set("data", JSON.stringify(body)); fd.set("file", file); init = { method: "PATCH", body: fd }; }
      else init = { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
      const j = await apiJson<{ item: DeskItem; fulfilment: Fulfilment }>(`/api/travel-desk/trips/${encodeURIComponent(tripId)}/items/${encodeURIComponent(item.legKey)}`, init);
      onUpdated(j.fulfilment, j.item.priceReview?.state === "pending"
        ? `${itemName(j.item)}: saved. The price is ${fmtZar(j.item.differenceZar ?? 0)} above the approved amount, so ${j.item.priceReview.approverName ?? "the approver"} decides first.`
        : `${itemName(j.item)}: saved.`);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setProblem({
        message: code === "item_changed" ? "Someone else changed this item after you opened it. Nothing was saved; the current details are loaded below."
          : code === "rate_missing" ? `The company table has no ${draft.paidCurrency} rate for this day. Enter the rand amount paid.`
          : errText(err, "The item could not be saved."),
        field: err instanceof ApiError ? err.field : undefined,
      });
      if (code === "item_changed") onUpdated((await apiJson<{ fulfilment: Fulfilment }>(`/api/travel-desk/trips/${encodeURIComponent(tripId)}`)).fulfilment);
    } finally { setBusy(null); }
  };

  const post = async (what: "issue" | "reopen") => {
    setBusy(what); setProblem(null);
    try {
      const j = await apiJson<{ completed?: boolean; item: DeskItem; fulfilment: Fulfilment }>(`/api/travel-desk/trips/${encodeURIComponent(tripId)}/items/${encodeURIComponent(item.legKey)}/${what}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(what === "reopen" ? { reason: reason.trim() } : {}),
      });
      setReopening(false); setReason("");
      onUpdated(j.fulfilment, what === "issue"
        ? (j.completed ? `${itemName(j.item)} issued. Every item is issued: the travellers get one e-mail with the references.` : `${itemName(j.item)} issued.`)
        : `${itemName(j.item)} reopened. Record it again, then mark it issued.`);
    } catch (err) {
      setProblem({ message: errText(err, what === "issue" ? "It could not be marked issued." : "It could not be reopened.") });
    } finally { setBusy(null); }
  };

  const review = item.priceReview;
  const fe = (field: string) => (problem?.field === field ? <div className="admin-field-error" role="alert">{problem.message}</div> : null);
  return (
    <form className={`desk-item${issued ? " is-issued" : ""}`} onSubmit={save} aria-label={itemName(item)} data-testid="desk-item" noValidate>
      <div className="desk-item-head">
        <strong>{itemName(item)}</strong>
        {itemDetailLines(item).length > 0 && <span className="desk-item-details" data-testid="desk-item-details">{itemDetailLines(item).map((parts, k) => <FactLine key={k} parts={parts}/>)}</span>}
        {issued ? <Chip tone="savanna" dot>Issued</Chip> : <Chip tone="amber" dot>Not issued</Chip>}
        {item.approvedZar != null && <span className="admin-muted">Approved <Rand amount={item.approvedZar}/></span>}
        {item.simulatedReference && <span className="admin-muted">Safiri reference <span className="mono">{item.simulatedReference}</span></span>}
      </div>
      {review && (
        <div className={`desk-review desk-review--${review.state}`} data-testid="desk-price-review">
          <Icon name={review.state === "pending" ? "clock" : review.state === "approved" ? "check" : "alert"} size={13}/>
          <span>
            {review.state === "pending" && <>Price over the tolerance: <strong>{fmtZar(item.differenceZar ?? 0)} more{item.differencePercent != null ? ` (${Math.round(item.differencePercent * 10) / 10}%)` : ""}</strong> than approved. Waiting for {review.approverName ?? "the approver"}{review.requestedAt ? `, asked ${formatDateTime(review.requestedAt)}` : ""}. It can be issued once they approve.</>}
            {review.state === "approved" && <>Price increase approved by {review.decidedByName ?? "the approver"}{review.decidedAt ? ` on ${formatDateTime(review.decidedAt)}` : ""}.{review.note ? ` “${review.note}”` : ""}</>}
            {review.state === "declined" && <>Price increase declined by {review.decidedByName ?? "the approver"}{review.note ? `: “${review.note}”` : "."} Find a price within the approved amount, record it, and it goes back to them if it is still above the tolerance.</>}
          </span>
        </div>
      )}
      {issued ? (
        <div className="desk-issued">
          <span>Reference <strong className="mono">{item.supplierReference}</strong></span>
          {item.paid && <span>Paid {item.paid.currency !== "ZAR" ? `${item.paid.currency} ${item.paid.amount} · ` : ""}<Rand amount={item.paid.amountZar}/></span>}
          {item.fileUrl && item.file && <a className="entry-doc" href={item.fileUrl} download><Icon name="file" size={11}/> {item.file.name}</a>}
          <span className="admin-muted">Issued {item.issuedAt ? formatDateTime(item.issuedAt) : ""}{item.issuedByName ? ` by ${item.issuedByName}` : ""}</span>
          {!reopening
            ? <button type="button" className="btn btn--ghost" disabled={locked || Boolean(busy)} onClick={() => setReopening(true)}>Reopen</button>
            : (
              <div className="desk-reopen">
                <label className="admin-field"><span>Why is it reopened? (kept in the audit trail)</span><input className="input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)}/></label>
                <div className="admin-actions">
                  <button type="button" className="btn btn--secondary" disabled={!reason.trim() || Boolean(busy)} onClick={() => void post("reopen")}>{busy === "reopen" ? <RunDot color="currentColor"/> : null} Reopen item</button>
                  <button type="button" className="btn btn--ghost" onClick={() => { setReopening(false); setReason(""); }}>Keep it issued</button>
                </div>
              </div>
            )}
        </div>
      ) : (
        <>
          <div className="desk-grid">
            <label className="admin-field"><span>Supplier</span><input className="input" value={draft.supplier} maxLength={120} disabled={locked} onChange={(e) => set("supplier", e.target.value)}/>{fe("supplier")}</label>
            <label className="admin-field"><span>Supplier reference</span><input className="input mono" value={draft.supplierReference} maxLength={60} disabled={locked} placeholder={item.kind === "flight" ? "PNR, e.g. K7Q2LM" : "Confirmation number"} onChange={(e) => set("supplierReference", e.target.value)}/>{fe("supplierReference")}</label>
            <label className="admin-field"><span>Price paid</span><input className="input mono" inputMode="decimal" value={draft.paidAmount} disabled={locked} onChange={(e) => set("paidAmount", e.target.value)}/>{fe("paidAmount")}</label>
            <label className="admin-field"><span>Currency</span>
              <select className="input" value={draft.paidCurrency} disabled={locked} onChange={(e) => set("paidCurrency", e.target.value)}>{CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
            </label>
            {draft.paidCurrency !== "ZAR" && (
              <label className="admin-field"><span>Rand amount (R)</span><input className="input mono" inputMode="decimal" value={draft.paidAmountZar} disabled={locked} onChange={(e) => set("paidAmountZar", e.target.value)}/>
                <small className="admin-muted" data-testid="desk-rate-help">
                  {rate && rate !== "none" ? (zarTyped ? `Your amount. The company rate of ${fmtDay(rate.rateDate)} (1 ${draft.paidCurrency} = ${fmtZar(rate.zarPerUnit, { cents: "always" })}) would give ${rate.amountZar != null ? fmtZar(rate.amountZar, { cents: "always" }) : "—"}.` : `Rate of ${fmtDay(rate.rateDate)} from the company table (1 ${draft.paidCurrency} = ${fmtZar(rate.zarPerUnit, { cents: "always" })}).`)
                    : rate === "none" ? "No company rate for this day: enter the rand amount paid." : "Filled from the company's reference rate once the price and day are entered."}
                </small>
                {fe("paidAmountZar")}
              </label>
            )}
            <label className="admin-field"><span>Paid on</span><input type="date" className="input" value={draft.paidOn} max={today} disabled={locked} onChange={(e) => set("paidOn", e.target.value)}/>{fe("paidOn")}</label>
          </div>
          {preview != null && Math.abs(preview) >= 0.01 && (
            <p className={`desk-diff${preview > 0 ? " is-up" : ""}`}>{preview > 0 ? `${fmtZar(preview)} more than approved` : `${fmtZar(-preview)} less than approved`}{preview > 0 ? "; above the tolerance the approver decides before it is issued." : "."}</p>
          )}
          <div className="desk-grid desk-grid--wide">
            <label className="admin-field"><span>{item.kind === "flight" ? "E-ticket" : "Voucher or confirmation"} (PDF, JPEG or PNG, up to 5 MB)</span>
              <input ref={fileRef} type="file" className="input" disabled={locked} accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)}/>
              {item.file && !file && <small className="admin-muted">Attached: {item.fileUrl ? <a href={item.fileUrl} download>{item.file.name}</a> : item.file.name}. Choosing a file replaces it.</small>}
              {fe("file")}
            </label>
            <label className="admin-field"><span>Note for the desk (optional)</span><input className="input" value={draft.note} maxLength={500} disabled={locked} onChange={(e) => set("note", e.target.value)}/></label>
          </div>
          {item.missing.length > 0 && <p className="admin-muted desk-missing" data-testid="desk-missing">Still needed to issue: {item.missing.join(", ")}.</p>}
          {problem && !problem.field && <div role="alert" className="login-alert"><Icon name="alert" size={14}/><div>{problem.message}</div></div>}
          <div className="admin-actions">
            <button type="submit" className="btn btn--secondary" disabled={locked || Boolean(busy)}>{busy === "save" ? <><RunDot color="currentColor"/> Saving…</> : "Save"}</button>
            <button type="button" className="btn btn--primary" disabled={locked || Boolean(busy) || !item.canIssue} title={item.canIssue ? undefined : "Save the reference, the price and the document first"} onClick={() => void post("issue")}>
              {busy === "issue" ? <RunDot color="currentColor"/> : <Icon name="check" size={12}/>} Mark issued
            </button>
          </div>
        </>
      )}
    </form>
  );
}

/* ---------- the approver's price decisions (in Approvals) ---------- */

type Review = {
  tripId: string; legKey: string; kind: string; vendor: string; destination: string; startDate: string; endDate: string; ownerName: string;
  approvedZar: number; paidZar: number; currency: string; amount: number; differenceZar: number; differencePercent: number | null; requestedAt: string; recordedByName: string | null;
};

export function PriceDecisions({ onOpenTrip }: { onOpenTrip: (id: string) => void }) {
  const { sessionRequired } = useAuth();
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const [reload, setReload] = useState(0);
  const [done, setDone] = useState<string | null>(null);
  const tick = useLiveTick();
  useEffect(() => {
    if (!sessionRequired) return;
    let dead = false;
    apiJson<{ reviews: Review[] }>("/api/travel-desk/price-reviews").then((j) => { if (!dead) setReviews(j.reviews); }).catch(() => { if (!dead) setReviews([]); });
    return () => { dead = true; };
  }, [sessionRequired, reload, tick]);
  if (!sessionRequired || !reviews) return null;
  if (reviews.length === 0) return done ? <div role="status" className="admin-saved price-decisions-done" data-testid="price-decision-done"><Icon name="check" size={14}/><div>{done}</div></div> : null;
  return (
    <section className="card price-decisions" aria-labelledby="price-decisions-title" data-testid="price-decisions">
      <h2 id="price-decisions-title" className="caps-title"><Icon name="alert" size={14} color="var(--amber)"/> Price increases for your decision ({reviews.length})</h2>
      <p className="admin-muted">The travel desk paid more than you approved, by more than the organisation allows without asking. Nothing more is issued for these items until you decide.</p>
      {done && <div role="status" className="admin-saved" data-testid="price-decision-done"><Icon name="check" size={14}/><div>{done}</div></div>}
      <ul>{reviews.map((r) => <PriceDecisionRow key={`${r.tripId}:${r.legKey}`} review={r} onOpenTrip={onOpenTrip} onDone={(message) => { setDone(message); setReload((n) => n + 1); }}/>)}</ul>
    </section>
  );
}

function PriceDecisionRow({ review: r, onOpenTrip, onDone }: { review: Review; onOpenTrip: (id: string) => void; onDone: (message: string) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const decide = async (decision: "approve" | "decline") => {
    if (decision === "decline" && !note.trim()) { setProblem("Write a note to decline: the travel desk sees it."); return; }
    setBusy(true); setProblem(null);
    try {
      await apiJson(`/api/travel-desk/trips/${encodeURIComponent(r.tripId)}/items/${encodeURIComponent(r.legKey)}/price-decision`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision, note: note.trim() }),
      });
      onDone(decision === "approve"
        ? `Approved the higher price for ${KIND[r.kind] ?? "the item"} · ${r.vendor} (${r.tripId}). The travel desk can issue it now.`
        : `Declined the higher price for ${KIND[r.kind] ?? "the item"} · ${r.vendor} (${r.tripId}). The travel desk sees your note and finds another option.`);
    } catch (err) { setProblem(errText(err, "The decision could not be saved.")); } finally { setBusy(false); }
  };
  return (
    <li className="price-decision" data-testid="price-decision">
      <div className="price-decision-what">
        <strong>{KIND[r.kind] ?? "Item"} · {r.vendor}</strong> for {r.ownerName}, {r.destination} {fmtDayRange(r.startDate, r.endDate)}{" "}
        <button type="button" className="link-button mono" onClick={() => onOpenTrip(r.tripId)}>{r.tripId}</button>
        <div className="price-decision-figures">
          Approved <Rand amount={r.approvedZar}/> · paid {r.currency !== "ZAR" ? `${r.currency} ${r.amount} = ` : ""}<Rand amount={r.paidZar}/> · <strong className="is-up">{fmtZar(r.differenceZar)} more{r.differencePercent != null ? ` (${Math.round(r.differencePercent * 10) / 10}%)` : ""}</strong>
          {r.recordedByName && <span className="admin-muted"> · recorded by {r.recordedByName}</span>}
        </div>
      </div>
      <input className="input" aria-label={`Note on the price of ${r.vendor} for ${r.tripId}`} placeholder="Note (needed to decline)" value={note} maxLength={500} onChange={(e) => { setNote(e.target.value); setProblem(null); }}/>
      <div className="price-decision-buttons">
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void decide("approve")}><Icon name="check" size={12}/> Approve the higher price</button>
        <button type="button" className="btn btn--ghost" style={{ color: "var(--rose)" }} disabled={busy} onClick={() => void decide("decline")}><Icon name="x" size={12}/> Decline</button>
      </div>
      {problem && <div className="field-error" role="alert">{problem}</div>}
    </li>
  );
}

/* ---------- the traveller's view of issuing (trip page) ---------- */

/** Per booked item: "Issued · reference · e-ticket" or "Being issued by the travel desk". */
export function useTripIssue(trip: { id: string; status?: string; stage?: string; pipeline?: string } | null): Fulfilment | null {
  const { sessionRequired } = useAuth();
  const [f, setF] = useState<Fulfilment | null>(null);
  const tick = useLiveTick();
  const open = Boolean(trip && sessionRequired && trip.pipeline !== "expense" && (trip.stage === "distribute" || trip.stage === "done") && trip.status !== "cancelled");
  useEffect(() => {
    if (!open || !trip) { setF(null); return; }
    let dead = false;
    apiJson<{ fulfilment: Fulfilment }>(`/api/travel-desk/trips/${encodeURIComponent(trip.id)}`)
      .then((j) => { if (!dead) setF(j.fulfilment?.state === "not-open" ? null : j.fulfilment); })
      .catch(() => { if (!dead) setF(null); });
    return () => { dead = true; };
  }, [open, trip?.id, trip?.stage, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return f;
}

export function TripIssueStatus({ fulfilment, legIndex, leg }: { fulfilment: Fulfilment | null; legIndex: number; leg: { kind: string; offerId?: string | null } }) {
  const item = useMemo(() => {
    if (!fulfilment) return null;
    const keys = [leg.offerId ? `offer:${leg.offerId}` : null, `leg:${legIndex}:${leg.kind}`].filter(Boolean);
    return fulfilment.items.find((i) => keys.includes(i.legKey)) ?? null;
  }, [fulfilment, legIndex, leg.offerId, leg.kind]);
  if (!item) return null;
  if (item.status === "issued") {
    return (
      <div className="trip-issue is-issued" data-testid="trip-issue">
        <Icon name="check" size={12} color="var(--savanna)"/>
        <span>Issued · reference <strong className="mono">{item.supplierReference}</strong></span>
        {item.fileUrl && <a className="entry-doc" href={item.fileUrl} download><Icon name="file" size={11}/> {item.kind === "flight" ? "Download e-ticket" : "Download voucher"}</a>}
      </div>
    );
  }
  return (
    <div className="trip-issue" data-testid="trip-issue">
      <Icon name="clock" size={12} color="var(--amber)"/>
      <span>Being issued by the travel desk{item.priceReview?.state === "pending" ? " · a price change is waiting for approval" : ""}. You get an e-mail with the references when everything is issued.</span>
    </div>
  );
}
