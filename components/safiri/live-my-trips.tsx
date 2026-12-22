"use client";

/**
 * My Trips — the person's own and fellow-traveller trips, with travel dates:
 * Waiting (being planned or decided), Upcoming (booked, not yet over), Past,
 * Cancelled. Expense claims are on the Expenses page, not here.
 */

import { useEffect, useState } from "react";
import type { Trip } from "@/lib/db/schema";
import { Chip, Icon, Rand } from "./atoms";
import { isTravellerView } from "./traveller-trip";
import { useLiveTick } from "./live-refresh";
import { apiJson } from "./demo-context";
import { workflowLabel } from "@/lib/travel/workflow-display";
import { stepLabel } from "./trip-labels";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { useBusinessNow } from "./policy-display";
import { fmtDayRange, saDay } from "./format";

type GroupKey = "waiting" | "upcoming" | "past" | "cancelled";

const STATUS_GROUPS: Record<GroupKey, { label: string; tone: string }> = {
  waiting: { label: "Waiting", tone: "amber" },
  upcoming: { label: "Upcoming", tone: "savanna" },
  past: { label: "Past", tone: "" },
  cancelled: { label: "Cancelled", tone: "rose" },
};

const day = (value?: string | null) => (value ?? "").slice(0, 10);

function groupForTrip(trip: Trip, today: string): GroupKey {
  if (trip.status === "cancelled" || trip.stage === "cancelled") return "cancelled";
  const booked = trip.stage === "done" || ["booked", "in-flight", "completed"].includes(trip.status ?? "") || ["book", "pay", "distribute"].includes(trip.stage ?? "");
  if (!booked) return "waiting";
  const last = day(trip.endDate) || day(trip.startDate);
  return trip.status === "completed" || (last && last < today) ? "past" : "upcoming";
}

/** Upcoming: soonest first. Past: most recent first. Waiting: by travel date. */
function sortGroup(key: GroupKey, trips: Trip[]): Trip[] {
  const start = (t: Trip) => day(t.startDate) || "9999";
  return [...trips].sort((a, b) => key === "past" || key === "cancelled" ? start(b).localeCompare(start(a)) : start(a).localeCompare(start(b)));
}

export const LiveMyTrips = ({ onOpenTrip, onNavigate }: { onOpenTrip: (id: string) => void; onNavigate?: (id: string) => void }) => {
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const live = useLiveTick();
  const today = saDay(useBusinessNow(60_000));

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<{ trips?: Trip[] }>("/api/trips")
      .then((j) => { if (!dead) setTrips((j.trips ?? []).filter((trip) => trip.pipeline !== "expense")); })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload, live]);

  return (
    <div className="page">
      <PageHeader section="Work" title="My Trips">
        {trips != null && <Chip>{trips.length} total</Chip>}
      </PageHeader>

      <div className="page-scroll">
        <div className="page-content">
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {trips == null && error == null && <PageLoading label="Loading trips…"/>}

          {trips && trips.length === 0 && (
            <div className="page-empty">
              <Icon name="plane" size={26} color="var(--text-mute)"/>
              <p data-testid="empty-state">You have no trips yet; describe one in the AI Hub and Safiri prepares the options and the approval.</p>
              {onNavigate && <button type="button" className="btn btn--primary" onClick={() => onNavigate("hub")}><Icon name="arrow" size={13}/> Plan a trip</button>}
            </div>
          )}

          {trips && trips.length > 0 && onNavigate && (
            <p className="list-note">Expense claims are on the <button type="button" className="link-button" onClick={() => onNavigate("expenses")}>Expenses</button> page.</p>
          )}
          {trips && (Object.entries(STATUS_GROUPS) as [GroupKey, { label: string; tone: string }][]).map(([key, group]) => {
            const filtered = sortGroup(key, trips.filter((trip) => groupForTrip(trip, today) === key));
            if (filtered.length === 0) return null;
            return (
              <section key={key} className="list-group" aria-label={group.label}>
                <div className="list-group-heading">
                  <h2 className="section-label">{group.label}</h2>
                  <Chip tone={group.tone || undefined}>{filtered.length}</Chip>
                </div>
                <div className="card list-card">
                  {filtered.map((trip) => {
                    const travellers = trip.travellerIds?.length ?? 1;
                    return (
                      <button
                        key={trip.id}
                        type="button"
                        className="list-row"
                        aria-label={`Open ${trip.destination || "trip"} ${trip.id}`}
                        onClick={() => onOpenTrip(trip.id)}
                      >
                        <div className="list-row-main">
                          <div className="list-row-title">{trip.origin && trip.pipeline !== "expense" ? `${trip.origin} → ` : ""}{trip.destination || "—"}</div>
                          <div className="list-row-dates" data-testid="trip-dates">{fmtDayRange(trip.startDate, trip.endDate) || "Dates not set yet"}</div>
                          <div className="list-row-sub">
                            <span className="mono">{trip.id}</span> · {isTravellerView(trip) ? "You are a traveller" : workflowLabel(trip)}
                            {travellers > 1 ? ` · ${travellers} travellers` : ""}
                          </div>
                        </div>
                        <div className="list-row-meta">
                          <Chip tone={group.tone || undefined} dot={key === "waiting"}>
                            {key === "upcoming" ? "Confirmed" : key === "past" ? "Travelled" : stepLabel(trip)}
                          </Chip>
                          {!isTravellerView(trip) && (trip as { submissionHold?: { code?: string } }).submissionHold?.code === "policy_justification_required" && trip.stage === "plan" && (
                            <Chip tone="rose">Needs a policy reason</Chip>
                          )}
                          {isTravellerView(trip) ? <span className="list-row-amount list-row-amount--none">Itinerary only</span> : <span className="list-row-amount"><Rand amount={trip.totalZar}/></span>}
                          <Icon name="chevron" size={14} color="var(--text-3)"/>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
};
