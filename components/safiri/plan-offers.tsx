"use client";

/**
 * Plan stage: compare the options for each part of the cart, each with its
 * travel-policy result for the cart it would produce and its quote expiry,
 * and swap one in. Searches pass ?tripId= so the server records the offers
 * as issued to this trip (required sign-in mode only accepts those) and
 * evaluates them against the trip's traveller.
 */

import { useCallback, useEffect, useState } from "react";
import type { BookingLeg } from "@/lib/db/schema";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { useAuth } from "./auth-context";
import { PolicyChip, PolicyResults, QuoteNote, quoteState, type PolicyEvaluation } from "./policy-display";
import { SimulatedBadge } from "./simulated";

type Fare = {
  offerId: string; carrier: string; flightCode: string; from: string; to: string; depTime: string; arrTime: string;
  departureDate: string; arrivalDate?: string; arrivalDayOffset?: number; departureAt?: string; arrivalAt?: string;
  departureTimeZone?: string; arrivalTimeZone?: string; classCabin: string; passengers: number; durationMinutes: number;
  totalForPaxZar: number; bbeeLevel?: number; quoteExpiresAt?: string; source?: string; policy?: PolicyEvaluation | null;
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

export function PlanOffers({ trip, now, editable, onChosen, onCurrent }: {
  trip: { id: string; destination?: string; travellerIds?: string[]; startDate?: string; endDate?: string; bookings: BookingLeg[] };
  now: number;
  editable: boolean;
  /** Called with the refreshed trip after a swap, and what was picked. */
  /** Policy results of the offers already in the cart, by cart leg. */
  onCurrent?: (found: Array<{ leg: BookingLeg; policy: PolicyEvaluation }>) => void;
  onChosen: (trip: unknown, picked: { offerId: string; kind: "flight" | "hotel"; vendor: string; amountZar: number; policy: PolicyEvaluation | null }) => void;
}) {
  const { sessionRequired } = useAuth();
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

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
    <section className="plan-offers" aria-labelledby="plan-offers-title">
      <div className="plan-offers-head">
        <div>
          <h3 id="plan-offers-title" className="section-label">Other options</h3>
          <p>Each option shows whether the cart it would make stays within travel policy, and how long its price is held.</p>
        </div>
        <button type="button" className="btn btn--secondary" aria-expanded={open} aria-controls="plan-offers-body" onClick={() => setOpen((v) => !v)} style={{fontSize: 12}}>
          <Icon name={open ? "x" : "search"} size={12}/> {open ? "Hide options" : "Compare options"}
        </button>
      </div>
      {open && (
        <div id="plan-offers-body">
          {message && <div role="alert" className="plan-offers-message">{message}</div>}
          {loading && !groups && <div className="plan-offers-loading"><RunDot/> Searching simulated inventory…</div>}
          {groups?.map((group) => (
            <div key={group.key} className="plan-offers-group">
              <div className="plan-offers-group-title">{group.title} <SimulatedBadge detail="Simulated inventory and prices."/></div>
              {group.offers.length === 0 && <div className="plan-offers-empty">No other options found for this part of the trip.</div>}
              {group.offers.map((offer) => {
                const current = isCurrent(group, offer);
                const expired = quoteState(offer.quoteExpiresAt, now).kind === "expired";
                const label = group.kind === "flight" ? `${(offer as Fare).carrier} ${(offer as Fare).flightCode}` : (offer as Hotel).name;
                return (
                  <article key={offer.offerId} className={`plan-offer${current ? " is-current" : ""}`} aria-label={label}>
                    <div className="plan-offer-main">
                      {group.kind === "flight" ? (() => { const f = offer as Fare; return (<>
                        <strong>{f.carrier} <span className="mono">{f.flightCode}</span></strong>
                        <span>{f.depTime} – {f.arrTime}{f.arrivalDayOffset ? ` (+${f.arrivalDayOffset} day)` : ""} · {hm(f.durationMinutes)} · {CABIN[f.classCabin] ?? f.classCabin}</span>
                      </>); })() : (() => { const h = offer as Hotel; return (<>
                        <strong>{h.name}</strong>
                        <span>{h.area} · {h.rating.toFixed(1)}★ · <Rand amount={h.perNightZar}/> a night</span>
                      </>); })()}
                      <PolicyResults results={offer.policy?.results ?? []} onlyExceptions label={`Policy exceptions for ${label}`}/>
                    </div>
                    <div className="plan-offer-side">
                      <span className="mono tnum plan-offer-price"><Rand amount={group.kind === "flight" ? (offer as Fare).totalForPaxZar : (offer as Hotel).totalForStayZar}/></span>
                      <PolicyChip policy={offer.policy}/>
                      {typeof offer.policy?.projectedTotalZar === "number" && <span className="plan-offer-projected">Trip total <Rand amount={offer.policy.projectedTotalZar}/></span>}
                      <QuoteNote expiresAt={offer.quoteExpiresAt} now={now}/>
                      {current
                        ? <Chip tone="brand">In your cart</Chip>
                        : editable && <button type="button" className="btn btn--secondary" disabled={Boolean(busy) || expired} aria-label={`Choose ${label}`} onClick={() => void choose(group, offer)}>
                            {busy === offer.offerId ? <Icon name="refresh" size={12}/> : null} Choose
                          </button>}
                    </div>
                  </article>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
