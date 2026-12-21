"use client";

import { useEffect, useState } from "react";
import type { Trip } from "@/lib/db/schema";
import type { ScenarioFixture } from "@/lib/pipeline/scenarios";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { useLiveTick } from "./live-refresh";
import { apiJson, useDemoConfig } from "./demo-context";
import { orgShort, useAuth } from "./auth-context";
import { awaitingReviewer, workflowLabel } from "@/lib/travel/workflow-display";
import { stepLabel } from "./trip-labels";

export const walkthroughs = [
  { id: "03", title: "Team travel · Cape Town", route: "5 travellers · R 29,860", path: "Manager approval → booking", detail: "The original flow: one manager reviews the team budget.", action: "Start guided demo", testId: "start-guided-demo", icon: "users" },
  { id: "01", title: "Self-service · Durban", route: "1 traveller · R 1,840", path: "Policy check → traveller confirmation", detail: "Within the demo allowance. Review your flights and book without manager approval.", action: "Start self-service demo", testId: "start-self-service-demo", icon: "plane" },
  { id: "02", title: "Policy exception · Lagos", route: "Business class · R 41,240", path: "Department head → finance → booking", detail: "Two separate decisions. Booking waits until both reviewers approve.", action: "Start two-step approval", testId: "start-two-step-demo", icon: "shield" },
];

