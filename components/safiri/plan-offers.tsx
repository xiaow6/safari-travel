"use client";

/**
 * Plan stage: compare the options for each part of the cart, each with its
 * travel-policy result for the cart it would produce and its quote expiry,
 * and swap one in. Searches pass ?tripId= so the server records the offers
 * as issued to this trip (required sign-in mode only accepts those) and
 * evaluates them against the trip's traveller.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { BookingLeg } from "@/lib/db/schema";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { useAuth } from "./auth-context";
import { PolicyChip, QuoteNote, RULE_NAMES, quoteState, type PolicyEvaluation } from "./policy-display";
import { SimulatedBadge } from "./simulated";
import { fmtZarDelta } from "./format";
import { FlightFacts, stopsText } from "./flight-facts";

type Fare = {
  offerId: string; carrier: string; flightCode: string; from: string; to: string; depTime: string; arrTime: string;
  departureDate: string; arrivalDate?: string; arrivalDayOffset?: number; departureAt?: string; arrivalAt?: string;
  departureTimeZone?: string; arrivalTimeZone?: string; classCabin: string; passengers: number; durationMinutes: number;
  totalForPaxZar: number; bbeeLevel?: number; quoteExpiresAt?: string; source?: string; policy?: PolicyEvaluation | null;
  stops?: number; via?: string; layoverMinutes?: number; baggage?: unknown; fareRules?: unknown;
};
type Hotel = {
  offerId: string; name: string; area: string; city: string; rating: number; perNightZar: number; totalForStayZar: number;
  nights: number; rooms: number; checkIn: string; checkOut: string; timeZone?: string; bbeeLevel?: number; withinPolicy: boolean;
  quoteExpiresAt?: string; source?: string; policy?: PolicyEvaluation | null;
};
type Group =
  | { kind: "flight"; key: string; title: string; current: BookingLeg; offers: Fare[] }
  | { kind: "hotel"; key: string; title: string; current: BookingLeg; offers: Hotel[] };

const CABIN: Record<string, string> = { eco: "Economy", "premium-eco": "Premium economy", biz: "Business" };
const shortDate = (iso?: string) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : "");
const hm = (minutes: number) => `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Demo mode builds the leg in the browser (the server keeps it as a simulated leg). */
function demoLeg(group: Group, offer: Fare | Hotel) {
  if (group.kind === "flight") {
    const f = offer as Fare;
    return {
      vendor: f.carrier, amountZar: f.totalForPaxZar, offerId: f.offerId,
      metadata: {
        flightCode: f.flightCode, from: f.from, to: f.to, date: f.departureDate, depTime: f.depTime, arrTime: f.arrTime,
        arrivalDate: f.arrivalDate, departureAt: f.departureAt, arrivalAt: f.arrivalAt, departureTimeZone: f.departureTimeZone,
        arrivalTimeZone: f.arrivalTimeZone, cabin: f.classCabin, class: f.classCabin, pax: f.passengers,
        durationMinutes: f.durationMinutes, arrivalDayOffset: f.arrivalDayOffset, bee: f.bbeeLevel, simulated: true,
        ...(f.stops !== undefined ? { stops: f.stops } : {}), ...(f.via ? { via: f.via, layoverMinutes: f.layoverMinutes } : {}),
        ...(f.baggage ? { baggage: f.baggage } : {}), ...(f.fareRules ? { fareRules: f.fareRules } : {}),
      },
    };
  }
  const h = offer as Hotel;
  return {
    vendor: h.name, amountZar: h.totalForStayZar, offerId: h.offerId,
    metadata: { area: h.area, city: h.city, rooms: h.rooms, nights: h.nights, checkIn: h.checkIn, checkOut: h.checkOut, timeZone: h.timeZone, rating: h.rating, bee: h.bbeeLevel, withinPolicy: h.withinPolicy, simulated: true },
  };
}

