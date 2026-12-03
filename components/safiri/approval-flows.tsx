"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Chip, Icon } from "./atoms";
import { APPROVAL_FLOWS, type FlowNode } from "./flow-definitions";
import styles from "./approval-flows.module.css";

const STORAGE_KEY = "safiri.approval-flow-drafts.v1";
const SLA_OPTIONS = ["1h", "2h", "4h", "8h"];
type Simulation = { path: string[]; index: number; rejectedBy?: string };
type Drafts = Record<string, string>;

export function ApprovalFlowsView() {
  const [flowId, setFlowId] = useState("exceptions");
  const [selectedId, setSelectedId] = useState("head");
  const [exampleId, setExampleId] = useState("lagos");
  const [simulation, setSimulation] = useState<Simulation | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [savedDrafts, setSavedDrafts] = useState<Drafts>({});
  const [notice, setNotice] = useState("");
  const inspectorRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const diagramRef = useRef<HTMLDivElement>(null);
  const markerId = useId().replace(/:/g, "");
  const flow = APPROVAL_FLOWS.find(item => item.id === flowId)!;
  const selected = flow.nodes.find(node => node.id === selectedId)!;
  const example = flow.examples.find(item => item.id === exampleId)!;
  const currentId = simulation?.path[simulation.index];
  const current = flow.nodes.find(node => node.id === currentId);
  const terminal = !!simulation && simulation.index === simulation.path.length - 1;
  const changed = JSON.stringify(drafts) !== JSON.stringify(savedDrafts);
  const slaFor = (node: FlowNode) => drafts[`${flowId}/${node.id}`] ?? node.sla;

  useEffect(() => {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
      const valid: Drafts = {};
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        for (const definition of APPROVAL_FLOWS) {
          for (const node of definition.nodes.filter(item => item.sla)) {
            const key = `${definition.id}/${node.id}`;
            const value = (raw as Record<string, unknown>)[key];
            if (typeof value === "string" && SLA_OPTIONS.includes(value)) valid[key] = value;
          }
        }
      }
      setDrafts(valid);
      setSavedDrafts(valid);
    } catch {
      setNotice("Saved draft unavailable. Using the default flow settings.");
    }
  }, []);

  function showFlowStart() {
    workspaceRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    canvasRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    diagramRef.current?.scrollTo({ left: 0, behavior: "smooth" });
  }

  function chooseFlow(id: string) {
    const next = APPROVAL_FLOWS.find(item => item.id === id)!;
    setFlowId(id);
    setSelectedId(id === "exceptions" ? "head" : "manager");
    setExampleId(next.examples[0].id);
    setSimulation(null);
    setNotice("");
    showFlowStart();
  }

  function selectNode(id: string) {
    setSelectedId(id);
    if (window.matchMedia("(max-width: 1000px)").matches) {
      inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function startSimulation() {
    setSimulation({ path: [...example.path], index: 0 });
    setSelectedId(example.path[0]);
    setNotice("");
    showFlowStart();
  }

  function advance(expectedId: string, decline = false) {
    setSimulation(previous => {
      if (!previous || previous.path[previous.index] !== expectedId || previous.index === previous.path.length - 1) return previous;
      return decline
        ? { path: [...previous.path.slice(0, previous.index + 1), "decline"], index: previous.index + 1, rejectedBy: expectedId }
        : { ...previous, index: previous.index + 1 };
    });
    if (simulation && currentId === expectedId) {
      setSelectedId(decline ? "decline" : simulation.path[simulation.index + 1]);
    }
  }

  function saveDraft() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
      setSavedDrafts({ ...drafts });
      setNotice("Demo draft saved in this browser.");
    } catch {
      setNotice("Draft could not be saved. Browser storage is unavailable.");
    }
  }

  function nodeState(id: string) {
    if (!simulation) return "";
    if (simulation.rejectedBy === id || (id === "decline" && currentId === id)) return "declined";
    if (id === currentId) return terminal ? "complete" : "active";
    if (simulation.path.slice(0, simulation.index).includes(id)) return "complete";
    return "waiting";
  }

  const actionLabel = current?.reviewer ? `Approve as ${current.reviewer === "CFO" ? "CFO" : current.reviewer.toLowerCase()}`
    : currentId === "submit" ? "Submit request"
    : currentId === "check" ? "Run policy check"
    : currentId === "route" ? "Evaluate amount"
    : "Simulate booking";
  const simulationMessage = currentId === "decline" ? "Request declined. No booking or payment was created."
    : terminal ? "Simulation complete. The example booking is confirmed."
    : currentId === "cfo" ? "Department head approved. Booking remains on hold until the CFO signs off."
    : current?.reviewer ? `Waiting for ${current.reviewer.toLowerCase()}. Response target: ${slaFor(current)}.`
    : currentId === "book" && flowId === "exceptions" ? "Both approvals are recorded. The booking can now proceed."
    : currentId === "check" ? "The fixed policy result is ready to evaluate."
    : currentId === "route" ? "Choose the branch for this example’s total cost."
    : "The example request is ready to enter the approval flow.";

  return (
    <section className={styles.root} aria-label="Approval flow configuration">
      <header className={styles.header}>
        <span className="section-label">Configure</span>
        <strong>Approval Flows</strong>
        <div className={styles.headerActions}>
          <button className="btn btn--secondary" onClick={saveDraft}>Save demo draft</button>
          <button className="btn btn--primary" onClick={startSimulation}><Icon name="play" size={12}/>{simulation ? "Restart simulation" : "Simulate"}</button>
        </div>
      </header>
      <div className={styles.workspace} ref={workspaceRef}>
        <nav className={styles.catalog} aria-label="Approval flows">
          <div className="section-label">Flows <span className={styles.count}>2 interactive</span></div>
          <div className={styles.flowList}>
            {APPROVAL_FLOWS.map(item => (
              <button key={item.id} className={`${styles.flowItem} ${flowId === item.id ? styles.flowSelected : ""}`} onClick={() => chooseFlow(item.id)} aria-pressed={flowId === item.id} data-testid={`flow-${item.id}`}>
                <span className={styles.flowName}><Icon name="workflow" size={14}/><span>{item.name}</span>{item.id === "exceptions" && <span className={styles.newBadge}>New</span>}</span>
                <span className={styles.flowScope}>{item.scope}</span>
              </button>
            ))}
            <ReferenceFlow name="Domestic trips" scope="Tier 1–3"/>
            <ReferenceFlow name="International" scope="All travellers"/>
            <ReferenceFlow name="Executive (T4+)" scope="Tier 4–5"/>
            <ReferenceFlow name="Academic conf." scope="Faculty"/>
          </div>
          <p className={styles.catalogNote}>Select a flow, inspect its nodes, then rehearse an approval.</p>
        </nav>

        <div className={styles.canvasArea} ref={canvasRef}>
          <div className={styles.heading}>
            <div><div className={styles.eyebrow}>Workflow / {flowId === "exceptions" ? "02" : "01"}</div><h1 className="serif">{flow.title}</h1></div>
            <Chip tone="brand">{changed ? "Unsaved draft" : "Demo draft"}</Chip>
          </div>
          <p className={styles.description}>{flow.description}</p>
          <div className={styles.exampleBar}>
            <label htmlFor="flow-example">Example request</label>
            <select id="flow-example" className="input" value={exampleId} onChange={event => { setExampleId(event.target.value); setSimulation(null); setNotice(""); }}>
              {flow.examples.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <span>{example.summary}</span>
          </div>
          {simulation && current && <div className={`${styles.simulator} ${currentId === "decline" ? styles.simulatorDeclined : ""}`} aria-label="Flow simulation">
            <div className={styles.simulationHeading}><span className="section-label">Local simulation</span><Chip tone={currentId === "decline" ? "rose" : terminal ? "savanna" : "brand"}>{terminal ? currentId === "decline" ? "Declined" : "Complete" : `Step ${simulation.index + 1} / ${simulation.path.length}`}</Chip></div>
            <div role="status" aria-live="polite"><strong>{current.label}</strong><p>{simulationMessage}</p></div>
            <div className={styles.simulationActions}>
              {!terminal && <button key={currentId} className="btn btn--primary" data-testid="flow-next" onClick={event => { if (event.detail < 2) advance(current.id); }}>{actionLabel}<Icon name="arrow" size={12}/></button>}
              {!terminal && current.reviewer && <button className="btn btn--danger-ghost" onClick={event => { if (event.detail < 2) advance(current.id, true); }}>Decline request</button>}
              <button className="btn btn--ghost" onClick={() => { setSimulation(null); setSelectedId(flowId === "exceptions" ? "head" : "manager"); showFlowStart(); }}><Icon name="refresh" size={12}/>Reset</button>
            </div>
          </div>}
          <div className={styles.legend}><span><i className={styles.selectedDot}/>Selected node</span><span><i className={styles.activeDot}/>Current step</span><span><i className={styles.completeDot}/>Completed</span>{simulation && <span><i className={styles.waitingDot}/>Not reached</span>}</div>
          <div className={styles.diagramViewport} ref={diagramRef} tabIndex={0} role="region" aria-label={`${flow.name} workflow diagram; scroll horizontally to explore`}>
            <div className={styles.diagram}>
              <svg className={styles.connectors} width="760" height="660" viewBox="0 0 760 660" aria-hidden="true">
                <defs><marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs>
                {flow.edges.map(edge => {
                  const fromIndex = simulation?.path.indexOf(edge.from) ?? -1;
                  const traversed = !!simulation && fromIndex >= 0 && fromIndex < simulation.index && simulation.path[fromIndex + 1] === edge.to;
                  const color = traversed ? edge.to === "decline" ? "var(--rose)" : "var(--savanna)" : "var(--border-strong)";
                  return <g key={`${edge.from}-${edge.to}`}><path d={edge.d} fill="none" stroke={color} strokeWidth={traversed ? 2.5 : 1.5} markerEnd={`url(#${markerId})`}/>{edge.label && <text x={edge.x} y={edge.y} textAnchor="middle" dominantBaseline="middle" className={styles.edgeLabel}>{edge.label}</text>}</g>;
                })}
                {flowId === "group" && simulation?.rejectedBy && (() => {
                  const source = flow.nodes.find(node => node.id === simulation.rejectedBy)!;
                  return <path d={`M${source.x >= 500 ? source.x : source.x + 220} ${source.y + 34}H510V90H640V112`} fill="none" stroke="var(--rose)" strokeWidth="2.5" markerEnd={`url(#${markerId})`}/>;
                })()}
              </svg>
              {flow.nodes.map(node => {
                const state = nodeState(node.id);
                const selectedNode = selectedId === node.id;
                return <button key={node.id} className={`${styles.node} ${node.tone ? styles[node.tone] : ""} ${selectedNode ? styles.nodeSelected : ""} ${state === "active" ? styles.nodeActive : ""} ${state === "declined" ? styles.nodeDeclined : ""} ${state === "waiting" ? styles.nodeWaiting : ""}`} style={{ left: node.x, top: node.y }} onClick={() => selectNode(node.id)} aria-pressed={selectedNode} aria-label={`${node.label}${state ? ` · ${state === "waiting" ? "not reached" : state}` : ""}`} data-testid={`node-${node.id}`}>
                  <Icon name={node.icon} size={17}/>
                  <span className={styles.nodeText}><strong>{node.label}</strong><small>{node.reviewer ? `${node.sub} · SLA ${slaFor(node)}` : node.sub}</small></span>
                  {state === "complete" && <span className={styles.completedMark} title="Completed"><Icon name="check" size={14}/></span>}
                  {state === "active" && <span className={styles.currentMark} title="Current simulation step"/>}
                  {state === "declined" && <Icon name="x" size={14} color="var(--rose)"/>}
                </button>;
              })}
            </div>
          </div>
          <p className={styles.canvasNote}><Icon name="info" size={13}/>Fixed examples · no model calls · no bookings or messages are sent.</p>
        </div>

        <div className={styles.inspector} ref={inspectorRef} role="region" aria-label="Selected node details">
          <div className="section-label">Selected node</div>
          <div className={styles.inspectorCard}>
            <h2><Icon name={selected.icon} size={17} color="var(--brand)"/>{selected.label}</h2>
            {simulation && <div className={styles.nodeStatus}>Simulation: <strong>{nodeState(selected.id) === "waiting" ? "Not reached" : nodeState(selected.id) === "active" ? "Current step" : nodeState(selected.id) === "declined" ? "Declined" : "Completed"}</strong></div>}
            <dl className={styles.fields}>{selected.details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            {selected.sla && <label className={styles.editableField}>Response target (SLA)<select className="input" value={slaFor(selected)} disabled={!!simulation} onChange={event => { setDrafts(previous => ({ ...previous, [`${flowId}/${selected.id}`]: event.target.value })); setNotice(""); }}>{SLA_OPTIONS.map(value => <option key={value} value={value}>{value} business hours</option>)}</select><small>{simulation ? "Reset the simulation to edit this draft." : "Adjust the target, then save your demo draft."}</small></label>}
          </div>
          {simulation && <div className={styles.trace}>
            <div className="section-label">Simulation trace</div>
            <ol>{simulation.path.slice(0, simulation.index + 1).map((id, index) => <li key={id}><span className={styles.traceNumber}>{String(index + 1).padStart(2, "0")}</span><span>{flow.nodes.find(node => node.id === id)?.label}<small>{id === simulation.rejectedBy || id === "decline" ? "Declined" : index === simulation.index && !terminal ? "Current step" : "Completed"}</small></span></li>)}</ol>
          </div>}
          <div className={styles.explanation}><Icon name="shield" size={16}/><strong>{flowId === "exceptions" ? "Two separate decisions" : "One policy, three routes"}</strong><p>{flowId === "exceptions" ? "A department approval never releases the booking on its own. CFO approval is required before the traveller receives an itinerary." : "Compliant requests take the route for their total amount. Any reviewer can decline and end the request."}</p></div>
          <p className={styles.storageNote}>Draft settings are saved in this browser for this preview. They do not change the trip approval policy.</p>
          <p className={styles.notice} role="status">{notice}</p>
        </div>
      </div>
    </section>
  );
}

function ReferenceFlow({ name, scope }: { name: string; scope: string }) {
  return <div className={`${styles.flowItem} ${styles.referenceFlow}`}><span className={styles.flowName}><Icon name="workflow" size={14}/><span>{name}</span></span><span className={styles.flowScope}>{scope} · reference</span></div>;
}
