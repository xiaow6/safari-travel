"use client";

/**
 * Live Approvals queue — reviewer's view.
 * Lists trips waiting on a manager, department or finance decision.
 * Selecting a row opens the trip in LiveTripStage, where the decision is made.
 */

import { useEffect, useState } from "react";
import type { Trip } from "@/lib/db/schema";
import { Avatar, Chip, Icon, Rand, RunDot } from "./atoms";
import { useLiveTick } from "./live-refresh";
import { apiJson } from "./demo-context";
import { currentReviewer, stageLabel, workflowLabel } from "@/lib/travel/workflow-display";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { useAuth } from "./auth-context";

const isAwaitingDecision = (t: Trip) =>
  !["done", "cancelled"].includes(t.stage ?? "") &&
  t.stage !== "self-confirm" &&
  !["cancelled", "completed", "booked"].includes(t.status) &&
  (t.status === "awaiting-approval" || ["approve", "finance-approve"].includes(t.stage ?? ""));

export const LiveApprovalsQueue = ({ onOpenTrip, onNavigate }: { onOpenTrip: (id: string) => void; onNavigate?: (id: string) => void }) => {
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const { sessionRequired, isCurrentUser } = useAuth();
  const live = useLiveTick();

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<{ trips?: Trip[] }>("/api/trips")
      .then((j) => { if (!dead) setTrips((j.trips ?? []).filter(isAwaitingDecision)); })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload, live]);

  return (
    <div className="page">
      <PageHeader section="Work" title="Approvals queue">
        {trips != null && <Chip tone={trips.length > 0 ? "amber" : "savanna"}>{trips.length} awaiting</Chip>}
        {trips != null && sessionRequired && trips.some((t) => isCurrentUser(currentReviewer(t)?.actorId)) && <Chip>{trips.filter((t) => isCurrentUser(currentReviewer(t)?.actorId)).length} yours to decide</Chip>}
      </PageHeader>

      <div className="page-scroll">
        <div className="page-content">
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {trips == null && error == null && <PageLoading label="Loading queue…"/>}

          {trips && trips.length === 0 && (
            <div className="page-empty">
              <Icon name="check" size={26} color="var(--savanna)"/>
              <p data-testid="empty-state">Nothing is waiting for a decision; new requests that need a manager or finance decision appear here.</p>
              {onNavigate && <button type="button" className="btn btn--secondary" onClick={() => onNavigate("trips")}>Open My Trips</button>}
            </div>
          )}

          {trips && trips.length > 0 && (
            <div className="card list-card">
              {trips.map((trip) => {
                const reviewer = currentReviewer(trip);
                const travellers = trip.travellerIds?.length ?? 1;
                const mine = sessionRequired && isCurrentUser(reviewer?.actorId);
                return (
                  <button
                    key={trip.id}
                    type="button"
                    className="list-row"
                    aria-label={`${sessionRequired && !mine ? "Open" : "Review"} ${trip.destination || "trip"} ${trip.id}`}
                    onClick={() => onOpenTrip(trip.id)}
                  >
                    <div className="list-row-main">
                      <div className="list-row-eyebrow">
                        <span className="mono">{trip.id}</span>
                        <Chip tone="brand">{workflowLabel(trip)}</Chip>
                      </div>
                      <div className="list-row-title">{trip.origin ? `${trip.origin} → ` : ""}{trip.destination || "—"}</div>
                      {trip.initialPrompt && <div className="list-row-sub list-row-clamp">{trip.initialPrompt}</div>}
                    </div>
                    <div className="list-row-meta">
                      <div className="list-row-person">
                        <Avatar name={reviewer?.actorName ?? trip.ownerId} size={28}/>
                        <div>
                          <div className="list-row-person-name">{sessionRequired ? (mine ? "Your decision" : `Waiting on ${reviewer?.actorName ?? "the reviewer"}`) : reviewer?.actorName ?? "Manager review"}</div>
                          <div className="list-row-sub">{stageLabel(trip)} · {travellers} traveller{travellers === 1 ? "" : "s"}</div>
                        </div>
                      </div>
                      <span className="list-row-amount"><Rand amount={trip.totalZar}/></span>
                      <Icon name="chevron" size={14} color="var(--text-3)"/>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
