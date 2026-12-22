"use client";

/**
 * Live Trip Stage — the canonical agent-pattern layout.
 *
 *   ┌────────────────────────────────────────────────────────┐
 *   │ Top bar                                                │
 *   ├────────────────────────────────────────────────────────┤
 *   │ Live order banner (id, dest, total, status, stage)     │
 *   ├──────────────────────────────────┬─────────────────────┤
 *   │                                  │  AI agent           │
 *   │  HUMAN PAGE (left, primary)      │  (right rail,       │
 *   │  ─ Stage-specific React view     │   collapsible)      │
 *   │  ─ Reads live trip data          │  Chat-style stream  │
 *   │  ─ Always usable without AI      │  of stage outputs   │
 *   │  ─ Operation buttons at bottom   │  Buttons inside     │
 *   │                                  │  bubbles call the   │
 *   │                                  │  same advance()     │
 *   └──────────────────────────────────┴─────────────────────┘
 *
 * Both panes share state via the trip + the same `advance(opKey)` handler.
 * The human pane never waits for AI; the AI never blocks the human.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLiveRefresh } from "./live-refresh";
import { ChangeRequestHistory, ChangeRequestPanel, TravellerReadiness, pendingChange } from "./trip-changes";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { SafiriDSLRenderer } from "./dsl-renderer";
import { STAGE_VIEWS } from "./stage-views";
import { apiJson, friendlyConflict, useDemoConfig, NO_ACCESS_MESSAGE } from "./demo-context";
import { useAuth } from "./auth-context";
import { TripTimeline } from "./trip-timeline";
import type { PolicyEvaluation } from "./policy-display";
import { TravellerTripPage, isTravellerView } from "./traveller-trip";
import { TripItinerary } from "./trip-itinerary";
import { DecisionDone, type DecisionMade } from "./decision-done";
import { ApprovalRoute } from "./approval-route";
import { currentReviewer, workflowLabel } from "@/lib/travel/workflow-display";
import { stepLabel, stepProgress } from "./trip-labels";
import type { StageOutput, Trip } from "@/lib/db/schema";
import type { OperationSpec, StageSpec } from "@/lib/pipeline/stages";
import type { DSLNode } from "@/lib/parser/dsl";
import { fmtDay, fmtZar, saDay } from "./format";

/** Slim stage spec returned by /api/stages. */
type StageInfo = Pick<StageSpec, "key" | "title" | "humanView"> & { operations: Pick<OperationSpec, "key" | "label" | "tone">[] };
type StageMap = Record<string, StageInfo>;
type LiveTrip = Trip & { travellers?: { id: string; firstName: string; lastName: string }[] };
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);


type PriceChange = { legs: Array<{ kind: string; vendor: string; from: number; to: number }>; fromTotal: number; toTotal: number };

/** Legs whose price or offer a re-quote replaced, and the totals before and after. */
function priceChangeOf(before: LiveTrip, after: LiveTrip): PriceChange {
  const legs = (after.bookings ?? []).flatMap((leg, i) => {
    const old = before.bookings?.[i];
    if (!old || (old.amountZar === leg.amountZar && old.offerId === leg.offerId && old.quoteExpiresAt === leg.quoteExpiresAt)) return [];
    return [{ kind: leg.kind, vendor: leg.vendor, from: old.amountZar, to: leg.amountZar }];
  });
  const total = (t: LiveTrip) => (t.bookings ?? []).reduce((sum, leg) => sum + (leg.amountZar ?? 0), 0);
  return { legs, fromTotal: total(before), toTotal: total(after) };
}

function PriceChangeNote({ change, onClose }: { change: PriceChange; onClose: () => void }) {
  const delta = change.toTotal - change.fromTotal;
  return (
    <div className="requote-result" role="status" data-testid="requote-result">
      <Icon name="refresh" size={14}/>
      <div>
        <strong>Prices refreshed.</strong>{" "}
        {delta === 0 ? <>The total is unchanged at <Rand amount={change.toTotal}/>.</> : <>The total went {delta > 0 ? "up" : "down"} by <Rand amount={Math.abs(delta)}/>: <Rand amount={change.fromTotal}/> → <Rand amount={change.toTotal}/>.</>}
        {change.legs.length > 0 && (
          <ul aria-label="Price changes">
            {change.legs.map((leg, i) => (
              <li key={i}>{leg.vendor} ({leg.kind}): <Rand amount={leg.from}/> → <Rand amount={leg.to}/>{leg.to === leg.from ? " · new quote, same price" : ""}</li>
            ))}
          </ul>
        )}
      </div>
      <button type="button" className="btn btn--ghost btn--icon" aria-label="Dismiss price changes" onClick={onClose}><Icon name="x" size={12}/></button>
    </div>
  );
}

/** Plain words for a trip that changed while this page showed an older state. */
const CHANGE_OPS = new Set(["request-change", "request-cancellation"]);
/** The owner's actions at an approval gate: never shown as an approver's decision. */
const OWNER_OPS = new Set([...CHANGE_OPS, "withdraw"]);
const DECISION_OPS = new Set(["approve", "decline", "finance-approve", "finance-decline"]);
/** Plain sentences for the change / cancellation request errors (/advance). */
const CHANGE_ERRORS: Record<string, string> = {
  change_not_allowed: "This trip can't be changed or cancelled at this point.",
  change_pending: "A change or cancellation request is already waiting for a decision on this trip.",
  travellers_unnamed: "Some travellers are still to be named. Choose who they are under Your trip → Change details, then submit.",
  change_unavailable: "The supplier no longer offers this change in the simulated inventory. Nothing was changed.",
  offer_not_issued: "That option was not offered for this trip. Choose one of the listed options.",
  offer_unknown: "That option is no longer known. Load the options again.",
  offer_expired: "That option's price has expired. Load the options again.",
  offer_kind_mismatch: "That option is a different kind (flight or hotel) from the booking you chose to replace.",
  change_invalid: "The change is not complete: give new dates (the return on or after departure) or choose a replacement option.",
  reason_required: "Write a reason of at least 10 characters; your approver sees it.",
};

