"use client";

/**
 * A trip as a fellow traveller sees it (trip.view === "traveller", built by
 * lib/auth/trip-view.ts): where and when, who travels, the itinerary and
 * downloads. The response carries no amounts, approvals or policy results,
 * so this page has no money or decision widgets at all.
 */

import type { Trip } from "@/lib/db/schema";
import { Chip, Icon } from "./atoms";
import { TripTimeline } from "./trip-timeline";

export type TravellerTrip = {
  view: "traveller";
  id: string;
  pipeline: string;
  stage?: string;
  status: string;
  origin?: string;
  destination?: string;
  startDate?: string;
  endDate?: string;
  purpose?: string;
  travellerIds: string[];
  travellers: Array<{ id: string; firstName: string; lastName: string; hasPassport?: boolean }>;
  bookings: Trip["bookings"];
  myInfoCollection: { status: string } | null;
  updatedAt: string;
};

export const isTravellerView = (trip: unknown): trip is TravellerTrip => (trip as { view?: string } | null)?.view === "traveller";

const STATUS: Record<string, { label: string; tone?: string }> = {
  draft: { label: "Being planned", tone: "brand" },
  "awaiting-approval": { label: "Waiting for approval", tone: "amber" },
  approved: { label: "Approved, being booked", tone: "brand" },
  booked: { label: "Booked", tone: "savanna" },
  "in-flight": { label: "Travelling", tone: "savanna" },
  completed: { label: "Completed", tone: "savanna" },
  cancelled: { label: "Cancelled", tone: "rose" },
};
const INFO: Record<string, string> = {
  pending: "The organiser has asked for your travel details. Use the link they sent you.",
  sent: "The organiser has asked for your travel details. Use the link they sent you.",
  submitted: "Your travel details are with the organiser.",
  complete: "Your travel details are with the organiser.",
  completed: "Your travel details are with the organiser.",
};
const day = (iso?: string) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

export function TravellerTripPage({ trip, onBack }: { trip: TravellerTrip; onBack: () => void }) {
  const status = STATUS[trip.status] ?? { label: trip.status };
  const me = trip.travellers.find((t) => t.hasPassport !== undefined);
  const booked = trip.bookings.some((b) => b.status === "held" || b.status === "confirmed");
  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header className="trip-header">
        <button type="button" className="btn btn--ghost btn--icon" onClick={onBack} aria-label="Back"><Icon name="arrowL" size={14}/></button>
        <span className="section-label trip-header-id">{trip.id}</span>
        <Chip tone={status.tone} dot={trip.status !== "cancelled" && trip.status !== "completed"}>{status.label}</Chip>
      </header>
      <div className="trip-summary traveller-summary">
        <div><div className="trip-summary-label">Trip</div><div className="trip-summary-value">{trip.origin ? `${trip.origin} → ` : ""}{trip.destination || "—"}</div></div>
        <div><div className="trip-summary-label">Dates</div><div className="trip-summary-value">{day(trip.startDate)} – {day(trip.endDate)}</div></div>
        <div><div className="trip-summary-label">Travellers</div><div className="trip-summary-value">{trip.travellers.map((t) => `${t.firstName} ${t.lastName}`.trim()).filter(Boolean).join(", ") || String(trip.travellerIds.length)}</div></div>
      </div>
      <div className="trip-human-pane">
        <div style={{maxWidth: 900, margin: "0 auto"}}>
          <section className="card traveller-card" aria-label="Your place on this trip">
            <div className="traveller-card-head">
              <Icon name="users" size={16} color="var(--brand)"/>
              <h2 className="section-label">You are travelling on this trip</h2>
            </div>
            {trip.purpose && <p className="traveller-purpose">{trip.purpose}</p>}
            <p className="traveller-note">
              Someone else organises this trip. You see where and when you travel; costs and approvals stay with the organiser and their approvers.
            </p>
            <ul className="traveller-facts">
              {me && <li><Icon name={me.hasPassport ? "check" : "alert"} size={13} color={me.hasPassport ? "var(--savanna)" : "var(--amber)"}/> {me.hasPassport ? "Your passport details are on file." : "No passport details on file for you yet."}</li>}
              {trip.myInfoCollection && <li><Icon name="info" size={13} color="var(--brand)"/> {INFO[trip.myInfoCollection.status] ?? "The organiser is collecting travel details."}</li>}
              <li><Icon name="calendar" size={13} color="var(--brand)"/> {booked ? "Download the itinerary or add it to your calendar below." : "The itinerary becomes final once the trip is booked."}</li>
            </ul>
            {trip.bookings.length > 0 && (
              <div className="traveller-downloads">
                <a className="btn btn--secondary" href={`/api/trips/${encodeURIComponent(trip.id)}/export?format=itinerary`}><Icon name="download" size={12}/> Itinerary (text)</a>
                <a className="btn btn--secondary" href={`/api/trips/${encodeURIComponent(trip.id)}/export?format=calendar`}><Icon name="calendar" size={12}/> Add to calendar</a>
              </div>
            )}
          </section>
          {trip.status !== "cancelled" && trip.bookings.length > 0 && <TripTimeline trip={trip as unknown as Trip}/>}
          {trip.bookings.length === 0 && (
            <div className="card review-empty"><p>No travel has been chosen for this trip yet. The organiser&apos;s choices appear here once they are made.</p></div>
          )}
        </div>
      </div>
    </div>
  );
}
