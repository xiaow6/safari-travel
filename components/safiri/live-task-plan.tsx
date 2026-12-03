// @ts-nocheck
"use client";

/**
 * LiveTaskPlan — wraps TaskPlanView with API-driven state.
 *
 * Source of truth is the backend: every Continue / Approve / Decline /
 * Yes / No click POSTs to /api/tasks/{id}/advance with the operation key,
 * the server applies effects (audit, status change, etc.), and we re-render
 * from the response. No client-only state machines.
 */

import { useEffect, useMemo, useState } from "react";
import { Avatar, Chip, Icon, RunDot } from "./atoms";
import { stepViews } from "./step-views";

const VIEW_BY_KIND = {
  "trip-brief": stepViews.Step1_TripBrief,
  "qr-collect": stepViews.Step2_PassportCollect,
  "booking-search": stepViews.Step3_BookingSearch,
  "compliance-check": stepViews.Step4_PolicyCheck,
  "approval-routing": stepViews.Step5_Approval,
  "approval-decision": stepViews.Step5_Approval,
  "distributed": stepViews.Step6_Distributed,
  // No bespoke view for these yet — operations footer carries the action UI.
  "auto-stamp": null,
  "visa-expedite": null,
  "expense-reconcile": null,
  "change-flow": null,
};