const isCurrent = (group: Group, offer: Fare | Hotel) => {
  if (group.current.offerId && group.current.offerId === offer.offerId) return true;
  if (group.kind === "flight") {
    const f = offer as Fare;
    return group.current.metadata?.flightCode === f.flightCode && group.current.metadata?.depTime === f.depTime;
  }
  return group.current.vendor === (offer as Hotel).name;
};

export function PlanOffers({ trip, now, editable, onChosen, onCurrent, focus = null, onFocus }: {
  trip: { id: string; destination?: string; travellerIds?: string[]; startDate?: string; endDate?: string; bookings: BookingLeg[] };
  now: number;
  editable: boolean;
  /** Called with the refreshed trip after a swap, and what was picked. */
  /** Policy results of the offers already in the cart, by cart leg. */
  onCurrent?: (found: Array<{ leg: BookingLeg; policy: PolicyEvaluation }>) => void;
  onChosen: (trip: unknown, picked: { offerId: string; kind: "flight" | "hotel"; vendor: string; amountZar: number; policy: PolicyEvaluation | null }) => void;
  /** V5: the cart item (its index in trip.bookings) being swapped; only its options show. null = every part. */
  focus?: number | null;
  onFocus?: (index: number | null) => void;
}) {
  const { sessionRequired } = useAuth();
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [sort, setSort] = useState<"price" | "time">("price");
  const [onlyInPolicy, setOnlyInPolicy] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus == null) return;
    setOpen(true);
    sectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [focus]);

  const legsKey = trip.bookings.map((b) => `${b.kind}:${b.offerId ?? b.vendor}:${b.amountZar}`).join("|");

  const load = useCallback(async () => {
    setLoading(true);
    const pax = Math.max(1, trip.travellerIds?.length ?? 1);
    const found: Group[] = [];
    await Promise.all(trip.bookings.map(async (leg, index) => {
      const m = (leg.metadata ?? {}) as Record<string, unknown>;
      if (leg.kind === "flight" && str(m.from) && str(m.to)) {
        const date = str(m.date)?.slice(0, 10) ?? trip.startDate?.slice(0, 10);
        const query = new URLSearchParams({ from: String(m.from), to: String(m.to), pax: String(Number(m.pax) || pax), cabin: str(m.class) ?? str(m.cabin) ?? "eco", tripId: trip.id, ...(date ? { date } : {}) });
        const result = await apiJson(`/api/inventory/flights?${query}`).catch(() => null);
        found[index] = { kind: "flight", key: `f${index}`, title: `Flight ${m.from} → ${m.to}${date ? ` · ${shortDate(date)}` : ""}`, current: leg, offers: (result?.fares ?? []).slice(0, 5) };
      } else if (leg.kind === "hotel") {
        const city = str(m.city) ?? trip.destination;
        if (!city) return;
        const nights = Number(m.nights) || 1;
        const query = new URLSearchParams({ city, nights: String(nights), rooms: String(Number(m.rooms) || Math.max(1, Math.ceil(pax / 2))), tripId: trip.id, ...(str(m.checkIn) ? { checkIn: String(m.checkIn).slice(0, 10) } : trip.startDate ? { checkIn: trip.startDate.slice(0, 10) } : {}) });
        const result = await apiJson(`/api/inventory/hotels?${query}`).catch(() => null);
        found[index] = { kind: "hotel", key: `h${index}`, title: `Stay in ${city} · ${nights} night${nights === 1 ? "" : "s"}`, current: leg, offers: (result?.hotels ?? []).slice(0, 4) };
      }
    }));
    const groupsFound = found.filter(Boolean);
    setGroups(groupsFound);
    onCurrent?.(groupsFound.flatMap((group) => {
      const offer = (group.offers as Array<Fare | Hotel>).find((candidate) => isCurrent(group, candidate));
      return offer?.policy ? [{ leg: group.current, policy: offer.policy }] : [];
    }));
    setLoading(false);
    // legsKey stands for trip.bookings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip.id, legsKey]);

  useEffect(() => { if (open) void load(); }, [open, load]);

  const choose = async (group: Group, offer: Fare | Hotel) => {
    setBusy(offer.offerId);
    setMessage(null);
    try {
      const r = await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: group.kind, booking: sessionRequired ? { offerId: offer.offerId } : demoLeg(group, offer) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setMessage(r.status === 409 && /expired|not_issued|unknown/i.test(String(j.code ?? ""))
          ? "That price is no longer available. The options have been searched again; choose one from the refreshed list."
          : j.error || `Could not change the cart (HTTP ${r.status}).`);
        if (r.status === 409) void load();
        return;
      }
      const fresh = await apiJson(`/api/trips/${trip.id}`);
      const vendor = group.kind === "flight" ? (offer as Fare).carrier : (offer as Hotel).name;
      const amountZar = group.kind === "flight" ? (offer as Fare).totalForPaxZar : (offer as Hotel).totalForStayZar;
      onChosen(fresh.trip, { offerId: offer.offerId, kind: group.kind, vendor, amountZar, policy: offer.policy ?? null });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not change the cart.");
    } finally {
      setBusy(null);
    }
  };

  if (!trip.bookings.some((b) => b.kind === "flight" || b.kind === "hotel")) return null;

  return (
    <section ref={sectionRef} className="plan-offers" aria-labelledby="plan-offers-title" data-testid="plan-offers">
      <div className="plan-offers-head">
        <div>
          <h3 id="plan-offers-title" className="section-label">{focus != null && open ? "Swap this item" : "Other options"}</h3>
          <p>Each option shows whether the cart it would make stays within travel policy, and how long its price is held.</p>
        </div>
        {open && focus != null && <button type="button" className="btn btn--ghost" onClick={() => onFocus?.(null)} style={{fontSize: 12}}>Show every part</button>}
        <button type="button" className="btn btn--secondary" aria-expanded={open} aria-controls="plan-offers-body" onClick={() => { setOpen((v) => !v); onFocus?.(null); }} style={{fontSize: 12}}>
          <Icon name={open ? "x" : "search"} size={12}/> {open ? "Hide options" : "Compare options"}
        </button>
      </div>
      {open && (
        <div id="plan-offers-body">
          {message && <div role="alert" className="plan-offers-message">{message}</div>}
          {loading && !groups && <div className="plan-offers-loading"><RunDot/> Searching simulated inventory…</div>}
          {groups && groups.length > 0 && (
            <div className="plan-offers-tools" role="group" aria-label="Sort and filter options">
              <label>Sort by
                <select className="input" value={sort} onChange={(e) => setSort(e.target.value as "price" | "time")}>
                  <option value="price">Price</option><option value="time">Departure or rating</option>
                </select>
              </label>
              <label className="plan-offers-toggle"><input type="checkbox" checked={onlyInPolicy} onChange={(e) => setOnlyInPolicy(e.target.checked)}/> Only options within policy</label>
            </div>
          )}
          {groups?.filter((group) => focus == null || group.key.slice(1) === String(focus)).map((group) => {
            const price = (offer: Fare | Hotel) => group.kind === "flight" ? (offer as Fare).totalForPaxZar : (offer as Hotel).totalForStayZar;
            const shown = (group.offers as Array<Fare | Hotel>)
              .filter((offer) => !onlyInPolicy || isCurrent(group, offer) || !offer.policy || offer.policy.outcome === "within")
              .sort((a, b) => sort === "price" ? price(a) - price(b)
                : group.kind === "flight" ? (a as Fare).depTime.localeCompare((b as Fare).depTime) : (b as Hotel).rating - (a as Hotel).rating);
            const hidden = group.offers.length - shown.length;
            return (
            <div key={group.key} className="plan-offers-group">
              <div className="plan-offers-group-title">{group.title} <SimulatedBadge detail="Simulated inventory and prices."/></div>
              {group.offers.length === 0 && <div className="plan-offers-empty">No other options found for this part of the trip.</div>}
              {shown.length > 0 && (
              <div className="plan-offers-table-wrap">
              <table className="plan-offers-table" aria-label={`Options: ${group.title}`}>
                <thead>
                  {group.kind === "flight"
                    ? <tr><th scope="col">Flight</th><th scope="col">Time</th><th scope="col">Duration · stops</th><th scope="col" className="num">Price</th><th scope="col" className="num">Against your cart</th><th scope="col">Policy</th><th scope="col"><span className="sr-only">Choose</span></th></tr>
                    : <tr><th scope="col">Hotel</th><th scope="col">Area</th><th scope="col">Rating · a night</th><th scope="col" className="num">Price</th><th scope="col" className="num">Against your cart</th><th scope="col">Policy</th><th scope="col"><span className="sr-only">Choose</span></th></tr>}
                </thead>
                <tbody>
                {shown.map((offer) => {
                  const current = isCurrent(group, offer);
                  const expired = quoteState(offer.quoteExpiresAt, now).kind === "expired";
                  const label = group.kind === "flight" ? `${(offer as Fare).carrier} ${(offer as Fare).flightCode}` : (offer as Hotel).name;
                  const delta = price(offer) - (group.current.amountZar ?? 0);
                  const exceptions = (offer.policy?.results ?? []).filter((r) => r.outcome !== "within");
                  return (
                    <tr key={offer.offerId} className={current ? "is-current" : undefined} aria-label={label}>
                      {group.kind === "flight" ? (() => { const f = offer as Fare; return (<>
                        <th scope="row"><strong>{f.carrier}</strong> <span className="mono">{f.flightCode}</span><small>{CABIN[f.classCabin] ?? f.classCabin}</small>
                          <FlightFacts source={{ baggage: f.baggage, fareRules: f.fareRules }} testId="offer-fare-facts"/></th>
                        <td className="tnum">{f.depTime} – {f.arrTime}{f.arrivalDayOffset ? ` (+${f.arrivalDayOffset} day)` : ""}</td>
                        <td className="tnum">{hm(f.durationMinutes)}{stopsText(f) && <small className="plan-offer-stops">{stopsText(f)}</small>}</td>
                      </>); })() : (() => { const h = offer as Hotel; return (<>
                        <th scope="row"><strong>{h.name}</strong></th>
                        <td>{h.area}</td>
                        <td className="tnum">{h.rating.toFixed(1)}★ · <Rand amount={h.perNightZar}/></td>
                      </>); })()}
                      <td className="num mono tnum"><Rand amount={price(offer)}/></td>
                      <td className={`num tnum plan-offer-delta${delta < 0 ? " is-cheaper" : delta > 0 ? " is-dearer" : ""}`}>{current ? "In your cart" : fmtZarDelta(delta)}</td>
                      <td>
                        <PolicyChip policy={offer.policy}/>
                        {exceptions.length > 0 && <small className="plan-offer-why">{exceptions.map((r) => RULE_NAMES[r.ruleId] ?? "Policy rule").join("; ")}</small>}
                        <QuoteNote expiresAt={offer.quoteExpiresAt} now={now}/>
                      </td>
                      <td className="plan-offer-choose">
                        {current
                          ? <Chip tone="brand">In your cart</Chip>
                          : editable && <button type="button" className="btn btn--secondary" disabled={Boolean(busy) || expired} aria-label={`Choose ${label}`} onClick={() => void choose(group, offer)}>
                              {busy === offer.offerId ? <Icon name="refresh" size={12}/> : null} Choose
                            </button>}
                      </td>
                    </tr>
                  );
                })}
                </tbody>
              </table>
              </div>
              )}
              {hidden > 0 && <div className="plan-offers-empty">{hidden} option{hidden === 1 ? "" : "s"} outside policy hidden.</div>}
            </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
