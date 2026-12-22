"use client";

import { TripIssueStatus, useTripIssue } from "./travel-desk";
import type { Trip } from "@/lib/db/schema";
import { Chip, Icon, Rand } from "./atoms";
import { FlightCard } from "./flight-card";
import { SimulatedBadge } from "./simulated";
import { useAuth } from "./auth-context";
import { fmtDay } from "./format";

type ItineraryTrip = Trip & { travellers?: { id: string; firstName: string; lastName: string }[] };
const date = (value: string) => fmtDay(value, { weekday: true });
export function TripItinerary({ trip, operations = [], onAdvance, pending }: {
  trip: ItineraryTrip;
  operations?: {key: string; label: string}[];
  onAdvance: (key: string) => void;
  pending?: boolean;
  canAct?: boolean;
}) {
  const finish = operations.find((o) => o.key === "finish");
  const { sessionRequired, isCurrentUser } = useAuth();
  const names = trip.travellerIds.map((id) => {
    const user = trip.travellers?.find((u) => u.id === id);
    return user ? `${user.firstName} ${user.lastName}` : id.replace(/^USR-/, "");
  });
  // Written for its traveller; anyone else (the approver, finance) reads whose trip it is.
  const own = !sessionRequired || isCurrentUser(trip.ownerId) || trip.travellerIds.some((id) => isCurrentUser(id));
  const ownerName = (() => { const u = trip.travellers?.find((x) => x.id === trip.ownerId); return u ? `${u.firstName} ${u.lastName}` : "The traveller"; })();

  // W1: per item, issued by the travel desk (reference, e-ticket) or still being issued.
  const issue = useTripIssue(trip as any);

  return <div className="card itinerary-card" data-testid="trip-itinerary">
    <div className="itinerary-heading">
      <Chip tone="savanna"><Icon name="check" size={12}/> Demo booking confirmed</Chip>
      <h2 className="serif">{own ? "Your trip is ready." : `${ownerName}'s trip is booked.`}</h2>
      <p>{trip.origin || "Departure"} → {trip.destination}</p>
      <span>{date(trip.startDate)} — {date(trip.endDate)} · {names.length} traveller{names.length === 1 ? "" : "s"}</span>
    </div>
    <div className="itinerary-body">
      <div className="section-label" style={{marginBottom: 12}}>{own ? "Your confirmed itinerary" : "Confirmed itinerary"}</div>
      {trip.bookings.map((leg, i) => <div key={`${leg.kind}-${i}`} className="itinerary-item">{leg.kind === "flight" ? <FlightCard leg={leg} travellers={names.length}/> : <div className="itinerary-leg">
        <Icon name={leg.kind === "hotel" ? "hotel" : "car"} size={18}/>
        <div><strong>{leg.vendor}</strong><span>{leg.kind.charAt(0).toUpperCase() + leg.kind.slice(1)} {leg.metadata?.from ? `· ${leg.metadata.from} ${leg.metadata.roundTrip ? "↔" : "→"} ${leg.metadata.to}` : ""}{leg.metadata.roundTrip ? " · round trip" : ""}{leg.kind === "hotel" ? (() => { const n = Number(leg.metadata?.nights || leg.metadata?.extraNights || 1); return ` · ${n} night${n === 1 ? "" : "s"}`; })() : ""}</span></div>
        <span className="itinerary-ref"><code>{leg.reference || "Pending"}</code><SimulatedBadge source={leg.metadata?.source as string | undefined} detail="Simulated reservation: nothing is booked with a supplier."/></span><Rand amount={leg.amountZar}/>
      </div>}<TripIssueStatus fulfilment={issue} legIndex={i} leg={leg}/></div>)}
      <div className="itinerary-total"><span>Total · simulated company payment</span><strong className="mono"><Rand amount={trip.paymentRecord?.chargedZar ?? trip.totalZar}/></strong></div>
      {trip.paymentRecord && <p className="itinerary-caption">Payment reference {trip.paymentRecord.reference} · corporate card ending {trip.paymentRecord.cardLast4} <SimulatedBadge detail="Simulated payment: no card was charged."/></p>}
      <div className="section-label" style={{marginTop: 24, marginBottom: 10}}>Travellers</div>
      <div style={{display: "flex", gap: 8, flexWrap: "wrap"}}>{names.map((name, i) => <Chip key={trip.travellerIds[i]}>{name}</Chip>)}</div>
      <p className="itinerary-caption" style={{marginTop: 20}}>This is a demonstration itinerary. Reservations, payment and delivery are simulated. Download the itinerary or calendar file to show the hand-off.</p>
      <div style={{display: "flex", gap: 10, flexWrap: "wrap", marginTop: 18}}>
        <a className="btn btn--secondary" style={{textDecoration: "none"}} href={`/api/trips/${trip.id}/export?format=itinerary`} download><Icon name="download" size={13}/> Download itinerary</a>
        <a className="btn btn--secondary" style={{textDecoration: "none"}} href={`/api/trips/${trip.id}/export?format=calendar`} download><Icon name="calendar" size={13}/> Download calendar</a>
        {finish && <button className="btn btn--primary" data-testid="op-finish" disabled={pending} onClick={() => onAdvance(finish.key)} aria-describedby="finish-help"><Icon name="check" size={13}/> Mark as complete</button>}
      </div>
      {finish && <p className="itinerary-caption" id="finish-help" style={{marginTop: 8}}>Marks the booking as complete, so you can claim expenses for the trip. Nothing else changes.</p>}
    </div>
  </div>;
}
