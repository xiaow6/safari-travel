"use client";

/**
 * Live Finance dashboard.
 * - Aggregate simulated payments
 * - Simulated eligible VAT across the saved demo invoices
 * - Expense reconciliations still in progress, and completed ones
 */

import { useEffect, useState, type ReactNode } from "react";
import type { Receipt, Trip, VatInvoice } from "@/lib/db/schema";
import { Chip, Icon, Rand } from "./atoms";
import { useLiveTick } from "./live-refresh";
import { apiJson } from "./demo-context";
import { stageLabel } from "@/lib/travel/workflow-display";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { SimulatedBadge } from "./simulated";

type ExpensesPayload = { receipts?: Receipt[]; vatInvoices?: VatInvoice[] };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const LiveFinanceDashboard = ({ onOpenTrip, onNavigate }: { onOpenTrip: (id: string) => void; onNavigate?: (id: string) => void }) => {
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [expenses, setExpenses] = useState<ExpensesPayload | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const live = useLiveTick();

  useEffect(() => {
    let dead = false;
    setError(null);
    Promise.all([
      apiJson<{ trips?: Trip[] }>("/api/trips"),
      apiJson<ExpensesPayload>("/api/expenses"),
    ]).then(([tj, ej]) => {
      if (dead) return;
      setTrips(tj.trips ?? []);
      setExpenses(ej ?? {});
    }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload, live]);

  const header = (
    <PageHeader section="Finance" title="Expenses & VAT">
      <Chip tone="savanna" dot>Simulated finance</Chip>
    </PageHeader>
  );

  if (error != null || !trips || !expenses) {
    return (
      <div className="page">
        {header}
        <div className="page-scroll"><div className="page-content">
          {error != null ? <PageError error={error} onRetry={() => setReload((n) => n + 1)}/> : <PageLoading label="Loading finance view…"/>}
        </div></div>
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

  const groups = [
    { title: "Reconciliation queue", rows: queuedTrips, done: false, empty: "Nothing to reconcile; a reconciliation starts when a booked trip's traveller selects Reconcile expenses." },
    { title: "Completed reconciliations", rows: completedTrips, done: true, empty: "No reconciliation is finished yet; finished ones move here from the queue." },
  ];

  return (
    <div className="page">
      {header}
      <div className="page-scroll">
        <div className="page-content">
          <div className="kpi-grid">
            <Kpi label="Simulated payments" value={String(bookedTrips.length)}/>
            <Kpi label="Simulated payment total" value={<Rand amount={totalCharged}/>} mono/>
            <Kpi label="Simulated eligible VAT" value={<Rand amount={totalVat}/>} mono tone="savanna"/>
            <Kpi label="Flagged receipts" value={String(flaggedCount)} tone={flaggedCount > 0 ? "rose" : undefined} hint={flaggedCount > 0 ? "Need a business or personal decision" : "Nothing to review"}/>
          </div>

          {groups.map((group) => <section key={group.title} className="card finance-section" aria-label={group.title}>
            <div className="finance-section-heading">
              <Icon name="receipt" size={16} color="var(--brand)"/>
              <h2 className="section-label">{group.title}</h2>
              <Chip>{plural(group.rows.length, "reconciliation")}</Chip>
            </div>
            {group.rows.length === 0 && (
              <div className="finance-empty-row">
                <p className="finance-empty">{group.empty}</p>
                {onNavigate && (group.done
                  ? <button type="button" className="btn btn--secondary" onClick={() => onNavigate("expense-review")}>Open Expense review</button>
                  : <button type="button" className="btn btn--secondary" onClick={() => onNavigate("trips")}>Find a booked trip</button>)}
              </div>
            )}
            {group.rows.length > 0 && <div className="list-card">
              {group.rows.map((trip) => (
                <button
                  key={trip.id}
                  type="button"
                  className="list-row list-row--compact"
                  aria-label={`Open ${trip.destination || "reconciliation"} ${trip.id}`}
                  onClick={() => onOpenTrip(trip.id)}
                >
                  <div className="list-row-main">
                    <div className="list-row-title">{trip.destination || "Expense claim"}</div>
                    <div className="list-row-sub mono">{trip.id}</div>
                  </div>
                  <div className="list-row-meta">
                    <Chip tone={group.done ? "savanna" : "amber"} dot={!group.done}>{group.done ? "Reconciled" : stageLabel(trip)}</Chip>
                    <span className="list-row-amount"><Rand amount={trip.totalZar}/></span>
                    <Icon name="chevron" size={14} color="var(--text-3)"/>
                  </div>
                </button>
              ))}
            </div>}
          </section>)}

          <section className="card finance-section" aria-label="Simulated VAT summary">
            <div className="finance-section-heading">
              <Icon name="wallet" size={16} color="var(--brand)"/>
              <h2 className="section-label">Simulated VAT summary</h2>
              <Chip tone="savanna" dot>{plural(validVat.length, "eligible demo invoice")}</Chip>
              <SimulatedBadge detail="Simulated VAT: demonstration rules only. Nothing is filed with SARS."/>
              <span className="finance-vat-total mono tnum"><Rand amount={totalVat}/></span>
            </div>
            <p className="finance-empty">
              Totals come from the saved demo invoices. Eligibility follows demonstration rules; no tax return or payment has been submitted to SARS.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
};

const Kpi = ({ label, value, mono, tone, hint }: { label: string; value: ReactNode; mono?: boolean; tone?: "savanna" | "rose"; hint?: string }) => (
  <div className="card kpi">
    <div className="section-label">{label}</div>
    <div className={"kpi-value" + (mono ? " mono tnum" : "")} style={{ color: tone ? `var(--${tone})` : undefined }}>{value}</div>
    {hint && <div className="kpi-hint">{hint}</div>}
  </div>
);
