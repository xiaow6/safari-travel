// @ts-nocheck
"use client";

/**
 * Live My Trips list — traveller's view. Groups trips by status.
 */

import { useEffect, useState } from "react";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { stageLabel, workflowLabel } from "@/lib/travel/workflow-display";

const STATUS_GROUPS = {
  active: { label: "Active travel & booking", tone: "brand" },
  pending: { label: "In progress", tone: "amber" },
  confirmed: { label: "Confirmed bookings", tone: "savanna" },
  done: { label: "Completed", tone: "savanna" },
  cancelled: { label: "Cancelled", tone: "rose" },
};

function groupForTrip(trip) {
  if (trip.status === "cancelled" || trip.stage === "cancelled") return "cancelled";
  if (trip.pipeline === "expense") return trip.stage === "done" || (!trip.stage && trip.status === "completed") ? "done" : "pending";
  if (trip.status === "completed") return "done";
  if (trip.stage === "done" || trip.status === "booked") return "confirmed";
  if (trip.status === "in-flight" || ["book", "pay", "distribute"].includes(trip.stage)) return "active";
  return "pending";
}

export const LiveMyTrips = ({ onOpenTrip }) => {
  const [trips, setTrips] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let dead = false;
    setError(null);
    setTrips(null);
    apiJson("/api/trips")
      .then((j) => !dead && setTrips(j.trips ?? []))
      .catch((e) => !dead && setError(e.message || "Unable to load trips."));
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
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>My Trips</span>
        {trips != null && <Chip>{trips.length} total</Chip>}
      </header>

      <div style={{flex: 1, overflowY: "auto", padding: 24}}>
        <div style={{maxWidth: 1080, margin: "0 auto"}}>
          {error && <div role="alert" style={{padding: 16, color: "var(--rose)", fontSize: 13}}>{error} <button className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}>Retry</button></div>}
          {trips == null && !error && (
            <div style={{display: "flex", alignItems: "center", gap: 8, color: "var(--text-3)", fontSize: 13}}>
              <RunDot/> Loading trips…
            </div>
          )}

          {trips && trips.length === 0 && (
            <div style={{padding: 32, textAlign: "center", color: "var(--text-3)"}}>
              <Icon name="plane" size={28} color="var(--text-mute)" style={{marginBottom: 12}}/>
              <div style={{fontSize: 14}}>No trips yet. Start one from the Hub.</div>
            </div>
          )}

          {trips && Object.entries(STATUS_GROUPS).map(([key, group]) => {
            const filtered = trips.filter((trip) => groupForTrip(trip) === key);
            if (filtered.length === 0) return null;
            return (
              <div key={key} style={{marginBottom: 24}}>
                <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 10}}>
                  <div className="section-label">{group.label}</div>
                  <Chip tone={group.tone}>{filtered.length}</Chip>
                </div>
                <div className="card" style={{overflow: "hidden"}}>
                  {filtered.map((trip, i) => (
                    <div
                      key={trip.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Open ${trip.destination || "trip"} ${trip.id}`}
                      onClick={() => onOpenTrip(trip.id)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenTrip(trip.id); } }}
                      style={{
                        padding: "14px 18px",
                        borderTop: i > 0 ? "1px solid var(--divider)" : "none",
                        display: "grid",
                        gridTemplateColumns: "minmax(0, 1.8fr) 120px 120px 120px auto",
                        gap: 14, alignItems: "center",
                        cursor: "pointer",
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--hover)")}
                      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                    >
                      <div>
                        <div style={{fontSize: 14, color: "var(--text-strong)", fontWeight: 500}}>{trip.destination || "—"}</div>
                        <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>
                          <span className="mono">{trip.id}</span>
                          {trip.travellerIds?.length > 1 ? ` · ${trip.travellerIds.length} travellers` : ""}
                        </div>
                      </div>
                      <Chip tone={group.tone} dot={key === "active" || key === "pending"}>
                        {key === "confirmed" ? "Confirmed" : stageLabel(trip)}
                      </Chip>
                      <Chip>{workflowLabel(trip)}</Chip>
                      <span className="mono tnum" style={{color: "var(--text-strong)", textAlign: "right"}}>
                        <Rand amount={trip.totalZar}/>
                      </span>
                      <Icon name="chevron" size={14} color="var(--text-3)"/>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
