// @ts-nocheck
"use client";

/**
 * Live Finance dashboard.
 * - Aggregate trip totals (booked + paid)
 * - VAT recoverable across all trips
 * - List of trips needing expense reconciliation (status=completed, no journal entry yet)
 */

import { useEffect, useState } from "react";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { apiJson } from "./demo-context";

export const LiveFinanceDashboard = ({ onOpenTrip }) => {
  const [trips, setTrips] = useState(null);
  const [expenses, setExpenses] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let dead = false;
    setError(null);
    setTrips(null);
    setExpenses(null);
    Promise.all([
      apiJson("/api/trips"),
      apiJson("/api/expenses"),
    ]).then(([tj, ej]) => {
      if (dead) return;
      setTrips(tj.trips ?? []);
      setExpenses(ej ?? null);
    }).catch((e) => !dead && setError(e.message || "Unable to load finance view."));
    return () => { dead = true; };
  }, [reload]);

  if (error) return <div role="alert" style={{padding: 24, color: "var(--rose)", fontSize: 13}}>{error} <button className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}>Retry</button></div>;

  if (!trips || !expenses) {
    return (
      <div style={{flex: 1, display: "grid", placeItems: "center", color: "var(--text-3)", fontSize: 13}}>
        <RunDot/> Loading finance view…
      </div>
    );
  }

  const bookedTrips = trips.filter((t) => t.pipeline !== "expense" && t.paymentRecord);
  const expenseTrips = trips.filter((t) => t.pipeline === "expense" && t.status !== "cancelled" && t.stage !== "cancelled");
  const completedTrips = expenseTrips.filter((t) => t.stage === "done");
  const queuedTrips = expenseTrips.filter((t) => t.stage !== "done");
  const totalCharged = bookedTrips.reduce((s, t) => s + (t.paymentRecord?.chargedZar ?? 0), 0);
  const validVat = (expenses.vatInvoices ?? []).filter((v) => v.sarsValid);
  const totalVat = validVat.reduce((s, v) => s + v.vatZar, 0);
  const flaggedCount = (expenses.receipts ?? []).filter((r) => r.status === "flag").length;

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
        <span className="section-label">Finance</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Expenses & VAT</span>
        <Chip tone="savanna" dot>Simulated finance</Chip>
      </header>

      <div style={{flex: 1, overflowY: "auto", padding: 24}}>
        <div style={{maxWidth: 1080, margin: "0 auto"}}>

          {/* KPI row */}
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14, marginBottom: 24}}>
            <Kpi label="Simulated payments" value={String(bookedTrips.length)}/>
            <Kpi label="Simulated payment total" value={<Rand amount={totalCharged}/>} mono/>
            <Kpi label="Simulated eligible VAT" value={<Rand amount={totalVat}/>} mono tone="savanna"/>
            <Kpi label="Flagged receipts" value={String(flaggedCount)} tone={flaggedCount > 0 ? "rose" : undefined}/>
          </div>

          {/* Expense pipeline queue */}
          {[{ title: "Reconciliation queue", rows: queuedTrips, done: false }, { title: "Completed reconciliations", rows: completedTrips, done: true }].map((group) => <div key={group.title} className="card" style={{padding: 18, marginBottom: 20}}>
            <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
              <Icon name="receipt" size={16} color="var(--brand)"/>
              <div className="section-label">{group.title}</div>
              <Chip>{group.rows.length} trips</Chip>
            </div>
            {group.rows.length === 0 && (
              <div style={{padding: 12, color: "var(--text-3)", fontSize: 12}}>
                {group.done ? "No completed reconciliations yet." : "Nothing to reconcile right now."}
              </div>
            )}
            {group.rows.map((trip, i) => (
              <div
                key={trip.id}
                role="button"
                tabIndex={0}
                aria-label={`Open ${trip.destination || "reconciliation"} ${trip.id}`}
                onClick={() => onOpenTrip(trip.id)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenTrip(trip.id); } }}
                style={{
                  padding: "10px 12px",
                  borderTop: i > 0 ? "1px solid var(--divider)" : "none",
                  display: "grid", gridTemplateColumns: "minmax(0, 2fr) 120px 100px 100px", gap: 12,
                  alignItems: "center", cursor: "pointer",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "var(--hover)")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              >
                <div>
                  <div style={{fontSize: 13, color: "var(--text-strong)"}}>{trip.destination}</div>
                  <div className="mono" style={{fontSize: 10, color: "var(--text-3)"}}>{trip.id}</div>
                </div>
                <Chip tone={group.done ? "savanna" : "amber"} dot={!group.done}>{trip.stage || trip.status}</Chip>
                <span className="mono tnum" style={{fontSize: 12, color: "var(--text-strong)"}}>
                  <Rand amount={trip.totalZar}/>
                </span>
                <Icon name="chevron" size={14} color="var(--text-3)"/>
              </div>
            ))}
          </div>)}

          {/* VAT batch */}
          <div className="card" style={{padding: 18}}>
            <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
              <Icon name="wallet" size={16} color="var(--brand)"/>
              <div className="section-label">Simulated VAT summary</div>
              <Chip tone="savanna" dot>{validVat.length} eligible demo invoices</Chip>
              <div style={{flex: 1}}/>
              <span className="mono tnum" style={{fontSize: 18, color: "var(--savanna)"}}>
                <Rand amount={totalVat}/>
              </span>
            </div>
            <div style={{fontSize: 11, color: "var(--text-3)", lineHeight: 1.55}}>
              Totals come from the saved demo invoices. Eligibility follows demonstration rules; no tax return or payment has been submitted to SARS.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const Kpi = ({ label, value, mono, tone }) => (
  <div className="card" style={{padding: 14}}>
    <div className="section-label">{label}</div>
    <div className={mono ? "mono tnum" : undefined} style={{fontSize: 22, color: tone === "savanna" ? "var(--savanna)" : tone === "rose" ? "var(--rose)" : "var(--text-strong)", marginTop: 4}}>
      {value}
    </div>
  </div>
);