export const LiveTaskPlan = ({ taskId, onBack }) => {
  const [task, setTask] = useState(null);
  const [trip, setTrip] = useState(null);
  const [spec, setSpec] = useState(null);
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  // Initial load: fetch task + the pattern catalogue.
  useEffect(() => {
    let dead = false;
    setTask(null);
    setTrip(null);
    setSpec(null);
    setError(null);
    Promise.all([
      fetch(`/api/tasks/${taskId}`).then((r) => r.json()),
      fetch("/api/patterns").then((r) => r.json()),
    ])
      .then(async ([tj, pj]) => {
        if (dead) return;
        if (!tj.task) {
          setError("Task not found.");
          return;
        }
        setTask(tj.task);
        const found = pj.patterns.find((p) => p.id === tj.task.pattern);
        setSpec(found ?? null);
        if (tj.task.tripId) {
          const tr = await fetch(`/api/trips/${tj.task.tripId}`).then((r) => r.json()).catch(() => null);
          if (!dead && tr?.trip) setTrip(tr.trip);
        }
      })
      .catch((e) => !dead && setError(String(e?.message ?? e)));
    return () => {
      dead = true;
    };
  }, [taskId]);

  const refreshTrip = async (tripId) => {
    if (!tripId) return;
    try {
      const tr = await fetch(`/api/trips/${tripId}`).then((r) => r.json());
      if (tr?.trip) setTrip(tr.trip);
    } catch {}
  };

  const advance = async (stepKey, opKey, note) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const r = await fetch(`/api/tasks/${taskId}/advance`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stepKey, opKey, note }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error || `HTTP ${r.status}`);
      } else {
        setTask(j.task);
        if (j.task?.tripId) refreshTrip(j.task.tripId);
      }
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setPending(false);
    }
  };

  if (error) {
    return (
      <div style={{flex: 1, display: "grid", placeItems: "center", padding: 40}}>
        <div style={{textAlign: "center"}}>
          <Icon name="alert" size={32} color="var(--rose)" style={{marginBottom: 12}}/>
          <div style={{fontSize: 14, color: "var(--text-strong)", marginBottom: 6}}>Could not load task</div>
          <div style={{fontSize: 12, color: "var(--text-3)"}}>{error}</div>
          <button onClick={onBack} className="btn btn--secondary" style={{marginTop: 16}}>
            Back
          </button>
        </div>
      </div>
    );
  }
  if (!task || !spec) {
    return (
      <div style={{flex: 1, display: "grid", placeItems: "center", color: "var(--text-3)", fontSize: 13}}>
        <div><RunDot/> Loading task…</div>
      </div>
    );
  }

  const activeStepIdx = Math.min(task.currentStep, task.steps.length - 1);
  const activeStep = task.steps[activeStepIdx];
  const activeSpec = spec.steps[activeStepIdx];

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{
        height: 52, padding: "0 24px",
        borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "center", gap: 12,
        background: "var(--bg)", flexShrink: 0,
      }}>
        <button className="btn btn--ghost" onClick={onBack} style={{padding: "4px 8px"}}>
          <Icon name="arrowL" size={14}/>
        </button>
        <span className="section-label">{task.id}</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>{spec.title}</span>
        <Chip tone={task.status === "completed" ? "savanna" : task.status === "needs-input" ? "rose" : "brand"} dot>
          {task.status}
        </Chip>
        <div style={{flex: 1}}/>
        <span style={{fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>
          Step {Math.min(task.currentStep + 1, task.totalSteps)} of {task.totalSteps}
        </span>
      </header>

      <div style={{
        flex: 1, display: "grid",
        gridTemplateColumns: "minmax(280px, 320px) minmax(0, 1fr)",
        overflow: "hidden",
      }}>
        {/* LEFT — step timeline */}
        <div style={{
          borderRight: "1px solid var(--border)",
          background: "var(--surface)",
          display: "flex", flexDirection: "column",
          overflow: "hidden",
        }}>
          <div style={{padding: "16px 18px 12px", borderBottom: "1px solid var(--border)"}}>
            <div className="section-label" style={{marginBottom: 6}}>Original request</div>
            <div style={{
              fontSize: 13, color: "var(--text-strong)", lineHeight: 1.5,
              background: "var(--surface-2)", padding: "10px 12px",
              borderRadius: 8, border: "1px solid var(--border)",
              fontStyle: "italic",
            }}>
              &ldquo;{task.userPrompt}&rdquo;
            </div>
          </div>
          <div style={{padding: "12px 18px 8px", display: "flex", alignItems: "center", gap: 8}}>
            <Icon name="sparkle" size={12} color="var(--brand)"/>
            <span className="section-label">Plan · {task.totalSteps} steps</span>
          </div>
          <div style={{flex: 1, overflowY: "auto"}}>
            {task.steps.map((s, i) => {
              const sSpec = spec.steps[i];
              return (
                <div key={s.idx} style={{
                  display: "flex", gap: 12,
                  padding: "12px 18px",
                  borderLeft: `2px solid ${i === activeStepIdx ? "var(--brand)" : "transparent"}`,
                  background: i === activeStepIdx ? "var(--surface-2)" : "transparent",
                }}>
                  <div style={{
                    width: 22, height: 22, borderRadius: 6,
                    background: s.state === "done" ? "var(--savanna-tint)"
                              : s.state === "needs-input" ? "var(--rose-tint)"
                              : s.state === "running" ? "var(--brand-tint)"
                              : "var(--surface-2)",
                    color: s.state === "done" ? "var(--savanna)"
                         : s.state === "needs-input" ? "var(--rose)"
                         : s.state === "running" ? "var(--brand)"
                         : "var(--text-mute)",
                    border: `1px solid ${s.state === "pending" ? "var(--border)"
                                       : s.state === "done" ? "var(--savanna)"
                                       : s.state === "running" ? "var(--brand)"
                                       : "var(--rose)"}`,
                    display: "grid", placeItems: "center",
                    fontSize: 10, fontWeight: 600, fontFamily: "var(--font-mono)",
                    flexShrink: 0,
                  }}>
                    {s.state === "done" ? <Icon name="check" size={10}/>
                     : s.state === "running" ? <RunDot color="var(--brand)"/>
                     : i + 1}
                  </div>
                  <div style={{flex: 1, minWidth: 0}}>
                    <div style={{fontSize: 12, color: "var(--text-strong)", fontWeight: 500}}>{s.title}</div>
                    <div style={{fontSize: 10, color: "var(--text-3)", marginTop: 2, fontFamily: "var(--font-mono)"}}>
                      {sSpec?.agent ?? s.agent} · {s.state}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* RIGHT — current step pane */}
        <div style={{overflow: "hidden", background: "var(--bg)", display: "flex", flexDirection: "column"}}>
          {/* Live order banner — proves each mock is a fresh order */}
          <div style={{
            padding: "12px 28px",
            background: "var(--surface-2)",
            borderBottom: "1px solid var(--border)",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: 14,
            alignItems: "center",
          }}>
            <Kv l="Order" v={task.id} mono/>
            <Kv l="Trip" v={trip?.id ?? "—"} mono/>
            <Kv l="Destination" v={trip?.destination ?? "—"}/>
            <Kv l="Travellers" v={String(trip?.travellerIds?.length ?? 0)}/>
            <Kv l="Total (ZAR)" v={trip ? `R ${Math.round(trip.totalZar).toLocaleString("en-ZA").replace(/,/g, " ")}` : "—"} mono/>
            <Kv l="Trip status" v={trip?.status ?? "—"}/>
            <Kv l="Created" v={task.createdAt ? new Date(task.createdAt).toLocaleTimeString("en-ZA", {hour12: false}) : "—"} mono/>
          </div>

          {/* AI Say card */}
          {activeStep?.aiSay && (
            <div style={{padding: "20px 28px 0", maxWidth: 900, margin: "0 auto", width: "100%"}}>
              <div style={{
                padding: "14px 18px",
                background: "var(--brand-tint)",
                border: "1px solid var(--brand-border)",
                borderLeft: "3px solid var(--brand)",
                borderRadius: 12,
                display: "flex", gap: 14, alignItems: "flex-start",
              }}>
                <div style={{
                  width: 30, height: 30, borderRadius: 8,
                  background: "var(--brand)", color: "var(--bg)",
                  display: "grid", placeItems: "center", flexShrink: 0,
                }}>
                  <Icon name="sparkle" size={14}/>
                </div>
                <div style={{flex: 1, minWidth: 0}}>
                  <div style={{
                    fontSize: 10, color: "var(--brand)",
                    fontFamily: "var(--font-mono)", letterSpacing: "0.06em",
                    textTransform: "uppercase", marginBottom: 4,
                  }}>{activeSpec?.agent ?? activeStep.agent} · message to you</div>
                  <div style={{
                    fontSize: 14, color: "var(--text-strong)",
                    lineHeight: 1.55, whiteSpace: "pre-wrap",
                  }}>{activeStep.aiSay}</div>
                </div>
              </div>
            </div>
          )}

          {/* Bespoke view if we have one. */}
          <div data-testid="step-pane" style={{flex: 1, overflowY: "auto"}}>
            {(() => {
              const V = VIEW_BY_KIND[activeSpec?.view];
              if (!V) return null;
              return <V step={activeStep} task={task} onAdvance={() => {
                const primary = activeSpec?.operations?.[0];
                if (primary) advance(activeSpec.key, primary.key);
              }}/>;
            })()}
          </div>

          {/* Operations footer — always-visible source of truth from the spec. */}
          <div style={{
            padding: "14px 24px",
            borderTop: "1px solid var(--border)",
            background: "var(--surface)",
            display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
          }}>
            <div className="section-label" style={{marginRight: 8}}>Actions</div>
            {activeSpec?.operations?.map((op) => (
              <button
                key={op.key}
                data-testid={`op-${op.key}`}
                className={`btn ${op.tone === "primary" ? "btn--primary" : op.tone === "danger" ? "btn--ghost" : "btn--secondary"}`}
                style={op.tone === "danger" ? {color: "var(--rose)"} : undefined}
                disabled={pending || task.status === "completed"}
                onClick={() => advance(activeSpec.key, op.key)}
              >
                {pending ? <Icon name="refresh" size={12}/> : <Icon name={op.tone === "danger" ? "x" : "check"} size={12}/>}
                {op.label}
              </button>
            ))}
            <div style={{flex: 1}}/>
            {task.status === "completed" && (
              <Chip tone="savanna" dot>Task complete</Chip>
            )}
            {error && (
              <Chip tone="rose">{error.slice(0, 80)}</Chip>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const Kv = ({ l, v, mono }) => (
  <div>
    <div style={{
      fontSize: 9, color: "var(--text-mute)",
      textTransform: "uppercase", letterSpacing: "0.08em",
      fontFamily: "var(--font-mono)", marginBottom: 2,
    }}>{l}</div>
    <div
      className={mono ? "mono tnum" : undefined}
      style={{fontSize: 12, color: "var(--text-strong)", fontWeight: 500, lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}
      title={v}
    >
      {v}
    </div>
  </div>
);
