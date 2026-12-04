"use client";

/**
 * Live My Trips list — traveller's view. Groups trips by status.
 */

import { useEffect, useState } from "react";
import type { Trip } from "@/lib/db/schema";
import { Chip, Icon, Rand } from "./atoms";
import { isTravellerView } from "./traveller-trip";
import { useLiveTick } from "./live-refresh";
import { apiJson } from "./demo-context";
import { stageLabel, workflowLabel } from "@/lib/travel/workflow-display";
import { PageError, PageHeader, PageLoading } from "./page-chrome";

type GroupKey = "active" | "pending" | "confirmed" | "done" | "cancelled";

const STATUS_GROUPS: Record<GroupKey, { label: string; tone: string }> = {
  active: { label: "Active travel & booking", tone: "brand" },
  pending: { label: "In progress", tone: "amber" },
  confirmed: { label: "Confirmed bookings", tone: "savanna" },
  done: { label: "Completed", tone: "savanna" },
  cancelled: { label: "Cancelled", tone: "rose" },
};

function groupForTrip(trip: Trip): GroupKey {
  if (trip.status === "cancelled" || trip.stage === "cancelled") return "cancelled";
  if (trip.pipeline === "expense") return trip.stage === "done" || (!trip.stage && trip.status === "completed") ? "done" : "pending";
  if (trip.status === "completed") return "done";
  if (trip.stage === "done" || trip.status === "booked") return "confirmed";
  if (trip.status === "in-flight" || ["book", "pay", "distribute"].includes(trip.stage ?? "")) return "active";
  return "pending";
}

export const LiveMyTrips = ({ onOpenTrip, onNavigate }: { onOpenTrip: (id: string) => void; onNavigate?: (id: string) => void }) => {
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const live = useLiveTick();

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<{ trips?: Trip[] }>("/api/trips")
      .then((j) => { if (!dead) setTrips(j.trips ?? []); })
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

          {trips && (Object.entries(STATUS_GROUPS) as [GroupKey, { label: string; tone: string }][]).map(([key, group]) => {
            const filtered = trips.filter((trip) => groupForTrip(trip) === key);
            if (filtered.length === 0) return null;
            return (
              <section key={key} className="list-group" aria-label={group.label}>
                <div className="list-group-heading">
                  <h2 className="section-label">{group.label}</h2>
                  <Chip tone={group.tone}>{filtered.length}</Chip>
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
                          <div className="list-row-sub">
                            <span className="mono">{trip.id}</span> · {isTravellerView(trip) ? "You are a traveller" : workflowLabel(trip)}
                            {travellers > 1 ? ` · ${travellers} travellers` : ""}
                          </div>
                        </div>
                        <div className="list-row-meta">
                          <Chip tone={group.tone} dot={key === "active" || key === "pending"}>
                            {key === "confirmed" ? "Confirmed" : stageLabel(trip)}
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
