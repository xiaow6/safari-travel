// @ts-nocheck
"use client";

/**
 * Live Approvals queue — manager's view.
 * Lists all trips with status === "awaiting-approval" or stage === "approve".
 * Click a row → opens the trip in LiveTripStage (where the Approve view shows).
 */

import { useEffect, useState } from "react";
import { Avatar, Chip, Icon, Rand, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { currentReviewer, stageLabel, workflowLabel } from "@/lib/travel/workflow-display";

export const LiveApprovalsQueue = ({ onOpenTrip }) => {
  const [trips, setTrips] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let dead = false;
    setError(null);
    setTrips(null);
    apiJson("/api/trips")
      .then((j) => {
        if (dead) return;
        const queue = (j.trips ?? []).filter((t) =>
          !["done", "cancelled"].includes(t.stage) &&
          t.stage !== "self-confirm" &&
          !["cancelled", "completed", "booked"].includes(t.status) &&
          (t.status === "awaiting-approval" || ["approve", "finance-approve"].includes(t.stage))
        );
        setTrips(queue);
      })
      .catch((e) => !dead && setError(String(e?.message ?? e)));
    return () => { dead = true; };
  }, [reload]);

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{
        height: 52, padding: "0 24px",
        borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "center", gap: 12,
        background: "var(--bg)", flexShrink: 0,
      }}>
        <span className="section-label">Work</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Approvals queue</span>
        {trips != null && <Chip tone={trips.length > 0 ? "rose" : "savanna"}>{trips.length} awaiting</Chip>}
      </header>

      <div style={{flex: 1, overflowY: "auto", padding: 24}}>
        <div style={{maxWidth: 1080, margin: "0 auto"}}>
          {error && (
            <div role="alert" style={{padding: 12, marginBottom: 14, background: "var(--rose-tint)", border: "1px solid var(--rose)", borderRadius: 8, fontSize: 12, color: "var(--rose)"}}>{error} <button className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}>Retry</button></div>
          )}

          {trips == null && !error && (
            <div style={{display: "flex", alignItems: "center", gap: 8, color: "var(--text-3)", fontSize: 13}}>
              <RunDot/> Loading queue…
            </div>
          )}

          {trips && trips.length === 0 && (
            <div style={{padding: 24, textAlign: "center", color: "var(--text-3)"}}>
              <Icon name="check" size={28} color="var(--savanna)" style={{marginBottom: 12}}/>
              <div style={{fontSize: 14}}>Inbox zero. No trips awaiting approval.</div>
            </div>
          )}

          {trips && trips.length > 0 && (
            <div className="card" style={{overflow: "hidden"}}>
              {trips.map((trip, i) => (
                <div
                  key={trip.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Review ${trip.destination || "trip"} ${trip.id}`}
                  onClick={() => onOpenTrip(trip.id)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenTrip(trip.id); } }}
                  style={{
                    padding: "16px 20px",
                    borderTop: i > 0 ? "1px solid var(--divider)" : "none",
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1.5fr) auto",
                    gap: 14, alignItems: "center",
                    cursor: "pointer",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = "var(--hover)")}
                  onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <div>
                    <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 4}}>
                      <span className="mono" style={{fontSize: 10, color: "var(--text-3)"}}>{trip.id}</span>
                      <Chip tone="brand">{workflowLabel(trip)}</Chip>
                    </div>
                    <div style={{fontSize: 14, color: "var(--text-strong)", fontWeight: 500}}>{trip.destination || "—"}</div>
                    <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>
                      {trip.initialPrompt ? trip.initialPrompt.slice(0, 100) + (trip.initialPrompt.length > 100 ? "…" : "") : "—"}
                    </div>
                  </div>
                  <div style={{display: "flex", alignItems: "center", gap: 10}}>
                    <Avatar name={currentReviewer(trip)?.actorName ?? trip.ownerId} size={28}/>
                    <div>
                      <div style={{fontSize: 12, color: "var(--text-strong)"}}>{currentReviewer(trip)?.actorName ?? "Manager review"}</div>
                      <div style={{fontSize: 10, color: "var(--text-3)"}}>
                        {stageLabel(trip)} · {trip.travellerIds?.length ?? 1} traveller{(trip.travellerIds?.length ?? 1) === 1 ? "" : "s"}
                      </div>
                    </div>
                  </div>
                  <div className="mono tnum" style={{textAlign: "right", color: "var(--text-strong)"}}>
                    <Rand amount={trip.totalZar}/>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