export const AIHub = ({ onOpenTrip }: { onOpenTrip: (id: string) => void; tasks?: unknown[] }) => {
  const { mode, baseDate } = useDemoConfig();
  const { sessionRequired, user, me } = useAuth();
  /** The server's answer for each scenario (/me): refused starts are shown disabled with the reason. */
  const refusal = (id: string) => { const start = me.scenarios?.find((x) => x.id === id); return start && !start.allowed ? (start.reason || "Not available to you.") : null; };
  const [prompt, setPrompt] = useState("");
  const [scenarios, setScenarios] = useState<ScenarioFixture[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [loading, setLoading] = useState(true);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const guidedScenario = scenarios.find((scenario) => scenario.id === "03");

  const live = useLiveTick();
  useEffect(() => {
    const controller = new AbortController();
    if (live === 0) setLoading(true);
    setError(null);
    Promise.all([
      apiJson<{ scenarios: ScenarioFixture[] }>("/api/scenarios", { signal: controller.signal }),
      apiJson<{ trips: Trip[] }>("/api/trips", { signal: controller.signal }),
    ]).then(([s, t]) => {
      setScenarios(s.scenarios ?? []);
      // Trips seen as a fellow traveller come without createdAt: sort on what is there, newest first.
      const when = (trip: Trip) => String(trip.createdAt ?? trip.updatedAt ?? trip.startDate ?? "");
      setTrips([...(t.trips ?? [])].sort((a, b) => when(b).localeCompare(when(a))));
    }).catch((e) => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reload, live]);

  const startTrip = async (scenario?: ScenarioFixture) => {
    if (planning || (!scenario && !prompt.trim())) return;
    setPlanning(true);
    setError(null);
    try {
      // The example and guided launch use the same fixture, including its quote.
      const selectedScenario = scenario ?? (prompt.trim() === guidedScenario?.seedPrompt ? guidedScenario : undefined);
      const { trip } = await apiJson<{ trip: Trip }>("/api/trips/start", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(selectedScenario ? {
          prompt: selectedScenario.seedPrompt,
          // Demo mode acts as the scenario's demo role; with sign-in the session decides.
          ...(sessionRequired ? {} : { actorId: selectedScenario.seedActorId }),
          pipeline: selectedScenario.pipeline, tripSeed: selectedScenario.seedTrip,
        } : { prompt: prompt.trim() }),
      });
      onOpenTrip(trip.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not prepare your trip. Please try again.");
    } finally { setPlanning(false); }
  };

  const active = trips.filter((t) => t.stage && !["done", "cancelled"].includes(t.stage));
  const recent = trips.filter((t) => t.stage === "done").slice(0, 4);
  const waiting = active.filter(awaitingReviewer).length;

  return (
    <div className="hub-page">
      <header className="workspace-header">
        <span className="section-label">Your travel workspace</span>
        {sessionRequired
          ? <span className="workspace-header-user">Signed in as {user ? `${user.firstName} ${user.lastName}` : "—"}</span>
          : <Chip tone="brand">{mode === "live" ? "Live AI" : "Scripted demo"}</Chip>}
      </header>
      <div className="hub-scroll">
        <div className="hub-content">
          <div className="section-label" style={{marginBottom: 14}}>
            {mode === "demo" && !sessionRequired ? "Demo workspace" : (baseDate ? new Date(`${baseDate}T12:00:00`) : new Date()).toLocaleDateString("en-GB", {weekday: "long", day: "numeric", month: "long"})}{orgShort(me.organization) ? ` · ${orgShort(me.organization)}` : ""}
          </div>
          <h1 className="serif hub-title">Where does work<br/>take you next?</h1>
          <p className="hub-intro">Tell Safiri what you need. Your itinerary, budget and approval request arrive prepared — you make the decisions.</p>

          <form className="trip-composer card card-shadow" onSubmit={(event) => { event.preventDefault(); void startTrip(); }}>
            <label className="sr-only" htmlFor="trip-request">Describe your business trip</label>
            <textarea id="trip-request" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3}
              placeholder="e.g. 5 travellers from Johannesburg to Cape Town next Tuesday, returning Thursday, for a client review."
              disabled={planning} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); void startTrip(); } }}/>
            <div className="composer-footer">
              <span>Origin · destination · dates · travellers</span>
              <button className="btn btn--ghost" type="button" disabled={planning || !guidedScenario} onClick={() => setPrompt(guidedScenario!.seedPrompt)}>Use example</button>
              <button className="btn btn--primary" type="submit" disabled={planning || !prompt.trim()} data-testid="plan-it">
                <Icon name={planning ? "refresh" : "arrow"} size={14}/>{planning ? "Preparing…" : "Plan my trip"}
              </button>
            </div>
          </form>
          {planning && <div role="status" className="hub-progress"><RunDot/> Preparing the brief, travel options and policy review…</div>}
          {error && <div role="alert" className="hub-error" data-testid="plan-error">{error} <button className="btn btn--secondary" onClick={() => setReload((v) => v + 1)}>Reload workspace</button></div>}

          <div className="demo-path" aria-label="How Safiri works">
            {["Describe the trip", "Review & approve", "Confirm bookings", "Reconcile expenses"].map((label, i) =>
              <div key={label}><span className="mono">0{i + 1}</span>{label}{i < 3 && <Icon name="chevron" size={12}/>}</div>)}
          </div>

          {/* D3: in a signed-in workspace the scripted examples are for administrators only, folded away. */}
          {!sessionRequired ? (
            <>
          {mode === "demo" && <section className="demo-rehearsal card" aria-label="Guided demonstration">
            <div className="demo-rehearsal-heading">
              <div><span className="section-label">Three working demos</span><h2>Different trips. Different decisions.</h2></div>
            </div>
            <p>Choose a workflow to try. Each uses fixed responses and creates a new trip.</p>
            <div className="workflow-demo-grid">
              {walkthroughs.map((demo) => {
                const scenario = scenarios.find((item) => item.id === demo.id);
                return <div className="workflow-demo-card" key={demo.id}>
                  <Icon name={demo.icon} size={18} color="var(--brand)"/>
                  <h3>{demo.title}</h3><span className="workflow-demo-route">{demo.route}</span>
                  <strong className="workflow-demo-path">{demo.path}</strong><p>{demo.detail}</p>
                  <button className="btn btn--secondary" disabled={planning || !scenario} onClick={() => void startTrip(scenario)} data-testid={demo.testId}><Icon name="arrow" size={13}/>{demo.action}</button>
                </div>;
              })}
            </div>
            <details><summary>Show the demo steps</summary>
              <ol>
                <li>Review the prepared flights, hotel and budget.</li>
                <li>Follow the highlighted decision: confirm your own trip, approve as manager, or complete both department and finance reviews.</li>
                <li>Download the itinerary, then select <strong>Mark as complete</strong>.</li>
                <li>Select <strong>Reconcile expenses</strong> and review the 13 sample receipts.</li>
                <li>Mark the flagged receipt <strong>Business</strong>, review VAT, and finish reconciliation.</li>
              </ol>
              <p>Start again from any demo button for a fresh trip with the same scenario. {baseDate && `Demo reference date: ${baseDate}.`}</p>
            </details>
          </section>}

          <div className="hub-section-heading"><h2>Explore a ready-made trip</h2><span>Each scenario creates a new, editable trip.</span></div>
          <div className="scenario-grid" data-testid="quick-starts">
            {loading && <div role="status" className="hub-progress"><RunDot/> Loading scenarios…</div>}
            {scenarios.map((s) => { const refused = refusal(s.id); return <button key={s.id} className={`scenario-card${refused ? " is-refused" : ""}`} disabled={planning || Boolean(refused)} onClick={() => void startTrip(s)} data-testid={`scenario-${s.id}`} aria-describedby={refused ? `scenario-${s.id}-refused` : undefined}>
              <div className="scenario-top"><Icon name={s.icon} size={18}/><span>{s.pipeline === "expense" ? "Finance" : "Travel"}</span>{refused ? <Icon name="lock" size={13}/> : <Icon name="arrow" size={14}/>}</div>
              <strong>{s.title}</strong><p>{s.subtitle}</p>
              {refused && <small className="scenario-refused" id={`scenario-${s.id}-refused`}>Not available to you: {refused}</small>}
            </button>; })}
          </div>

            </>
          ) : user?.role === "admin" ? (
            <details className="hub-examples" data-testid="hub-examples">
              <summary>Examples <span>Scripted trips for trying Safiri out. They create real records in this workspace.</span></summary>
          {mode === "demo" && <section className="demo-rehearsal card" aria-label="Guided demonstration">
            <div className="demo-rehearsal-heading">
              <div><span className="section-label">Three working demos</span><h2>Different trips. Different decisions.</h2></div>
            </div>
            <p>Choose a workflow to try. Each uses fixed responses and creates a new trip.</p>
            <div className="workflow-demo-grid">
              {walkthroughs.map((demo) => {
                const scenario = scenarios.find((item) => item.id === demo.id);
                return <div className="workflow-demo-card" key={demo.id}>
                  <Icon name={demo.icon} size={18} color="var(--brand)"/>
                  <h3>{demo.title}</h3><span className="workflow-demo-route">{demo.route}</span>
                  <strong className="workflow-demo-path">{demo.path}</strong><p>{demo.detail}</p>
                  <button className="btn btn--secondary" disabled={planning || !scenario} onClick={() => void startTrip(scenario)} data-testid={demo.testId}><Icon name="arrow" size={13}/>{demo.action}</button>
                </div>;
              })}
            </div>
            <details><summary>Show the demo steps</summary>
              <ol>
                <li>Review the prepared flights, hotel and budget.</li>
                <li>Follow the highlighted decision: confirm your own trip, approve as manager, or complete both department and finance reviews.</li>
                <li>Download the itinerary, then select <strong>Mark as complete</strong>.</li>
                <li>Select <strong>Reconcile expenses</strong> and review the 13 sample receipts.</li>
                <li>Mark the flagged receipt <strong>Business</strong>, review VAT, and finish reconciliation.</li>
              </ol>
              <p>Start again from any demo button for a fresh trip with the same scenario. {baseDate && `Demo reference date: ${baseDate}.`}</p>
            </details>
          </section>}

          <div className="hub-section-heading"><h2>Explore a ready-made trip</h2><span>Each scenario creates a new, editable trip.</span></div>
          <div className="scenario-grid" data-testid="quick-starts">
            {loading && <div role="status" className="hub-progress"><RunDot/> Loading scenarios…</div>}
            {scenarios.map((s) => { const refused = refusal(s.id); return <button key={s.id} className={`scenario-card${refused ? " is-refused" : ""}`} disabled={planning || Boolean(refused)} onClick={() => void startTrip(s)} data-testid={`scenario-${s.id}`} aria-describedby={refused ? `scenario-${s.id}-refused` : undefined}>
              <div className="scenario-top"><Icon name={s.icon} size={18}/><span>{s.pipeline === "expense" ? "Finance" : "Travel"}</span>{refused ? <Icon name="lock" size={13}/> : <Icon name="arrow" size={14}/>}</div>
              <strong>{s.title}</strong><p>{s.subtitle}</p>
              {refused && <small className="scenario-refused" id={`scenario-${s.id}-refused`}>Not available to you: {refused}</small>}
            </button>; })}
          </div>

            </details>
          ) : null}

          <div className="hub-section-heading"><h2>Your workspace</h2><span>{active.length} active · {waiting} awaiting approval</span></div>
          <div className="card trip-list" data-testid="active-tasks">
            {!loading && active.length === 0 && <div className="hub-empty" data-testid="empty-state"><Icon name="plane" size={22}/><p>No trips are in progress; describe one above or start a ready-made scenario.</p><button type="button" className="btn btn--secondary" onClick={() => { const box = document.getElementById("trip-request"); box?.scrollIntoView({ block: "center" }); box?.focus(); }}>Describe a trip</button></div>}
            {active.slice(0, 6).map((trip) => <TripRow key={trip.id} trip={trip} onOpenTrip={onOpenTrip}/>)}
            {active.length > 6 && <a className="hub-all-trips" href="#trips">View all {active.length} active trips →</a>}
          </div>
          {recent.length > 0 && <><div className="hub-section-heading"><h2>Recently completed</h2><a href="#trips">All trips →</a></div><div className="card trip-list">{recent.map((trip) => <TripRow key={trip.id} trip={trip} onOpenTrip={onOpenTrip}/>)}</div></>}
        </div>
      </div>
    </div>
  );
};

function TripRow({ trip, onOpenTrip }: {trip: Trip; onOpenTrip: (id: string) => void}) {
  return <button className="hub-trip-row" onClick={() => onOpenTrip(trip.id)}>
    <Icon name={trip.pipeline === "expense" ? "receipt" : "plane"} size={16}/>
    <span className="hub-trip-name"><strong>{trip.origin ? `${trip.origin} → ` : ""}{trip.destination || "Trip brief"}</strong><small>{trip.id} · {workflowLabel(trip)}</small></span>
    <Chip tone={trip.stage === "done" ? "savanna" : awaitingReviewer(trip) ? "amber" : "brand"}>{stepLabel(trip)}</Chip>
    <span className="mono hub-trip-total"><Rand amount={trip.totalZar}/></span><Icon name="chevron" size={14}/>
  </button>;
}
