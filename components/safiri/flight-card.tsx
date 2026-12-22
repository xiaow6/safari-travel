"use client";

import type { BookingLeg } from "@/lib/db/schema";
import { cabinLabel, flightDate, flightSegments } from "@/lib/travel/flight-details";
import { Chip, Icon, Rand } from "./atoms";
import { SimulatedBadge } from "./simulated";
import { FlightFacts } from "./flight-facts";

export function FlightCard({ leg, travellers }: { leg: BookingLeg; travellers: number }) {
  const segments = flightSegments(leg);
  const returnTrip = Boolean(leg.metadata.roundTrip);
  const pax = typeof leg.metadata.pax === "number" ? leg.metadata.pax : travellers;
  return <article className="flight-info-card" data-testid="flight-info-card" aria-label={`${leg.vendor} flight information`}>
    <div className="flight-info-heading">
      <Icon name="plane" size={16}/><strong>{leg.vendor}</strong><SimulatedBadge source={leg.metadata?.source as string | undefined} detail="Simulated flight: schedule and fare are fixed example data, not a live airline offer."/>
    </div>
    {segments.map((segment, i) => <div className="flight-info-segment" key={`${segment.flightCode}-${i}`}>
      <div className="flight-info-meta"><strong className="mono">{segment.flightCode || "Flight number pending"}</strong><span>{flightDate(segment.date)}</span><span>{returnTrip && segments.length > 1 ? i === 0 ? "Outbound" : "Return" : ""}</span></div>
      <div className="flight-info-route">
        <div><strong className="mono">{segment.depTime || "—"}</strong><span>{segment.from || "Departure pending"}</span></div>
        <div className="flight-info-duration">
          <span>{segment.durationMinutes ? `${Math.floor(segment.durationMinutes / 60)}h ${segment.durationMinutes % 60}m` : "Flight"}</span>
          <div className="flight-info-line"><Icon name="plane" size={13}/></div>
        </div>
        <div><strong className="mono">{segment.arrTime || "—"}{Boolean(segment.arrivalDayOffset) && <sup>+{segment.arrivalDayOffset}d</sup>}</strong><span>{segment.to || "Arrival pending"}</span></div>
      </div>
      <div className="flight-info-meta"><span>{cabinLabel(segment.cabin)}</span><span>Demo timetable · 24-hour clock</span></div>
    </div>)}
    <FlightFacts source={leg.metadata} layout="list" testId="itinerary-fare-facts"/>
    <div className="flight-info-footer">
      <div><span>{pax} traveller{pax === 1 ? "" : "s"} · {returnTrip ? "round-trip" : "flight"} total</span><strong className="mono"><Rand amount={leg.amountZar}/></strong></div>
      {leg.status === "confirmed" || leg.status === "held" ? <div className="flight-info-reference"><span>Reservation reference <SimulatedBadge source={leg.metadata?.source as string | undefined} detail="Simulated reservation: no seat is held with an airline."/></span><code>{leg.reference || "Pending"}</code></div> : <Chip>Proposed</Chip>}
    </div>
  </article>;
}