type StaleBody = {
  error?: string; code?: string;
  current?: { decision?: string; byName?: string };
  /** 409 stale_action: the decision that made this click out of date. */
  decision?: { decision?: string; approverName?: string; decidedAt?: string; note?: string } | null;
};

const decisionWord = (d?: string) => (d === "decline" || d === "finance-decline" ? "declined" : d?.startsWith("approve") || d === "finance-approve" ? "approved" : d ? `decided (${d})` : "decided");

function whatHappened(fresh: LiveTrip, body: StaleBody): string {
  const when = (iso?: string) => (iso ? ` on ${new Date(iso).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" })}` : "");
  // The server says exactly who decided (409 stale_action): use it first.
  if (body.code === "stale_action" && body.decision) {
    const d = body.decision;
    const after = fresh.stage === "cancelled" || fresh.status === "cancelled" ? " The trip is cancelled;" : " The page now shows where the trip is;";
    return `Already ${decisionWord(d.decision)}${d.approverName ? ` by ${d.approverName}` : ""}${when(d.decidedAt)}.${after} nothing was changed by this click.${d.note ? ` Their note: “${d.note}”` : ""}`;
  }
  const nameOf = (id?: string) => fresh.approvalWorkflow?.steps?.find((step) => step.actorId === id)?.actorName;
  const last = [...(fresh.approvals ?? [])].reverse()[0];
  const by = body.current?.byName ?? nameOf(last?.approverId);
  if (fresh.stage === "cancelled" || fresh.status === "cancelled") {
    return last?.decision === "decline" ? `Already declined${by ? ` by ${by}` : ""}. The trip is cancelled; nothing was changed by this click.` : "This trip was cancelled in the meantime; nothing was changed by this click.";
  }
  if (last && (last.decision === "approve" || last.decision === "approve-with-note")) {
    return `Already approved${by ? ` by ${by}` : ""}. The page now shows where the trip is.`;
  }
  return "This trip changed in the meantime (another tab or another person). The page now shows its current state; check it before acting again.";
}

