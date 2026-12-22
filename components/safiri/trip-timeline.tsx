"use client";

/**
 * Trip timeline: flights, stays, ground transport and visas in time order,
 * grouped by local day. Flight times come from the quote: full local times
 * with offsets (departureAt / arrivalAt) when the leg has them, otherwise the
 * quoted local HH:MM and arrival day offset — the same values the TXT/ICS
 * itinerary export prints. Statuses, holds and quote expiries are simulated.
 */

import type { BookingLeg, Trip } from "@/lib/db/schema";
import { Chip, Icon } from "./atoms";
import { SimulatedBadge, isSimulatedSource } from "./simulated";
import { useDemoConfig } from "./demo-context";

type Meta = Record<string, unknown>;
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

const DAY_MS = 86_400_000;
const isoDay = (value?: string) => (value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : undefined);
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** "Tue 6 Oct 2026" for a calendar day, independent of the viewer's zone. */
export const dayLabel = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const shortDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Local wall time from an ISO time with offset: "2026-10-06T06:14:00+02:00" → day, "06:14", "UTC+2". */
function localParts(iso?: string): { day: string; time: string; zone: string; ms: number } | null {
  if (!iso) return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(iso);
  const ms = Date.parse(iso);
  if (!match || !Number.isFinite(ms)) return null;
  const offset = match[3];
  let zone = "UTC";
  if (offset !== "Z" && offset !== "+00:00") {
    const [h, m] = offset.slice(1).split(":");
    zone = `UTC${offset[0]}${Number(h)}${m !== "00" ? `:${m}` : ""}`;
  }
  return { day: match[1], time: match[2], zone, ms };
}

/** Instants (quote expiry, holds) in the organisation's time zone. */
const instantLabel = (iso: string) =>
  `${new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Africa/Johannesburg" })} SAST`;

type Item = {
  key: string;
  day: string;
  sort: number;
  icon: string;
  kind: string;
  title: string;
  when: string;
  zone?: string;
  arrival?: { text: string; nextDay?: string };
  details: string[];
  leg: BookingLeg;
  estimated?: string;
};

function flightItems(leg: BookingLeg, index: number): Item[] {
  const metadata = (leg.metadata ?? {}) as Meta;
  const raw = Array.isArray(metadata.segments) && metadata.segments.length ? (metadata.segments as Meta[]) : [metadata];
  return raw.filter((segment) => segment && typeof segment === "object").map((segment, s) => {
    const dep = localParts(str(segment.departureAt));
    const arr = localParts(str(segment.arrivalAt));
    const day = dep?.day ?? isoDay(str(segment.date)) ?? "";
    const depTime = dep?.time ?? str(segment.depTime) ?? str(segment.dep);
    const arrTime = arr?.time ?? str(segment.arrTime);
    const offset = num(segment.arrivalDayOffset) ?? 0;
    const arrivalDay = arr?.day ?? (day ? addDays(day, offset) : undefined);
    const nextDay = arrivalDay && day && arrivalDay !== day ? arrivalDay : undefined;
    const cabin = ({ eco: "Economy", "premium-eco": "Premium economy", biz: "Business" } as Record<string, string>)[str(segment.cabin) ?? str(segment.class) ?? str(metadata.cabin) ?? ""];
    const pax = num(segment.pax) ?? num(metadata.pax);
    const sameZone = dep && arr && dep.zone === arr.zone;
    return {
      key: `f${index}-${s}`,
      day,
      sort: dep?.ms ?? (day ? Date.parse(`${day}T${depTime ?? "00:00"}:00Z`) : Number.MAX_SAFE_INTEGER),
      icon: "plane",
      kind: "Flight",
      title: `${str(segment.from) ?? "?"} → ${str(segment.to) ?? "?"} · ${str(segment.flightCode) ?? "Flight number pending"}`,
      when: depTime ? `Departs ${depTime}` : "Departure time pending",
      zone: dep ? (sameZone ? `${dep.zone} local time` : `${dep.zone} → ${arr?.zone ?? "local"}`) : "Local airport times",
      arrival: arrTime ? { text: `Arrives ${arrTime}`, nextDay: nextDay ? `+${Math.round((Date.parse(nextDay) - Date.parse(day)) / DAY_MS)} day · ${shortDay(nextDay)}` : undefined } : undefined,
      details: [leg.vendor, cabin, pax ? `${pax} traveller${pax === 1 ? "" : "s"}` : undefined].filter(Boolean) as string[],
      leg,
    };
  });
}

/** Builds the ordered items; exported for the Home page's next-trip summary. */
export function timelineItems(trip: Trip): Item[] {
  const flights = trip.bookings.flatMap((leg, i) => (leg.kind === "flight" ? flightItems(leg, i) : []));
  const firstFlight = [...flights].sort((a, b) => a.sort - b.sort)[0];
  const arrivalDay = (() => {
    if (!firstFlight) return undefined;
    const metadata = (firstFlight.leg.metadata ?? {}) as Meta;
    const seg = (Array.isArray(metadata.segments) && metadata.segments.length ? (metadata.segments as Meta[])[0] : metadata);
    return localParts(str(seg.arrivalAt))?.day ?? (firstFlight.day ? addDays(firstFlight.day, num(seg.arrivalDayOffset) ?? 0) : undefined);
  })();
  const tripStart = isoDay(trip.startDate);
  const items: Item[] = [...flights];

  trip.bookings.forEach((leg, i) => {
    const metadata = (leg.metadata ?? {}) as Meta;
    if (leg.kind === "hotel") {
      const nights = num(metadata.nights);
      const quoted = isoDay(str(metadata.checkIn));
      const checkIn = quoted ?? arrivalDay ?? tripStart ?? "";
      const checkOut = isoDay(str(metadata.checkOut)) ?? (checkIn && nights ? addDays(checkIn, nights) : undefined);
      const rooms = num(metadata.rooms);
      items.push({
        key: `h${i}`,
        day: checkIn,
        // After the day's arrivals: stays carry dates, not times.
        sort: checkIn ? Date.parse(`${checkIn}T23:00:00Z`) : Number.MAX_SAFE_INTEGER - 2,
        icon: "hotel",
        kind: "Stay",
        title: leg.vendor,
        // U13: both ends carry their date ("Check-in Tue 3 Nov · Check-out Thu 5 Nov").
        when: checkIn ? `Check-in ${shortDay(checkIn)}` : "Check-in date not set",
        arrival: checkOut ? { text: `· Check-out ${shortDay(checkOut)}` } : undefined,
        details: [
          str(metadata.area), nights ? `${nights} night${nights === 1 ? "" : "s"}` : undefined,
          rooms ? `${rooms} room${rooms === 1 ? "" : "s"}` : undefined,
        ].filter(Boolean) as string[],
        leg,
        estimated: quoted ? undefined : arrivalDay ? "Dates follow the outbound flight; the quote has no stay dates." : "Dates follow the trip dates; the quote has no stay dates.",
      });
    } else if (leg.kind === "ground") {
      const transfers = num(metadata.transfers);
      const day = arrivalDay ?? tripStart ?? "";
      items.push({
        key: `g${i}`,
        day,
        sort: firstFlight ? firstFlight.sort + 1 : day ? Date.parse(`${day}T00:00:00Z`) : Number.MAX_SAFE_INTEGER - 1,
        icon: "car",
        kind: "Ground transport",
        title: leg.vendor,
        when: "During the stay",
        details: [transfers ? `${transfers} transfer${transfers === 1 ? "" : "s"}` : undefined, str(metadata.from) && str(metadata.to) ? `${metadata.from} → ${metadata.to}` : undefined].filter(Boolean) as string[],
        leg,
        estimated: "No pick-up times in the quote; shown from the arrival day.",
      });
    } else if (leg.kind === "visa" || leg.kind === "meal") {
      const day = firstFlight?.day ?? tripStart ?? "";
      items.push({
        key: `o${i}`,
        day,
        sort: firstFlight ? firstFlight.sort - 1 : day ? Date.parse(`${day}T00:00:00Z`) : 0,
        icon: leg.kind === "visa" ? "file" : "coffee",
        kind: leg.kind === "visa" ? "Visa" : "Meals",
        title: leg.vendor,
        when: leg.kind === "visa" ? "Before departure" : "During the trip",
        details: metadata.expedite ? ["Expedited"] : [],
        leg,
      });
    }
  });
  return items.sort((a, b) => a.sort - b.sort);
}