export const LiveTripStage = ({ tripId, onBack, backLabel = "Back", onOpenTrip }: { tripId: string; onBack: () => void; backLabel?: string; onOpenTrip?: (id: string) => void }) => {
  const [trip, setTrip] = useState<LiveTrip | null>(null);
  const sameIds = (a?: string[], b?: string[]) => (a ?? []).join() === (b ?? []).join();
  // Round 12: action responses carry the stored trip only; keep the GET's display extras (names, route preview).
  const setTripKeeping = (next: LiveTrip) => setTrip((cur: any) => {
    const n: any = next;
    if (!cur || cur.id !== n.id) return next;
    return { ...n, travellers: n.travellers ?? (sameIds(n.travellerIds, cur.travellerIds) ? cur.travellers : undefined), ownerName: n.ownerName ?? cur.ownerName, approvalDue: n.approvalDue ?? (n.stage === cur.stage ? cur.approvalDue : undefined), approvalPreview: (n.stage ?? "plan") === "plan" ? (n.approvalPreview ?? cur.approvalPreview) : n.approvalPreview };
  });
  // An action that changed who travels: read the trip again for the new names.
  const travellerKey = trip ? `${trip.id}:${(trip.travellerIds ?? []).join()}` : "";
  const namesMissing = Boolean(trip && (trip.travellerIds?.length ?? 0) > 0 && !trip.travellers);
  useEffect(() => {
    if (!namesMissing || !trip) return;
    let live = true;
    fetch(`/api/trips/${trip.id}`).then((r) => r.ok ? r.json() : null).then((body) => {
      if (live && body?.trip?.travellers) setTrip((cur) => cur && cur.id === body.trip.id ? { ...cur, travellers: body.trip.travellers } : cur);
    }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [travellerKey, namesMissing]);
  // Set right after the signed-in person decides someone else's request (U10).
  const [decided, setDecided] = useState<DecisionMade | null>(null);
  const [stages, setStages] = useState<StageMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  // Action errors render at the top of the stage; bring them into view.
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [error]);
  const [pending, setPending] = useState(false);
  const [pendingOpKey, setPendingOpKey] = useState<string | null>(null);
  const [policyGate, setPolicyGate] = useState<{ message: string; policy?: PolicyEvaluation | null } | null>(null);
  // What a re-quote changed, shown until the next action.
  const [priceChange, setPriceChange] = useState<PriceChange | null>(null);
  const [agentCollapsed, setAgentCollapsed] = useState(false);
  const [userToggledAgent, setUserToggledAgent] = useState(false);
  const { sessionRequired, isCurrentUser, user, me } = useAuth();

  useEffect(() => {
    let dead = false;
    setTrip(null);
    setPolicyGate(null);
    setError(null);
    Promise.all([
      fetch(`/api/trips/${tripId}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) })),
      fetch("/api/stages").then((r) => r.json()).catch(() => ({ stages: null })),
    ])
      .then(([{ status, body: tj }, sj]) => {
        if (dead) return;
        if (status === 403) {
          setError(NO_ACCESS_MESSAGE);
          return;
        }
        if (!tj.trip) {
          setError(sessionRequired ? "This trip doesn't exist, or it isn't shared with you." : "Trip not found.");
          return;
        }
        // W4: the draft's route preview (who would decide) travels with the trip for the review page.
        setTrip(tj.approvalPreview ? { ...tj.trip, approvalPreview: tj.approvalPreview } : tj.trip);
        if (sj?.stages) setStages(sj.stages);
      })
      .catch((e) => { if (!dead) setError(errorText(e)); });
    return () => { dead = true; };
  }, [tripId]);

  // Keep the page current while someone else acts on the trip (an approver,
  // a second tab). Skipped while this page has a request in flight.
  const pendingRef = useRef(false);
  pendingRef.current = pending;
  const tripRef = useRef<LiveTrip | null>(null);
  tripRef.current = trip;
  const reloadTrip = useCallback(async (): Promise<LiveTrip | null> => {
    const r = await fetch(`/api/trips/${tripId}`);
    if (!r.ok) return null;
    const body = await r.json().catch(() => null);
    return body?.trip ? (body.approvalPreview ? { ...body.trip, approvalPreview: body.approvalPreview } : body.trip) : null;
  }, [tripId]);
  useLiveRefresh(() => {
    if (pendingRef.current || !tripRef.current) return;
    reloadTrip().then((fresh) => {
      if (!fresh || pendingRef.current) return;
      const current = tripRef.current;
      if (!current || current.id !== fresh.id || current.updatedAt !== fresh.updatedAt || current.stage !== fresh.stage) setTrip(fresh);
    }).catch(() => {});
  });

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<LiveTrip>).detail;
      if (detail?.id === tripId) setTripKeeping(detail);
    };
    window.addEventListener("safiri:trip-updated", handler);
    return () => window.removeEventListener("safiri:trip-updated", handler);
  }, [tripId]);

  const advance = async (opKey: string, note?: string, extra?: { justification?: string; args?: Record<string, unknown> }): Promise<boolean> => {
    if (pending || !trip) return false;
    // A decline always carries a reason, whichever button sent it (the AI rail has no note field).
    if ((opKey === "decline" || opKey === "finance-decline") && !note?.trim()) {
      setError("To decline, write a reason in the Decision note first. The traveller sees it.");
      document.getElementById("decision-note")?.focus();
      return false;
    }
    const ownerAction = OWNER_OPS.has(opKey);
    let ok = false;
    setPending(true);
    setPendingOpKey(opKey);
    setError(null);
    setPriceChange(null);
    const before = trip;
    try {
      const r = await fetch(`/api/trips/${trip.id}/advance`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          opKey, note,
          ...(extra?.justification ? { justification: extra.justification } : {}),
          ...(extra?.args ? { args: extra.args } : {}),
          // Demo mode acts as the step's demo role (the owner for a change request); with sign-in the server uses the session.
          ...(sessionRequired ? {} : { actorId: ownerAction ? trip.ownerId : currentReviewer(trip)?.actorId }),
          expectedStage: trip.stage, expectedApprovalRound: trip.approvalWorkflow?.round,
        }),
      });
      const j = await r.json().catch(() => ({}));
      // A refusal may mean the trip moved on elsewhere (another tab, another
      // person): reload it and say what happened before blaming access.
      const moved = (r.status === 403 || (r.status === 409 && !["destination_blocked", "no_expired_quotes", "requote_unavailable", "approval_routing_unresolved", "last_admin", ...Object.keys(CHANGE_ERRORS)].includes(j.code)))
        ? await reloadTrip().catch(() => null) : null;
      if (moved && (moved.stage !== trip.stage || (moved.approvalWorkflow?.round ?? 1) !== (trip.approvalWorkflow?.round ?? 1) || moved.status !== trip.status)) {
        setTripKeeping(moved);
        setPolicyGate(null);
        setError(whatHappened(moved, j));
      } else if (r.status === 403) {
        const reviewer = currentReviewer(trip);
        setError(/actor not allowed/i.test(j.error ?? "") && reviewer ? `Only ${reviewer.actorName} (${reviewer.roleLabel}) can make this decision.` : NO_ACCESS_MESSAGE);
      } else if (r.status === 409 && (j.code === "no_expired_quotes" || j.code === "requote_unavailable")) {
        if (moved) setTripKeeping(moved);
        setError(j.code === "no_expired_quotes"
          ? "No price on this trip has expired, so there is nothing to refresh."
          : `${j.error ?? "A supplier no longer offers this option."} Prices were not changed.`);
      } else if (r.status === 409 && j.code === "destination_blocked") {
        if (moved) setTripKeeping(moved);
        setError(j.destination?.note ? `This destination is blocked by your organisation: ${j.destination.note}` : (j.error || "This destination is blocked by your organisation."));
      } else if (r.status === 422 && j.code === "policy_justification_required") {
        // The plan view asks for the reason next to the policy results.
        setPolicyGate({ message: j.error, policy: j.policy ?? null });
      } else if (!r.ok && CHANGE_ERRORS[j.code]) {
        if (moved) setTripKeeping(moved);
        setError(CHANGE_ERRORS[j.code]);
      } else if (!r.ok) setError((r.status === 409 && (typeof j.userMessage === "string" ? j.userMessage : friendlyConflict(j.code))) || j.error || `HTTP ${r.status}`);
      else if (j.trip) {
        ok = true;
        setPolicyGate(null);
        const fresh = await apiJson(`/api/trips/${trip.id}`);
        setTripKeeping(fresh.trip);
        if (sessionRequired && DECISION_OPS.has(opKey) && !isCurrentUser(trip.ownerId)) {
          const owner = (trip as unknown as { travellers?: Array<{ id: string; firstName: string; lastName: string }> }).travellers?.find((u) => u.id === trip.ownerId);
          setDecided({
            tripId: trip.id, opKey, ownerName: owner ? `${owner.firstName} ${owner.lastName}` : "The traveller",
            route: `${trip.origin ? `${trip.origin} → ` : "to "}${trip.destination ?? ""}`.trim(),
            startDate: trip.startDate, endDate: trip.endDate, nextStage: fresh.trip?.stage ?? null,
          });
        }
        if (opKey === "requote") setPriceChange(priceChangeOf(before, fresh.trip));
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
      setPendingOpKey(null);
    }
    return ok;
  };

  // Retry the AI for the current stage (e.g. after a GLM hiccup left an
  // empty bubble or a contract-violating one). Doesn't change the stage.
  const retryStage = async () => {
    if (pending || !trip) return;
    setPending(true);
    setPendingOpKey("__retry__");
    setError(null);
    try {
      const r = await fetch(`/api/trips/${trip.id}/retry-stage`, { method: "POST" });
      const j = await r.json();
      if (!r.ok) setError(j.error || `HTTP ${r.status}`);
      else if (j.trip) setTripKeeping(j.trip);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
      setPendingOpKey(null);
    }
  };

  // Banner copy for the cascade — different ops trigger different chain depths.
  // After Approve, the AI runs SEARCH → BOOK → PAY → DISTRIBUTE in one shot, so
  // we tell the user that's happening (otherwise the request looks frozen for
  // ~4-8 seconds).
  const cascadeCopy = (opKey: string) => {
    switch (opKey) {
      case "confirm-plan":
        return { title: "Submitting for approval", detail: "Safiri is drafting the routing memo and policy verdict." };
      case "approve":
        return trip?.approvalWorkflow?.kind === "dual"
          ? { title: "Sending to finance", detail: "Department decision recorded. Reservations and payment await the CFO's decision." }
          : { title: "Preparing your booking", detail: "Preparing simulated reservations and payment." };
      case "finance-approve":
      case "confirm-booking":
        return { title: "Preparing your booking", detail: "Decision recorded. Preparing simulated reservations and payment." };
      case "finance-decline":
      case "cancel-booking":
      case "decline":
        return { title: "Declining", detail: "Recording the decision." };
      case "confirm-cart":
        return { title: "Booking your cart", detail: "Reserving each leg and preparing payment." };
      case "advance-to-pay":
        return { title: "Processing payment", detail: "Charging and preparing itineraries." };
      case "advance-to-distribute":
        return { title: "Sending itineraries", detail: "Dispatching to WhatsApp, email, and calendar." };
      case "finish":
        return { title: "Closing trip", detail: "Finalising and archiving." };
      case "__retry__":
        return { title: "Retrying", detail: "Asking Safiri to draft this step again." };
      case "__start-expense__":
        return { title: "Starting reconciliation", detail: "Loading receipts and matching against card transactions." };
      default:
        return { title: "Working", detail: "Safiri is processing your request." };
    }
  };

  // Wide stages (booking-search, distribution hero) auto-collapse the AI rail
  // so the human page has room. Once the user manually toggles, respect it.
  // NOTE: this hook must sit above any early returns to satisfy Rules of Hooks.
  const WIDE_STAGE_VIEWS = new Set(["booking-search", "distribution-card"]);
  const currentSpecForWidth = trip?.stage ? stages?.[trip.stage] : undefined;
  const stageIsWide = currentSpecForWidth && WIDE_STAGE_VIEWS.has(currentSpecForWidth.humanView);
  // U6: the rail also stays closed until it has something to say, and with
  // sign-in (a pilot) it starts closed: the page itself carries every action.
  const railEmpty = (trip?.stageOutputs?.length ?? 0) === 0;
  useEffect(() => {
    if (!userToggledAgent) setAgentCollapsed(Boolean(stageIsWide) || railEmpty || sessionRequired);
  }, [stageIsWide, userToggledAgent, railEmpty, sessionRequired]);

  if (error && !trip) {
    return (
      <div style={{flex: 1, display: "grid", placeItems: "center", padding: 40}}>
        <div style={{textAlign: "center"}}>
          <Icon name="alert" size={32} color="var(--rose)" style={{marginBottom: 12}}/>
          <div style={{fontSize: 14, color: "var(--text-strong)", marginBottom: 6}}>Trip not available</div>
          <div style={{fontSize: 12, color: "var(--text-3)", maxWidth: 480}}>{error}</div>
          <button onClick={onBack} className="btn btn--secondary" style={{marginTop: 16}}>Back</button>
        </div>
      </div>
    );
  }
  if (!trip) {
    return (
      <div style={{flex: 1, display: "grid", placeItems: "center", color: "var(--text-3)", fontSize: 13}}>
        <div style={{display: "flex", alignItems: "center", gap: 8}}>
          <RunDot/> Loading trip…
        </div>
      </div>
    );
  }

  // A fellow traveller gets the itinerary only: no amounts, decisions or AI rail.
  if (isTravellerView(trip)) return <TravellerTripPage trip={trip} onBack={onBack}/>;

  const currentStageKey = trip.stage ?? "plan";
  const currentSpec = stages?.[currentStageKey];
  const isTerminal = currentStageKey === "done" || currentStageKey === "cancelled";
  const totalZar = trip.pipeline === "expense" ? trip.totalZar : trip.bookings.reduce((s, b) => s + (b.amountZar ?? 0), 0);
  const financeReader = !sessionRequired || user?.role === "finance" || user?.role === "admin";
  const progress = stepProgress(trip, { finance: financeReader });
  // A claimant's last step ("Submitted to finance") covers finance's own steps.
  const progressStage = !financeReader && trip.pipeline === "expense" && currentStageKey === "post-gl" ? "vat-batch" : currentStageKey;
  const progressIndex = currentStageKey === "done" ? progress.length : progress.findIndex(([key]) => key === progressStage);
  const waitingOn = !isTerminal ? currentReviewer(trip) : undefined;
  // Demo mode: the presenter acts at every step. With sign-in: only the recorded reviewer.
  const canAct = !waitingOn || isCurrentUser(waitingOn.actorId);
  // A blocked destination cannot be submitted: the assistant panel offers no submit either.
  const tripAny = trip as unknown as { submissionHold?: { code?: string } | null; policy?: { destination?: { level?: string } | null } | null };
  const destinationBlocked = currentStageKey === "plan" && (tripAny.submissionHold?.code === "destination_blocked" || tripAny.policy?.destination?.level === "blocked");
  const myDecision = sessionRequired && Boolean(waitingOn) && canAct;
  // GET /api/profile/readiness answers the owner (or a delegate), the trip's approvers and administrators.
  const mayReadReadiness = !sessionRequired || isCurrentUser(trip.ownerId) || user?.role === "admin"
    || me.actsFor.some((grant) => grant.userId === trip.ownerId)
    || (trip.approvalWorkflow?.steps ?? []).some((step) => isCurrentUser(step.actorId));
  const decisionPage = !isTerminal && currentSpec?.humanView === "approval-card";
  const showReadiness = mayReadReadiness && trip.pipeline !== "expense" && !["done", "cancelled", "distribute"].includes(currentStageKey) && trip.status !== "cancelled";

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "clip", minHeight: 0}}>
      {/* Top bar */}
      <header className="trip-header">
        <button type="button" className="btn btn--ghost btn--icon" onClick={onBack} aria-label="Back" title={backLabel}>
          <Icon name="arrowL" size={14}/>
        </button>
        <span className="section-label trip-header-id">{trip.pipeline === "expense" && !financeReader ? `Expense claim · ${trip.id}` : trip.id}</span>
        <Chip tone={isTerminal ? (trip.status === "cancelled" ? "rose" : "savanna") : waitingOn ? "amber" : "brand"} dot={!isTerminal}>
          <span title={`${currentStageKey} · ${trip.status}`}>{isTerminal ? (trip.status === "cancelled" ? "Cancelled" : "Completed") : stepLabel(trip, { finance: financeReader })}</span>
        </Chip>
        <div style={{flex: 1}}/>
        {agentCollapsed && (
          <button
            type="button"
            className="btn btn--secondary show-safiri"
            style={{fontSize: 12}}
            onClick={() => { setAgentCollapsed(false); setUserToggledAgent(true); }}
          >
            <Icon name="sparkle" size={12}/> Show Safiri{(trip.stageOutputs?.length ?? 0) > 0 ? ` · ${trip.stageOutputs!.length} note${trip.stageOutputs!.length === 1 ? "" : "s"}` : ""}
          </button>
        )}
      </header>

      {/* Trip summary: what, who decides next, how much */}
      <div className="trip-summary">
        <Kv l={trip.pipeline === "expense" ? "Expense claim" : "Trip"} v={`${trip.origin && trip.pipeline !== "expense" ? `${trip.origin} → ` : ""}${trip.destination || "—"}`}/>
        <Kv l="Workflow" v={workflowLabel(trip)}/>
        <Kv l="Travellers" v={(() => { const named = trip.travellerIds?.length ?? 0; const unnamed = (trip as { unnamedTravellers?: number }).unnamedTravellers ?? 0; return unnamed > 0 ? `${named + unnamed} · ${unnamed} to be named` : String(named); })()}/>
        <Kv l={isTerminal ? "Status" : myDecision ? "Your decision" : waitingOn ? "Waiting on" : "Next step"} v={isTerminal ? (trip.status === "cancelled" ? "Cancelled" : trip.pipeline === "expense" ? "Reconciled" : "Completed") : waitingOn ? `${waitingOn.actorName} · ${waitingOn.roleLabel}` : stepLabel(trip, { finance: financeReader })} strong={Boolean(waitingOn)}/>
        <Kv l={trip.pipeline === "expense" ? "Claim total" : "Trip total"} v={<Rand amount={totalZar}/>} mono total/>
      </div>

      <nav className="trip-progress" aria-label="Trip progress">
        {progress.map(([key, label], index) => <span key={key} className={index === progressIndex ? "current" : index < progressIndex ? "complete" : ""} aria-current={key === progressStage ? "step" : undefined}>{index < progressIndex ? "✓" : `${index + 1}.`} {label}</span>)}
      </nav>

      {/* Cascade in-flight banner */}
      {pending && pendingOpKey && (() => {
        const c = cascadeCopy(pendingOpKey);
        return (
          <div style={{
            padding: "10px 28px",
            background: "linear-gradient(90deg, var(--brand-tint, #eef2ff) 0%, var(--surface-2) 100%)",
            borderBottom: "1px solid var(--border)",
            display: "flex", alignItems: "center", gap: 12,
            position: "relative", overflow: "hidden",
          }}>
            <RunDot/>
            <div style={{flex: 1, fontSize: 12, color: "var(--text-strong)"}}>
              <strong>{c.title}</strong>
              <span style={{marginLeft: 8, color: "var(--text-3)"}}>{c.detail}</span>
            </div>
            <div style={{
              position: "absolute", left: 0, right: 0, bottom: 0,
              height: 2, background: "var(--border)", overflow: "hidden",
            }}>
              <div style={{
                height: "100%", width: "40%",
                background: "var(--brand)",
                animation: "safiri-cascade-bar 1.4s linear infinite",
              }}/>
            </div>
            <style>{`
              @keyframes safiri-cascade-bar {
                0%   { transform: translateX(-100%); }
                100% { transform: translateX(350%); }
              }
            `}</style>
          </div>
        );
      })()}

      {/* U10: the confirmation comes first; the trip stays below it. */}
      {decided?.tripId === trip.id && (
        <div className="decision-done-wrap">
          <DecisionDone decision={decided} onOpenTrip={(id) => { setDecided(null); onOpenTrip?.(id); }} onQueue={() => { setDecided(null); window.location.hash = "approvals"; }} onShowTrip={() => setDecided(null)}/>
        </div>
      )}

      {/* Two-column body */}
      <div className="trip-workspace" style={{
        flex: 1,
        display: "grid",
        gridTemplateColumns: agentCollapsed ? "1fr" : "minmax(0, 1fr) 380px",
        overflow: "clip",
      }}>
        {/* LEFT — human page */}
        {(() => {
          const wideStages = new Set(["booking-search", "distribution-card"]);
          const wide = currentSpec && wideStages.has(currentSpec.humanView);
          return (
        <div className={"trip-human-pane" + (wide ? " is-wide" : "")}>
          <div style={{maxWidth: wide ? "none" : 900, margin: "0 auto"}}>
            {/* The decision page; the timeline below is a separate read-only view. */}
            <div data-testid="human-pane">
            {priceChange && <PriceChangeNote change={priceChange} onClose={() => setPriceChange(null)}/>}
            {error && (
              <div role="alert" ref={errorRef} style={{
                padding: 12, marginBottom: 16,
                background: "var(--rose-tint)",
                border: "1px solid var(--rose)", borderRadius: 8,
                fontSize: 12, color: "var(--rose)",
              }}>{error}</div>
            )}

            {trip.pipeline === "expense" && (trip as unknown as { sourceBookingCancelled?: { at: string; refundedZar: number } }).sourceBookingCancelled && (() => {
              const c = (trip as unknown as { sourceBookingCancelled: { at: string; refundedZar: number } }).sourceBookingCancelled;
              return (
                <div className="approval-alert source-cancelled" role="note" data-testid="source-booking-cancelled">
                  <Icon name="alert" size={14} color="var(--rose)"/>
                  <span><strong>The trip this claim belongs to was cancelled</strong> on {fmtDay(saDay(Date.parse(c.at)))}; {fmtZar(c.refundedZar)} was refunded to the card (simulated). The claim stays open for costs already incurred, such as taxis or meals; the refund is not an expense line.</span>
                </div>
              );
            })()}

            {trip.pipeline !== "expense" && (trip.changeRequests?.length ?? 0) > 0 && (pendingChange(trip) || isTerminal || currentStageKey === "distribute") && (
              <ChangeRequestHistory trip={trip} audience={isCurrentUser(trip.ownerId) && sessionRequired ? "owner" : canAct && pendingChange(trip) ? "approver" : sessionRequired ? "other" : "approver"}/>
            )}


            {/* On a decision page the decision comes first; the route follows it. */}
            {!decisionPage && <ApprovalRoute trip={trip}/>}

            {isTerminal && (
              <div style={{
                marginBottom: 24, padding: 18,
                background: trip.status === "cancelled" ? "var(--rose-tint)" : "var(--savanna-tint)",
                border: `1px solid ${trip.status === "cancelled" ? "var(--rose)" : "var(--savanna)"}`,
                borderRadius: 12,
                display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
              }}>
                <Icon name={trip.status === "cancelled" ? "x" : "check"} size={18} color={trip.status === "cancelled" ? "var(--rose)" : "var(--savanna)"}/>
                <div style={{flex: "1 1 200px", fontSize: 13, color: "var(--text-strong)"}}>
                  {trip.status === "cancelled" ? "Trip cancelled" : trip.pipeline === "expense" ? "Expenses reconciled" : "Booking complete"}
                  <span className="mono" style={{marginLeft: 6, fontSize: 11, color: "var(--text-3)"}}>{trip.id}</span>
                </div>
                {trip.pipeline === "booking" && trip.status === "booked" && (
                  <button
                    className="btn btn--primary"
                    disabled={pending}
                    onClick={async () => {
                      setPending(true);
                      setPendingOpKey("__start-expense__");
                      try {
                        const r = await fetch(`/api/trips/${trip.id}/start-expense`, { method: "POST" });
                        const j = await r.json();
                        if (r.ok && j.trip?.id && onOpenTrip) {
                          onOpenTrip(j.trip.id);
                        } else if (!r.ok) {
                          setError(j.error || `HTTP ${r.status}`);
                        }
                      } catch (e) {
                        setError(e instanceof Error ? e.message : "Could not start reconciliation.");
                      } finally {
                        setPending(false);
                        setPendingOpKey(null);
                      }
                    }}
                  >
                    <Icon name="sparkle" size={12}/> Reconcile expenses
                  </button>
                )}
                <button className="btn btn--secondary" onClick={onBack}>{backLabel}</button>
              </div>
            )}

            {trip.pipeline === "booking" && trip.status === "booked" && ["distribute", "done"].includes(currentStageKey) && !pendingChange(trip) && (!sessionRequired || isCurrentUser(trip.ownerId)) && (
              <ChangeRequestPanel trip={trip} pending={pending} onRequest={(opKey, args) => advance(opKey, undefined, { args })}/>
            )}

            {isTerminal && trip.status !== "cancelled" && (trip.pipeline === "booking"
              ? <TripItinerary trip={trip} operations={[]} onAdvance={advance}/>
              : (() => { const Summary = STAGE_VIEWS["post-gl-card"]; return <Summary trip={trip} operations={[]} onAdvance={advance}/>; })())}

            {!isTerminal && (() => {
              const View = currentSpec ? STAGE_VIEWS[currentSpec.humanView] : null;
              if (!View) {
                return (
                  <div style={{padding: 18, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, fontSize: 13, color: "var(--text-3)"}}>
                    No human view configured for stage <strong style={{color: "var(--text-strong)"}}>{currentStageKey}</strong>.
                  </div>
                );
              }
              return (
                <View
                  key={`${trip.id}:${currentStageKey}:${trip.approvalWorkflow?.round ?? 1}`}
                  trip={trip}
                  operations={(currentSpec?.operations ?? []).filter((op) => op.key !== "requote" && (op.key === "withdraw" || !OWNER_OPS.has(op.key)))}
                  canRequote={(currentSpec?.operations ?? []).some((op) => op.key === "requote") && (!sessionRequired || isCurrentUser(trip.ownerId))}
                  onAdvance={(opKey: string, note?: string, extra?: { justification?: string }) => { void advance(opKey, note, extra); }}
                  policyGate={currentStageKey === "plan" ? policyGate : null}
                  pending={pending}
                  canAct={canAct}
                />
              );
            })()}
            </div>

            {decisionPage && <div style={{marginTop: 16}}><ApprovalRoute trip={trip}/></div>}
            {/* Before booking: travellers' profile readiness, one line after the trip and its actions (U5). */}
            {showReadiness && currentStageKey !== "plan" && <div style={{marginTop: 12}}><TravellerReadiness tripId={trip.id} tick={trip.updatedAt ? Date.parse(trip.updatedAt) : 0}/></div>}

            {trip.pipeline !== "expense" && trip.status !== "cancelled" && <TripTimeline trip={trip}/>}
          </div>
        </div>
          );
        })()}

        {/* RIGHT — AI agent chat panel */}
        {!agentCollapsed && (
          <AIAgentPanel
            trip={trip}
            stages={stages}
            currentStageKey={currentStageKey}
            pending={pending}
            canAct={canAct && !destinationBlocked}
            onAction={(call) => { void advance(call); }}
            onChoose={(_, value) => { void advance(value); }}
            onCollapse={() => setAgentCollapsed(true)}
            onRetry={retryStage}
          />
        )}
      </div>
    </div>
  );
};

/* ============================================================ */
/* AI Agent Panel (right rail)                                   */
/* ============================================================ */

type AIAgentPanelProps = {
  trip: LiveTrip;
  stages: StageMap | null;
  currentStageKey: string;
  pending: boolean;
  canAct: boolean;
  onAction: (call: string) => void;
  onChoose: (prompt: string, value: string) => void;
  onCollapse: () => void;
  onRetry: () => void;
};

const AIAgentPanel = ({ trip, stages, currentStageKey, pending, canAct, onAction, onChoose, onCollapse, onRetry }: AIAgentPanelProps) => {
  const { mode } = useDemoConfig();
  // Chronologically ordered stage outputs.
  const bubbles = useMemo(() => trip.stageOutputs ?? [], [trip.stageOutputs]);

  const hasCurrentBubble = bubbles.some((b) => b.stage === currentStageKey);
  const aiThinking = pending;

  return (
    <aside style={{
      borderLeft: "1px solid var(--border)",
      background: "var(--surface)",
      display: "flex", flexDirection: "column",
      overflow: "hidden",
    }}>
      {/* Header */}
      <div style={{
        padding: "12px 16px",
        borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "center", gap: 10,
      }}>
        <div style={{
          width: 28, height: 28, borderRadius: 8,
          background: "var(--brand)", color: "var(--bg)",
          display: "grid", placeItems: "center",
        }}>
          <Icon name="sparkle" size={14}/>
        </div>
        <div style={{flex: 1, minWidth: 0}}>
          <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Safiri</div>
          <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>
            {mode === "demo" ? "Demo assistant" : "AI assistant"} · {bubbles.length} update{bubbles.length === 1 ? "" : "s"}
          </div>
        </div>
        <button
          className="btn btn--ghost btn--icon"
          onClick={onCollapse}
          title="Hide Safiri"
          aria-label="Hide Safiri"
        >
          <Icon name="x" size={14}/>
        </button>
      </div>

      {/* Thread */}
      <div style={{flex: 1, overflowY: "auto", padding: "16px 14px"}}>
        {bubbles.length === 0 && !aiThinking && (
          <div style={{textAlign: "center", color: "var(--text-3)", fontSize: 12, padding: 24}}>
            {trip.brief?.status === "needs-clarification" ? "Complete the brief on the left. Safiri will prepare the itinerary when the details are ready." : "No assistant updates yet."}
          </div>
        )}

        {bubbles.map((b, i) => {
          const bubbleStage = stages?.[b.stage];
          const tones = Object.fromEntries(
            (bubbleStage?.operations ?? []).map((op) => [op.key, op.tone]),
          );
          const isCurrent = b.stage === currentStageKey;
          const isLatestForStage = !bubbles.slice(i + 1).some((x) => x.stage === b.stage);
          // Retry is only meaningful on the current stage's latest bubble.
          const retryHandler = isCurrent && isLatestForStage ? onRetry : undefined;
          return <StageBubble key={i} bubble={b} trip={trip} actionTones={tones} onAction={onAction} onChoose={onChoose} onRetry={retryHandler} pending={pending} readOnly={!isCurrent || !isLatestForStage || !canAct}/>;
        })}

        {aiThinking && (
          <div style={{
            padding: "10px 14px",
            margin: "8px 0",
            background: "var(--surface-2)",
            borderRadius: 12,
            display: "flex", alignItems: "center", gap: 8,
            fontSize: 12, color: "var(--text-3)",
          }}>
            <RunDot/> Safiri is thinking about <span className="mono">{currentStageKey}</span>…
          </div>
        )}
      </div>

      {/* Footer (placeholder for future user-driven chat) */}
      <div style={{
        padding: "10px 14px",
        borderTop: "1px solid var(--border)",
        background: "var(--surface-2)",
      }}>
        <div style={{
          display: "flex", alignItems: "center", gap: 8,
          padding: "8px 10px",
          background: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: 20,
          fontSize: 12, color: "var(--text-mute)",
        }}>
          <Icon name="sparkle" size={12} color="var(--text-3)"/>
          <span style={{flex: 1}}>Review the prepared work and confirm on the left.</span>
        </div>
      </div>
    </aside>
  );
};

type StageBubbleProps = {
  bubble: StageOutput;
  trip: LiveTrip;
  actionTones: Record<string, OperationSpec["tone"]>;
  onAction: (call: string) => void;
  onChoose: (prompt: string, value: string) => void;
  onRetry?: () => void;
  pending: boolean;
  /** Past stages and decisions that belong to someone else: text only, no buttons. */
  readOnly: boolean;
};

const StageBubble = ({ bubble, trip, actionTones, onAction, onChoose, onRetry, pending, readOnly }: StageBubbleProps) => {
  const ok = bubble.contractOk;
  const nodes: DSLNode[] = Array.isArray(bubble.nodes) ? bubble.nodes : [];

  // Empty bubble (soft-failed AI with no DSL emitted) — show a quiet notice
  // plus a Retry button if the parent provided one.
  if (nodes.length === 0) {
    return (
      <div style={{
        margin: "8px 0",
        padding: "10px 12px",
        background: "var(--surface-2)",
        border: "1px dashed var(--border-strong)",
        borderRadius: 12,
        fontSize: 11, color: "var(--text-3)",
      }}>
        <div className="mono" style={{fontSize: 10, marginBottom: 4}}>{bubble.stage}</div>
        Safiri couldn&apos;t generate a summary here. Use the page on the left to continue.
        {onRetry && (
          <div style={{marginTop: 8}}>
            <button
              className="btn btn--secondary"
              style={{fontSize: 11, padding: "4px 10px"}}
              onClick={onRetry}
              disabled={pending}
            >
              <Icon name="sparkle" size={11}/> Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div style={{
      margin: "8px 0",
      padding: "10px 14px",
      background: ok ? "var(--brand-tint)" : "var(--rose-tint)",
      border: `1px solid ${ok ? "var(--brand-border)" : "var(--rose)"}`,
      borderLeft: `3px solid ${ok ? "var(--brand)" : "var(--rose)"}`,
      borderRadius: 12,
    }}>
      <div style={{
        display: "flex", alignItems: "center", gap: 6,
        marginBottom: 6,
      }}>
        <span className="mono" style={{
          fontSize: 9, color: ok ? "var(--brand)" : "var(--rose)",
          textTransform: "uppercase", letterSpacing: "0.06em", fontWeight: 600,
        }}>
          {bubble.stage}
        </span>
        {!ok && <Chip tone="rose">contract miss</Chip>}
        <div style={{flex: 1}}/>
        {bubble.durationMs > 0 && (
          <span className="mono" style={{fontSize: 9, color: "var(--text-3)"}}>
            {(bubble.durationMs / 1000).toFixed(1)}s
          </span>
        )}
      </div>
      <div style={{fontSize: 12, color: "var(--text-2)", lineHeight: 1.55}}>
        <SafiriDSLRenderer
          nodes={nodes}
          context={{ trip }}
          actionTones={actionTones}
          disabled={pending}
          readOnly={readOnly}
          onAction={(call) => onAction(call)}
          onChoose={(p, value) => onChoose(p, value)}
          onLink={() => {}}
        />
      </div>
      {!ok && onRetry && (
        <div style={{marginTop: 8, paddingTop: 8, borderTop: "1px dashed var(--rose)"}}>
          <button
            className="btn btn--secondary"
            style={{fontSize: 11, padding: "4px 10px"}}
            onClick={onRetry}
            disabled={pending}
          >
            <Icon name="sparkle" size={11}/> Retry AI
          </button>
          <span style={{marginLeft: 8, fontSize: 10, color: "var(--text-3)"}}>
            Re-runs the AI for this stage; doesn&apos;t change the trip.
          </span>
        </div>
      )}
    </div>
  );
};

const Kv = ({ l, v, mono, strong, total }: { l: string; v: ReactNode; mono?: boolean; strong?: boolean; total?: boolean }) => (
  <div className={"trip-summary-item" + (total ? " is-total" : "") + (strong ? " is-strong" : "")}>
    <div className="trip-summary-label">{l}</div>
    <div className={"trip-summary-value" + (mono ? " mono tnum" : "")} title={typeof v === "string" ? v : undefined}>{v}</div>
  </div>
);