const STATUS: Record<string, { label: string; tone?: string }> = {
  draft: { label: "Quoted" },
  held: { label: "Held", tone: "amber" },
  confirmed: { label: "Confirmed", tone: "savanna" },
  cancelled: { label: "Cancelled", tone: "rose" },
};

function ExpiryNote({ leg, nowMs }: { leg: BookingLeg; nowMs: number }) {
  const status = leg.status ?? "draft";
  const at = status === "held" ? leg.heldUntil : status === "draft" ? leg.quoteExpiresAt : undefined;
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  const expired = Date.parse(at) <= nowMs;
  const what = status === "held" ? "Hold" : "Quote";
  return (
    <span className={"timeline-expiry" + (expired ? " is-expired" : "")}>
      <Icon name="clock" size={11}/> {expired ? `${what} expired ${instantLabel(at)}` : `${what} valid until ${instantLabel(at)}`}
    </span>
  );
}

export function TripTimeline({ trip }: { trip: Trip }) {
  const { mode, baseDate } = useDemoConfig();
  const items = timelineItems(trip);
  if (items.length === 0) return null;
  // Same business clock as the server: the fixed demo date in demo mode.
  const nowMs = mode === "demo" && baseDate ? Date.parse(`${baseDate}T09:00:00Z`) : Date.now();
  const days = [...new Set(items.map((item) => item.day))];
  const anySimulated = trip.bookings.some((leg) => isSimulatedSource(leg.source) || (leg.metadata as Meta)?.simulated === true);

  return (
    <section className="card trip-timeline" aria-label="Trip timeline" data-testid="trip-timeline">
      <div className="finance-section-heading">
        <Icon name="calendar" size={16} color="var(--brand)"/>
        <h2 className="section-label">Trip timeline</h2>
        {anySimulated && <SimulatedBadge detail="Schedules, holds and quote expiries are simulated example data. No tickets are issued."/>}
        <span className="timeline-note">Local times at each airport and city</span>
      </div>
      <ol className="timeline-days">
        {days.map((day) => (
          <li key={day || "undated"} className="timeline-day">
            <div className="timeline-day-label">{day ? dayLabel(day) : "Date pending"}</div>
            <ol className="timeline-items">
              {items.filter((item) => item.day === day).map((item) => {
                const status = STATUS[item.leg.status ?? "draft"] ?? STATUS.draft;
                return (
                  <li key={item.key} className="timeline-item">
                    <span className="timeline-icon" aria-hidden="true"><Icon name={item.icon} size={14}/></span>
                    <div className="timeline-main">
                      <div className="timeline-top">
                        <span className="timeline-kind">{item.kind}</span>
                        <strong className="timeline-title">{item.title}</strong>
                        <Chip tone={status.tone}>{status.label}</Chip>
                      </div>
                      <div className="timeline-when">
                        <span className="tnum timeline-time">{item.when}</span>
                        {item.arrival && <span className="tnum timeline-time">{item.arrival.text}</span>}
                        {item.arrival?.nextDay && <span className="timeline-nextday">{item.arrival.nextDay}</span>}
                        {item.zone && <span className="timeline-zone">{item.zone}</span>}
                      </div>
                      <div className="timeline-meta">
                        {item.details.length > 0 && <span>{item.details.join(" · ")}</span>}
                        {item.leg.reference && <span className="mono">Ref {item.leg.reference}</span>}
                        <ExpiryNote leg={item.leg} nowMs={nowMs}/>
                      </div>
                      {item.estimated && <div className="timeline-estimated">{item.estimated}</div>}
                    </div>
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
      </ol>
    </section>
  );
}
