// @ts-nocheck
"use client";

/**
 * Human-operable stage views.
 *
 * Each view = one stage's primary UI. Reads `trip` + `operations` from props,
 * renders the canonical form/list/decision interface, and emits actions via
 * `onAdvance(opKey, note?)`. The flow is identical whether AI ran the stage
 * first (DSL narrative above) or not — the page itself is the contract.
 *
 * Design principle: AI just automates what a human can do here manually.
 */

import { TravellerReadiness } from "./trip-changes";
import { FactLine } from "./flight-facts";
import { BriefForm } from "./brief-form";
import { useEffect, useRef, useState } from "react";
import { humanDate, plural } from "@/lib/parser/intake";
import { TripItinerary } from "./trip-itinerary";
import { FlightCard } from "./flight-card";
import { Avatar, Chip, Icon, Rand, RunDot, formatZarNumber } from "./atoms";
import { BookingSearchView, ConfirmationHeroView } from "./booking-views";
import { apiJson } from "./demo-context";
import { SimulatedBadge } from "./simulated";
import { currentReviewer } from "@/lib/travel/workflow-display";
import { TIER_CAP_ZAR } from "@/lib/policy/rules";
import { useAuth } from "./auth-context";
import { FlightFacts } from "./flight-facts";
import { fmtDay } from "./format";
import { PlanOffers } from "./plan-offers";
import { CATEGORY_LABELS, ReceiptEntryPanel, ReceiptRowExtras } from "./receipt-entry";
import {
  MIN_REASON_CHARS, PolicyChip, legName, useBusinessCalendar, DestinationNotice, destinationPlace, PolicyResults, QuoteNote, durationText, earliestQuoteExpiry, latestCartPolicy,
  offerPolicies, quoteClock, quoteState, useBusinessNow, type PolicyEvaluation, type PolicyJustification,
} from "./policy-display";

const briefDate = (value?: string) => (value ? humanDate(value) : "—");

/* ============================================================ */
/* Shared types                                                  */
/* ============================================================ */

type Operation = {
  key: string;
  label: string;
  tone: "primary" | "secondary" | "danger";
};

interface ViewProps {
  trip: any;
  operations: Operation[];
  onAdvance: (opKey: string, note?: string, extra?: { justification?: string }) => void;
  pending?: boolean;
  /** Set when the server refused a submission for want of a policy reason. */
  policyGate?: { message: string; policy?: PolicyEvaluation | null } | null;
  /** False when the current decision belongs to another signed-in user. */
  canAct?: boolean;
  /** The owner may refresh lapsed quotes on this stage (opKey "requote"). */
  canRequote?: boolean;
}

const OpButton = ({ op, onAdvance, pending }: { op: Operation; onAdvance: ViewProps["onAdvance"]; pending?: boolean }) => (
  <button
    data-testid={`op-${op.key}`}
    disabled={pending}
    onClick={() => onAdvance(op.key)}
    className={`btn ${op.tone === "primary" ? "btn--primary" : op.tone === "danger" ? "btn--ghost" : "btn--secondary"}`}
    style={op.tone === "danger" ? { color: "var(--rose)" } : undefined}
  >
    {pending ? <Icon name="refresh" size={12}/> : <Icon name={op.tone === "danger" ? "x" : "check"} size={12}/>}
    {op.label}
  </button>
);

const OperationsFooter = ({ operations, onAdvance, pending, hint }: ViewProps & { hint?: string }) => operations.length === 0 ? null : (
  <div style={{
    marginTop: 20,
    padding: "14px 18px",
    background: "var(--surface)",
    border: "1px solid var(--border)",
    borderRadius: 12,
    display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
  }}>
    {hint ? <div style={{fontSize: 12, color: "var(--text-3)"}}>{hint}</div> : <div className="section-label">Actions</div>}
    <div style={{flex: 1}}/>
    {operations.map((op) => <OpButton key={op.key} op={op} onAdvance={onAdvance} pending={pending}/>)}
  </div>
);

const Field = ({ label, value, mono, hint }: { label: string; value: any; mono?: boolean; hint?: string }) => (
  <div style={{display: "flex", flexDirection: "column", gap: 4}}>
    <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>{label}</div>
    <div className={mono ? "mono tnum" : undefined} style={{fontSize: 13, color: "var(--text-strong)"}}>{value ?? "—"}</div>
    {hint && <div style={{fontSize: 10, color: "var(--text-mute)"}}>{hint}</div>}
  </div>
);

const LEG_KIND: Record<string, string> = { flight: "Flight", hotel: "Hotel", ground: "Transfer", car: "Car", other: "Other" };
const humanStatus = (status?: string) => status ? status.charAt(0).toUpperCase() + status.slice(1).replace(/-/g, " ") : "—";
/**
 * V4: the requester's name, never a raw user id. Looks in every place a trip
 * may carry it (travellers, an owner object or name, the audit trail), then
 * the signed-in person when they are the owner; else a neutral word.
 */
const personName = (p: any): string | null => {
  if (!p || typeof p !== "object") return null;
  const full = [p.firstName, p.lastName].filter((v) => typeof v === "string" && v.trim()).join(" ");
  return full || (typeof p.name === "string" && p.name.trim() ? p.name : null) || (typeof p.displayName === "string" && p.displayName.trim() ? p.displayName : null);
};
const RAW_ID = /^(USR|USER|EMP)-/i;
export const ownerName = (trip: any, me?: { id?: string; firstName?: string; lastName?: string } | null): string => {
  const id = trip?.ownerId;
  const candidates = [
    trip?.travellers?.find((u: any) => u?.id === id),
    trip?.owner,
    typeof trip?.ownerName === "string" ? { name: trip.ownerName } : null,
    typeof trip?.requestedByName === "string" ? { name: trip.requestedByName } : null,
    Array.isArray(trip?.audit) ? { name: trip.audit.find((e: any) => e?.actorId === id && typeof e?.actorName === "string")?.actorName } : null,
    me && me.id === id ? me : null,
  ];
  for (const c of candidates) { const n = personName(c); if (n && !RAW_ID.test(n)) return n; }
  return typeof id === "string" && id && !RAW_ID.test(id) ? id : "The requester";
};

/** When the approval is due, wherever the pipeline puts it (round 10, R4). */
const approvalDueAt = (trip: any): string | null => {
  const v = trip?.approvalDue?.dueAt ?? trip?.approvalDueAt ?? trip?.approval?.dueAt ?? trip?.approvalWorkflow?.dueAt ?? trip?.sla?.dueAt ?? null;
  return typeof v === "string" && v ? v : null;
};
const WITHDRAW_OP = /^withdraw/;

/** W4: "today 16:00", "tomorrow 09:00", else "Wed 23 Dec, 16:00" (South African time). */
const SA_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric", month: "2-digit", day: "2-digit" });
const SA_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Johannesburg", hour: "2-digit", minute: "2-digit", hour12: false });
const SA_DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Johannesburg", weekday: "short", day: "numeric", month: "short" });
export function dueText(iso: string, now: number): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return iso;
  const day = SA_DAY.format(at);
  const time = SA_TIME.format(at);
  if (day === SA_DAY.format(now)) return `today ${time}`;
  if (day === SA_DAY.format(now + 86_400_000)) return `tomorrow ${time}`;
  if (day === SA_DAY.format(now - 86_400_000)) return `yesterday ${time}`;
  return `${SA_DATE.format(at)}, ${time}`;
}

/** W4: who decides next, in words, for the review page. */
function whoDecides(trip: any): string | null {
  const resolved = trip.approvalWorkflow?.steps?.length ? trip.approvalWorkflow : (trip.approvalPreview && !trip.approvalPreview.error ? trip.approvalPreview : null);
  if (!resolved) return null;
  const steps = (resolved.steps ?? []).filter((st: any) => st.key === "approve" || st.key === "finance-approve");
  if (!steps.length) return resolved.kind === "self" ? "Within your self-service allowance: you confirm it yourself, then Safiri books (simulated)." : null;
  const who = (st: any) => `${st.actorName}${st.roleLabel ? `, ${/^manager$/i.test(st.roleLabel) ? "your manager" : st.roleLabel}` : ""}`;
  return steps.length === 1
    ? `Goes to ${who(steps[0])}, for approval. Nothing is booked until they approve.`
    : `Goes to ${who(steps[0])}, then to ${who(steps[1])}. Nothing is booked until both approve.`;
}

/** The owner takes back a request still waiting for a decision (operation "withdraw"). */
function WithdrawControl({ approver, onAdvance, pending, asTraveller }: { approver: string; onAdvance: (opKey: string, note?: string) => void; pending?: boolean; asTraveller?: boolean }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  if (!asking) {
    return <button type="button" className="btn btn--ghost" style={{ color: "var(--rose)" }} disabled={pending} data-testid="op-withdraw" onClick={() => setAsking(true)}>
      <Icon name="x" size={12}/> {asTraveller ? "Withdraw request (as the traveller)" : "Withdraw request"}
    </button>;
  }
  return <div className="withdraw-confirm" role="group" aria-label="Withdraw this request">
    <p>Withdraw this request? {approver} is told, nothing is booked or paid, and the trip is cancelled. You can plan it again from the AI Hub.</p>
    <label htmlFor="withdraw-reason" className="approval-block-label">Reason (optional)</label>
    <input id="withdraw-reason" className="input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)}/>
    <div className="approval-buttons">
      <button type="button" className="btn btn--primary" disabled={pending} onClick={() => onAdvance("withdraw", reason.trim() || undefined)}>Withdraw request</button>
      <button type="button" className="btn btn--secondary" disabled={pending} onClick={() => setAsking(false)}>Keep it</button>
    </div>
  </div>;
}

/* ============================================================ */
/* PLAN — Trip Brief form                                        */
/* ============================================================ */

const legKey = (leg: any) => `${leg.kind}|${leg.vendor}|${leg.amountZar}`;

/** "Refresh prices" for the owner when a quote on the trip has lapsed. */
const RequoteBar = ({ trip, onAdvance, pending, now }: { trip: any; onAdvance: ViewProps["onAdvance"]; pending?: boolean; now: number }) => {
  const q = quoteState(earliestQuoteExpiry(trip.bookings ?? []), now);
  if (q.kind !== "expired") return null;
  return (
    <div className="requote-bar" data-testid="requote-bar">
      <Icon name="clock" size={14} color="var(--rose)"/>
      <span><strong>Some prices have expired.</strong> Refresh them to get the same suppliers&apos; current prices; you see what changed before anything is submitted or approved.</span>
      <button type="button" className="btn btn--secondary" disabled={pending} onClick={() => onAdvance("requote")}><Icon name="refresh" size={12}/> Refresh prices</button>
    </div>
  );
};

/** V5: the total against the limit that applies (self-service allowance, tier cap or the owner's tier limit). */
function limitFor(trip: any) {
  const self = trip.approvalWorkflow?.kind === "self" || trip.stage === "self-confirm";
  const owner = (trip.travellers ?? []).find((u: any) => u.id === trip.ownerId);
  const cap = trip.policyAtSubmission?.cap ?? trip.policy?.cap ?? null;
  const limit: number | null = self && trip.approvalWorkflow?.selfCapZar != null ? trip.approvalWorkflow.selfCapZar
    : cap ? (cap.capZar ?? null)
    : owner && Number.isFinite(TIER_CAP_ZAR[owner.tier]) ? TIER_CAP_ZAR[owner.tier] : null;
  const label = self && trip.approvalWorkflow?.selfCapZar != null ? "Self-service allowance" : cap?.tier != null ? `Tier ${cap.tier} trip limit` : owner ? `Tier ${owner.tier} trip limit` : "Trip limit";
  const diff = !self && cap && cap.differenceZar != null ? -cap.differenceZar : limit !== null ? (trip.totalZar ?? 0) - limit : null;
  return { limit, label, diff, budgetLeft: !self && cap ? (cap.budgetRemainingZar ?? null) as number | null : null };
}

const LimitLine = ({ trip, compact }: { trip: any; compact?: boolean }) => {
  const { limit, label, diff, budgetLeft } = limitFor(trip);
  if (diff === null) return <span className="plan-limit" data-testid="plan-limit">No trip limit applies</span>;
  return (
    <span className={`plan-limit${diff > 0 ? " is-over" : ""}`} data-testid="plan-limit">
      {diff > 0 ? <><Rand amount={diff}/> over</> : diff === 0 ? "At the limit" : <><Rand amount={-diff}/> under</>}
      {" "}{compact ? "the" : "your"} {label.charAt(0).toLowerCase() + label.slice(1)}{limit != null && <> of <Rand amount={limit}/></>}
      {!compact && budgetLeft != null && <> · cost-centre budget left <Rand amount={budgetLeft}/></>}
    </span>
  );
};

/** V5: the cart as a review list; each flight or hotel can be swapped for another option. */
const PlanCart = ({ trip, legPolicies, now, editable, swapping, onSwap }: {
  trip: any; legPolicies: Array<PolicyEvaluation | undefined>; now: number; editable: boolean; swapping: number | null; onSwap: (index: number) => void;
}) => (
  <section className="plan-cart" aria-labelledby="plan-cart-title" data-testid="plan-cart">
    <h3 id="plan-cart-title" className="section-label">Your cart</h3>
    <ul className="plan-cart-list">
      {trip.bookings.map((b: any, i: number) => {
        const m = b.metadata ?? {};
        const name = legName(b);
        // V5: each fact is one unbreakable piece; separators are drawn rules, never a "·" left at a line's edge.
        const segments: any[] = b.kind === "flight" ? (Array.isArray(m.segments) && m.segments.length > 1 ? m.segments : [m]) : [];
        const flightParts = (x: any) => [x.from && x.to ? `${x.from} → ${x.to}` : null, x.date ? fmtDay(x.date, { weekday: true }) : null, x.depTime && x.arrTime ? `${x.depTime}–${x.arrTime}` : null, x.flightCode ?? null];
        const hotelParts = b.kind === "hotel" ? [m.area, m.nights ? `${m.nights} night${m.nights === 1 ? "" : "s"}` : null, m.rooms ? `${m.rooms} room${m.rooms === 1 ? "" : "s"}` : null] : [];
        const detail = b.kind === "flight" ? segments.some((x) => x.from || x.date) : hotelParts.some(Boolean);
        const swappable = editable && (b.kind === "flight" || b.kind === "hotel");
        return (
          <li key={i} className={`plan-cart-item${swapping === i ? " is-swapping" : ""}`}>
            <Chip>{LEG_KIND[b.kind] ?? b.kind}</Chip>
            <div className="plan-cart-what">
              <strong>{b.vendor || name}</strong>
              {detail && (b.kind === "flight"
                ? segments.map((x, k) => <FactLine key={k} className="plan-cart-detail" parts={flightParts(x)}/>)
                : <FactLine className="plan-cart-detail" parts={hotelParts}/>)}
              {b.kind === "flight" && <FlightFacts source={m} testId="cart-fare-facts"/>}
            </div>
            <div className="plan-cart-policy">
              <PolicyChip policy={legPolicies[i]}/>
              <QuoteNote expiresAt={b.quoteExpiresAt} now={now}/>
            </div>
            <span className="plan-cart-amount mono tnum"><Rand amount={b.amountZar}/></span>
            <span className="plan-cart-swap">
              {swappable && (
                <button type="button" className="btn btn--ghost" aria-expanded={swapping === i} aria-label={`Swap ${name}`} onClick={() => onSwap(i)}>
                  <Icon name="refresh" size={12}/> {swapping === i ? "Swapping" : "Swap"}
                </button>
              )}
            </span>
          </li>
        );
      })}
    </ul>
    <div className="plan-cart-total" data-testid="plan-total">
      <span className="section-label">All-in total</span>
      <span className="plan-cart-total-figure"><strong className="mono tnum"><Rand amount={trip.totalZar}/></strong><LimitLine trip={trip}/></span>
    </div>
  </section>
);

const TripBriefView = ({ trip, operations, onAdvance, pending, policyGate, canRequote }: ViewProps) => {
  const [reply, setReply] = useState("");
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  // Policy results of options chosen here, by offerId and by leg (demo legs carry no offerId).
  const [chosen, setChosen] = useState<Map<string, PolicyEvaluation>>(() => new Map());
  const now = useBusinessNow();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsClarification = trip.brief?.status === "needs-clarification";
  // V4: an edit question on a planned trip (Edit brief) keeps the current brief and cart in view.
  const editingPlan = needsClarification && (trip.bookings?.length ?? 0) > 0;
  const placeholderBrief = needsClarification && !editingPlan;
  const conversation = trip.brief?.conversation ?? [];
  // V5: the plan is the traveller's review screen. One primary action, in a sticky footer.
  const submitOp = operations.find((op) => op.key === "confirm-plan");
  const editable = Boolean(submitOp);
  const selfService = trip.approvalWorkflow?.kind === "self";
  const [swapping, setSwapping] = useState<number | null>(null);
  const editBrief = async () => {
    setError(null);
    setSending(true);
    try {
      const r = await fetch(`/api/trips/${trip.id}/edit-brief`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
      const j = await r.json();
      if (!r.ok) setError(j.error || `HTTP ${r.status}`);
      else if (j.trip) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: j.trip }));
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setSending(false);
    }
  };

  // "Edit brief" is open (round 12): the current trip stays shown until the answer is applied.
  const editingBrief = Boolean(trip.brief?.editing);
  // V4: the brief as form controls (update-brief); "Edit brief" stays as the free-text way.
  const [changing, setChanging] = useState(false);
  const mayChange = editable && !placeholderBrief && (trip.stage ?? "plan") === "plan";
  const unnamed = trip.unnamedTravellers ?? 0;
  const party = (trip.travellerIds?.length ?? 1) + unnamed;
  const keepBrief = async () => {
    setError(null);
    setSending(true);
    try {
      const r = await fetch(`/api/trips/${trip.id}/advance`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ opKey: "keep-brief", expectedStage: "plan" }) });
      const j = await r.json();
      if (!r.ok) setError(j.error || `HTTP ${r.status}`);
      else if (j.trip) { setReply(""); window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: j.trip })); }
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setSending(false);
    }
  };
  const searched = offerPolicies(trip);
  const legPolicy = (leg: any): PolicyEvaluation | undefined =>
    (leg.offerId && (chosen.get(leg.offerId) ?? searched.get(leg.offerId))) || chosen.get(legKey(leg));
  // Results the server stored with a hold name the cart item they concern.
  const heldFor = (i: number): PolicyEvaluation | undefined => {
    const own = (trip.policy?.results ?? trip.submissionHold?.results ?? []).filter((r) => r.itemIndex === i && r.outcome !== "within");
    if (!own.length) return undefined;
    return { outcome: own.some((r) => r.outcome === "over") ? "over" : "approval-required", results: own };
  };
  const legPolicies = (trip.bookings ?? []).map((leg, i) => legPolicy(leg) ?? heldFor(i));
  const knownExceptions = legPolicies.flatMap((p) => p?.results.filter((r) => r.outcome !== "within") ?? []);
  // The server holds an over-policy cart at plan until a reason is given.
  const hold = trip.submissionHold?.code === "policy_justification_required" ? trip.submissionHold : null;
  const blocked = trip.submissionHold?.code === "destination_blocked" || trip.policy?.destination?.level === "blocked";
  const destination = trip.policy?.destination ?? trip.submissionHold?.destination ?? null;
  const minChars = typeof hold?.minChars === "number" && hold.minChars > 0 ? hold.minChars : MIN_REASON_CHARS;
  const gateResults = (policyGate?.policy?.results ?? hold?.results ?? []).filter((r) => r.outcome !== "within");
  // A reason is needed when the server holds the trip or refused it, or an option in the cart is outside policy.
  const needsReason = !blocked && (Boolean(policyGate) || Boolean(hold) || legPolicies.some((p) => p && p.outcome !== "within"));
  useEffect(() => { if (policyGate) reasonRef.current?.focus(); }, [policyGate]);

  const submit = (opKey: string, note?: string) => {
    if (opKey === "confirm-plan" && needsReason) {
      const text = reason.trim();
      if ([...text].length < minChars) {
        setReasonError(`Write a reason of at least ${minChars} characters. Your approver sees it with the policy results.`);
        reasonRef.current?.focus();
        return;
      }
      setReasonError(null);
      onAdvance(opKey, note, { justification: text });
      return;
    }
    onAdvance(opKey, note);
  };

  const sendReply = async () => {
    const text = reply.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      const r = await fetch(`/api/trips/${trip.id}/clarify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reply: text }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error || `HTTP ${r.status}`);
      } else if (j.trip) {
        setReply("");
        window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: j.trip }));
      }
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      {/* Clarification panel — shown above the brief when waiting on user input */}
      {needsClarification && (
        <div className="card card-shadow" style={{padding: 20, marginBottom: 14, borderLeft: "3px solid var(--brand)"}}>
          <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
            <Icon name="sparkle" size={16} color="var(--brand)"/>
            <div className="section-label">{editingBrief ? "Change the trip" : "Safiri needs more info"}</div>
            {(trip.brief?.missingLabels ?? []).length > 0 && (
              <Chip tone="rose">Still needed: {(trip.brief?.missingLabels ?? []).join(", ")}</Chip>
            )}
          </div>

          {/* Conversation history */}
          <div style={{display: "flex", flexDirection: "column", gap: 8, marginBottom: 14}}>
            {conversation.map((c: any, i: number) => (
              <div
                key={i}
                style={{
                  alignSelf: c.role === "user" ? "flex-end" : "flex-start",
                  maxWidth: "85%",
                  padding: "8px 12px",
                  background: c.role === "user" ? "var(--surface-2)" : "var(--brand-tint)",
                  border: `1px solid ${c.role === "user" ? "var(--border)" : "var(--brand-border)"}`,
                  borderRadius: 12,
                  fontSize: 13, color: "var(--text-strong)", lineHeight: 1.55,
                }}
              >
                <div style={{
                  fontSize: 9, color: "var(--text-3)", marginBottom: 4,
                  fontFamily: "var(--font-mono)", letterSpacing: "0.06em",
                  textTransform: "uppercase",
                }}>
                  {c.role === "user" ? "You" : "Safiri"}
                </div>
                {c.content}
              </div>
            ))}
          </div>

          {error && (
            <div style={{
              padding: 10, marginBottom: 10,
              background: "var(--rose-tint)", border: "1px solid var(--rose)",
              borderRadius: 6, fontSize: 12, color: "var(--rose)",
            }}>{error}</div>
          )}

          <div style={{display: "flex", gap: 8, alignItems: "stretch"}}>
            <textarea
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              placeholder="Your answer…"
              rows={1}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  sendReply();
                }
              }}
              disabled={sending}
              className="input"
              style={{flex: 1, resize: "none", fontFamily: "inherit", padding: 10}}
            />
            <button
              className="btn btn--primary"
              onClick={sendReply}
              disabled={sending || !reply.trim()}
              style={{padding: "0 16px"}}
            >
              {sending ? <Icon name="refresh" size={12}/> : <Icon name="arrow" size={12}/>}
              {sending ? "Sending…" : "Send"}
            </button>
            {editingBrief && (
              <button className="btn btn--ghost" onClick={keepBrief} disabled={sending} style={{padding: "0 14px"}}>
                Keep it as it is
              </button>
            )}
          </div>
          <div style={{marginTop: 8, fontSize: 11, color: "var(--text-3)"}}>
            Press <span className="mono">Enter</span> to send · <span className="mono">Shift+Enter</span> for newline
          </div>
        </div>
      )}

      {!needsClarification && blocked && (
        <div className="dest-stop card" role="alert" data-testid="destination-blocked">
          <Icon name="lock" size={16} color="var(--rose)"/>
          <div>
            <strong>This trip cannot be submitted: your organisation has blocked travel to {destination ? destinationPlace(destination) : trip.destination}.</strong>
            {destination?.note && <p>{destination.note}</p>}
            <p>Change the destination with Edit brief, or ask your administrator if the trip must go ahead.</p>
          </div>
        </div>
      )}
      {!needsClarification && !blocked && destination && (
        <DestinationNotice notice={destination} routeNote={destination.level === "extra-approval" ? "Because of this destination the request goes to a two-step approval (department, then finance), whatever the amount." : null}/>
      )}
      <div className="card card-shadow" style={{padding: 20, opacity: placeholderBrief ? 0.6 : 1}}>
        <div className="brief-card-head">
          <div className="section-label">Your trip</div>
          {mayChange && !changing && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setChanging(true)} disabled={pending || sending} data-testid="brief-change">
              <Icon name="edit" size={12}/> Change details
            </button>
          )}
        </div>

        {changing && mayChange ? <BriefForm trip={trip} onClose={() => setChanging(false)}/> : <>
        <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 18, marginBottom: 18}}>
          {/* While Safiri is still asking, trip dates are placeholders: show only what it understood. */}
          <Field label="From" value={(placeholderBrief ? trip.brief?.understood?.origin : trip.origin) || "—"}/>
          <Field label="Destination" value={(placeholderBrief ? trip.brief?.understood?.destination : trip.destination) || "—"}/>
          <Field label="Start" value={fmtDay(placeholderBrief ? trip.brief?.understood?.startDate : trip.startDate, { weekday: true }) || "—"}/>
          <Field label="End" value={fmtDay(placeholderBrief ? trip.brief?.understood?.endDate : trip.endDate, { weekday: true }) || "—"}/>
          <Field label="Cost centre" value={trip.costCentreId} mono/>
          {!placeholderBrief && <Field label="Purpose" value={trip.brief?.purpose || "Not stated"}/>}
        </div>

        <TravellerNames trip={trip}/>
        </>}

        {trip.brief?.arriveByLocal && (
          <div style={{
            padding: "10px 14px", marginBottom: 14,
            background: "var(--brand-tint)", border: "1px solid var(--brand-border)",
            borderRadius: 8, display: "flex", alignItems: "center", gap: 8, fontSize: 12,
          }}>
            <Icon name="clock" size={13} color="var(--brand)"/>
            <span style={{color: "var(--text-strong)"}}>
              Must arrive by <strong>{trip.brief.arriveByLocal}</strong> destination local
            </span>
          </div>
        )}

        {unnamed > 0 && !needsClarification && (
          <div data-testid="travellers-unnamed" style={{
            padding: "10px 14px", marginBottom: 14,
            background: "var(--rose-tint)", border: "1px solid var(--rose)",
            borderRadius: 8, fontSize: 12, color: "var(--text-strong)",
          }}>
            {unnamed === 1 ? "One traveller is" : `${unnamed} travellers are`} still to be named. Choose who with Change details before you submit; the cart is already priced for {party}.
          </div>
        )}

        {trip.bookings?.length > 0 && (
          <PlanCart trip={trip} legPolicies={legPolicies} now={now} editable={editable && !needsClarification}
            swapping={swapping} onSwap={(index) => setSwapping((current) => (current === index ? null : index))}/>
        )}

        {!blocked && <div style={{
          marginTop: 16, padding: 12,
          background: "var(--brand-tint)", border: "1px solid var(--brand-border)",
          borderRadius: 10, display: "flex", gap: 10, alignItems: "flex-start",
          fontSize: 12, color: "var(--text-2)",
        }}>
          <Icon name="info" size={14} color="var(--brand)" style={{marginTop: 2}}/>
          <div>
            {needsClarification
              ? (editingBrief ? "This is the trip as it is now. Nothing changes until your answer is applied." : "Once you've answered Safiri's question above, the brief and the cart estimate will fill in.")
              : whoDecides(trip) ?? "The prepared request follows its selected approval route. Review the next decision before any simulated booking is made."}
          </div>
        </div>}
      </div>
      {!needsClarification && trip.bookings?.length > 0 && (
        <PlanOffers
          trip={trip}
          now={now}
          editable={editable}
          focus={swapping}
          onFocus={setSwapping}
          onCurrent={(found) => setChosen((current) => {
            const next = new Map(current);
            for (const { leg, policy } of found) next.set(legKey(leg), policy);
            return next;
          })}
          onChosen={(fresh: any, picked) => {
            setChosen((current) => {
              const next = new Map(current);
              if (picked.policy) {
                next.set(picked.offerId, picked.policy);
                const leg = fresh?.bookings?.find((b: any) => b.offerId === picked.offerId || (b.kind === picked.kind && b.vendor === picked.vendor && b.amountZar === picked.amountZar));
                if (leg) next.set(legKey(leg), picked.policy);
              }
              return next;
            });
            window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: fresh }));
          }}
        />
      )}
      {!needsClarification && canRequote && <RequoteBar trip={trip} onAdvance={onAdvance} pending={pending} now={now}/>}
      {!needsClarification && needsReason && (
        <div className="policy-reason card" data-testid="policy-reason">
          <label htmlFor="policy-reason-input" className="policy-reason-label">Reason for going outside travel policy</label>
          <p className="policy-reason-help">
            {policyGate || hold
              ? "This trip is outside travel policy, so it can only be submitted with a reason. Your approver sees it next to the policy results."
              : "An option in this cart is outside travel policy. Say why it is needed; your approver sees it next to the policy results."}
          </p>
          {(gateResults.length > 0 || knownExceptions.length > 0) && (
            <PolicyResults results={gateResults.length ? gateResults : knownExceptions} label="Policy exceptions in this cart"/>
          )}
          <textarea
            id="policy-reason-input"
            ref={reasonRef}
            className="input"
            rows={2}
            value={reason}
            maxLength={2000}
            onChange={(e) => { setReason(e.target.value); if (reasonError) setReasonError(null); }}
            placeholder="For example: the only flight that arrives before the 09:00 client meeting."
            aria-invalid={Boolean(reasonError)}
            aria-describedby="policy-reason-count"
          />
          <div className="policy-reason-foot">
            <span id="policy-reason-count">{[...reason.trim()].length} / at least {minChars} characters</span>
            {reasonError && <span className="field-error" role="alert">{reasonError}</span>}
          </div>
        </div>
      )}
      {!needsClarification && (
        <div className="plan-footer" data-testid="plan-footer">
          <div className="plan-footer-total">
            {trip.bookings?.length > 0 && <>
              <span className="plan-footer-label">Total</span>
              <strong className="mono tnum"><Rand amount={trip.totalZar}/></strong>
              <LimitLine trip={trip} compact/>
            </>}
          </div>
          <button
            className="btn btn--secondary"
            disabled={sending || pending}
            title="Re-opens the chat so you can change destination, dates, or who is travelling."
            onClick={editBrief}
          >
            <Icon name="sparkle" size={12}/> Edit brief
          </button>
          {operations.filter((op) => !["confirm-plan", "edit-plan", "update-brief", "keep-brief"].includes(op.key)).map((op) => (
            <OpButton key={op.key} op={{ ...op, tone: op.tone === "primary" ? "secondary" : op.tone }} onAdvance={submit} pending={pending}/>
          ))}
          {submitOp && !blocked && (
            <button type="button" data-testid="op-confirm-plan" className="btn btn--primary plan-footer-submit" disabled={pending || unnamed > 0} title={unnamed > 0 ? "Name everyone travelling first (Change details)." : undefined} onClick={() => submit(submitOp.key)}>
              {pending ? <Icon name="refresh" size={12}/> : <Icon name="check" size={12}/>}
              {selfService ? "Confirm and book" : "Submit for approval"}
            </button>
          )}
          {blocked && <span className="plan-footer-hint">Submitting is not possible for a blocked destination.</span>}
          {trip.id && trip.bookings?.length > 0 && <div className="plan-footer-readiness"><TravellerReadiness tripId={trip.id} tick={trip.updatedAt ? Date.parse(trip.updatedAt) : 0} variant="footer"/></div>}
        </div>
      )}
    </div>
  );
};

/** V4: who is travelling, by name (the trip response's enriched travellers). */
function TravellerNames({ trip }: { trip: any }) {
  const people: Array<{ id: string; firstName?: string; lastName?: string; department?: string }> = Array.isArray(trip.travellers) ? trip.travellers : [];
  const unnamed: number = trip.unnamedTravellers ?? 0;
  const count = (trip.travellerIds?.length ?? people.length ?? 1) + unnamed;
  if (!people.length) return <div style={{marginBottom: 18}}><Field label="Travellers" value={`${count} ${count === 1 ? "person" : "people"}${unnamed ? ` · ${unnamed} to be named` : ""}`}/></div>;
  return (
    <div className="brief-travellers" data-testid="brief-travellers">
      <div className="brief-travellers-label">Travellers · {count}{unnamed > 0 ? ` · ${unnamed} to be named` : ""}</div>
      <ul>
        {people.map((p) => (
          <li key={p.id}>
            <span className="brief-traveller-name">{[p.firstName, p.lastName].filter(Boolean).join(" ") || p.id}</span>
            {p.id === trip.ownerId && <span className="brief-traveller-tag">Requester</span>}
            {p.department && <span className="brief-traveller-sub">{p.department}</span>}
          </li>
        ))}
        {Array.from({ length: unnamed }, (_, k) => (
          <li key={`seat-${k}`} className="is-unnamed"><span className="brief-traveller-name">To be named</span></li>
        ))}
      </ul>
    </div>
  );
}

/* ============================================================ */
/* APPROVE — Approval decision card                              */
/* ============================================================ */

const ApprovalCardView = ({ trip, operations, onAdvance, pending, canAct = true, canRequote: ownerMayRequote }: ViewProps) => {
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const { isCurrentUser, sessionRequired, user: me } = useAuth();
  const now = useBusinessNow();
  const self = trip.stage === "self-confirm";
  const finance = trip.stage === "finance-approve";
  const dual = trip.approvalWorkflow?.kind === "dual";
  const reviewer = currentReviewer(trip);
  // U4: the owner of a request waiting on someone else gets their own view, not the approver's sheet.
  const ownerWaiting = sessionRequired && !canAct && !self && isCurrentUser(trip.ownerId);
  // V4: the owner's own operations (withdraw), once the pipeline offers one; never on the approver's sheet.
  const withdrawOp = operations.find((op) => WITHDRAW_OP.test(op.key));
  const decisionOps = operations.filter((op) => !WITHDRAW_OP.test(op.key));
  const dueAt = approvalDueAt(trip);
  const title = ownerWaiting ? (finance ? "Your request · with finance (2 of 2)" : dual ? "Your request · with the department head (1 of 2)" : "Your request · waiting for approval")
    : self ? "Confirm your trip" : finance ? "Finance review · 2 of 2" : dual ? "Department review · 1 of 2" : "Manager approval";
  const overCap = trip.dynamicReapprovalDeltaZar && trip.dynamicReapprovalDeltaZar > 0;
  const { eventDay } = useBusinessCalendar();
  const fmtDate = (iso?: string) =>
    iso ? new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
  const nights = trip.startDate && trip.endDate ? Math.round((Date.parse(trip.endDate.slice(0, 10)) - Date.parse(trip.startDate.slice(0, 10))) / 86_400_000) : null;

  // Travellers by name (the full trip response carries them).
  const names: string[] = (trip.travellers ?? []).map((u: any) => `${u.firstName} ${u.lastName}`);
  const travellerText = names.length
    ? names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
    : `${trip.travellerIds?.length ?? 1} traveller${(trip.travellerIds?.length ?? 1) === 1 ? "" : "s"}`;

  // Difference against the limit: the self-service allowance, else the tier cap the
  // server recorded (policy.cap), else the owner's tier limit.
  const owner = (trip.travellers ?? []).find((u: any) => u.id === trip.ownerId);
  const capRecord = trip.policyAtSubmission?.cap ?? trip.policy?.cap ?? null;
  const limit: number | null = self
    ? (trip.approvalWorkflow?.selfCapZar ?? null)
    : capRecord ? (capRecord.capZar ?? null)
    : owner && Number.isFinite(TIER_CAP_ZAR[owner.tier]) ? TIER_CAP_ZAR[owner.tier] : null;
  const limitLabel = self ? "Self-service allowance" : capRecord?.tier != null ? `Tier ${capRecord.tier} trip limit` : owner ? `Tier ${owner.tier} trip limit` : "Trip limit";
  const diff = !self && capRecord && capRecord.differenceZar != null ? -capRecord.differenceZar : limit !== null ? trip.totalZar - limit : null;
  const budgetLeft: number | null = !self && capRecord ? (capRecord.budgetRemainingZar ?? null) : null;
  // Cheaper within-policy offers for legs outside policy (server-computed, savingZar).
  const alternatives = ((trip.policyAtSubmission?.alternatives ?? trip.policy?.alternatives ?? []) as any[]).filter((a) => a?.alternative);
  // A change or cancellation request on a booked trip.
  const change = (trip.changeRequests ?? []).find((r: any) => r.status === "pending") ?? null;

  // Quotes: the earliest expiry among legs not yet reserved.
  const quote = quoteState(earliestQuoteExpiry(trip.bookings ?? []), now);
  const quoteExpired = quote.kind === "expired";

  // Prefer the policy result stored when the trip was submitted; older trips
  // fall back to the latest evaluate_policy tool result.
  const atSubmission = trip.policyAtSubmission && Array.isArray(trip.policyAtSubmission.results) ? trip.policyAtSubmission : null;
  const policy = atSubmission ? { outcome: atSubmission.outcome, results: atSubmission.results }
    : trip.policy?.results ? { outcome: trip.policy.outcome, results: trip.policy.results } : latestCartPolicy(trip);
  const submittedCaps = atSubmission?.hotelCaps ?? null;
  const exceptions = policy?.results.filter((r) => r.outcome !== "within") ?? [];
  const reason: PolicyJustification | undefined = trip.policyJustification;
  const canRequote = quoteExpired && (ownerMayRequote ?? (!sessionRequired || isCurrentUser(trip.ownerId)));
  const destination = atSubmission?.destination ?? trip.policy?.destination ?? null;

  const decide = (opKey: string) => {
    const declining = opKey === "decline" || opKey === "finance-decline";
    if (declining && !note.trim()) {
      setNoteError("Add a reason before declining. The traveller sees it, and it is kept in the audit trail.");
      noteRef.current?.focus();
      return;
    }
    setNoteError(null);
    onAdvance(opKey, note);
  };

  return (
    <div>
      <div className="card card-shadow approval-sheet" data-testid="approval-sheet">
        <div className="approval-sheet-head">
          <div className="approval-sheet-title">
            <Icon name="shield" size={16} color="var(--brand)"/>
            <h2 className="section-label">{title}</h2>
            <SimulatedBadge detail="Simulated quotes: example schedules and prices."/>
          </div>
          <div className="decision-amount" data-testid="decision-explanation">
            <span>{change ? (change.type === "cancellation" ? "Cancellation to approve" : "Change to approve") : self || ownerWaiting ? "Trip total" : "Amount to approve"}</span>
            <strong>{change ? (change.deltaZar === 0 ? "No price difference" : <>{change.deltaZar < 0 ? "Refund " : "+"}<Rand amount={Math.abs(change.deltaZar)}/></>) : <Rand amount={trip.totalZar}/>}</strong>
            {reviewer && <small>{self ? "Confirmed by" : ownerWaiting ? "Waiting on" : "Decision by"} {reviewer.actorName} · {reviewer.roleLabel}</small>}
          </div>
        </div>

        <dl className="approval-facts">
          <div><dt>{names.length === 1 ? "Traveller" : "Travellers"}</dt><dd title={names.join(", ")}>{travellerText}</dd></div>
          <div><dt>Trip</dt><dd>{trip.origin || "—"} → {trip.destination || "—"}</dd></div>
          <div><dt>Dates</dt><dd>{fmtDate(trip.startDate)} – {fmtDate(trip.endDate)}{nights !== null && nights > 0 ? ` · ${nights} night${nights === 1 ? "" : "s"}` : ""}</dd></div>
          <div><dt>Purpose</dt><dd title={trip.brief?.purpose}>{trip.brief?.purpose || "Not stated"}</dd></div>
          <div><dt>Total</dt><dd className="mono tnum"><Rand amount={trip.totalZar}/></dd></div>
          <div>
            <dt>Against limit</dt>
            <dd className={diff !== null && diff > 0 ? "is-over" : undefined}>
              {diff === null ? "No limit applies"
                : <>{diff > 0 ? <><Rand amount={diff}/> over</> : diff === 0 ? "At the limit" : <><Rand amount={-diff}/> under</>}<span className="approval-facts-sub">{limitLabel} {limit != null ? <Rand amount={limit}/> : null}{budgetLeft != null ? <> · budget left <Rand amount={budgetLeft}/></> : null}</span></>}
            </dd>
          </div>
          <div>
            <dt>Quote</dt>
            <dd className={quoteExpired ? "is-over" : undefined}>
              {quote.kind === "none" ? "Fixed example prices" : quote.kind === "valid" ? <>{durationText(quote.leftMs)} left<span className="approval-facts-sub">until {quoteClock(quote.expiresAt)}</span></> : <>Expired<span className="approval-facts-sub">{quoteClock(quote.expiresAt)}</span></>}
            </dd>
          </div>
          <div><dt>Requested by</dt><dd data-testid="requested-by">{ownerWaiting ? `${ownerName(trip, me)} (you)` : ownerName(trip, me)}</dd></div>
          {dueAt && <div><dt>Decision due</dt><dd data-testid="approval-due" className={trip.approvalDue?.overdue ? "is-over" : undefined}>{dueText(dueAt, now)}{trip.approvalDue?.overdue && <span className="approval-facts-sub">Overdue</span>}</dd></div>}
        </dl>

        {(trip.bookings ?? []).length > 0 && (
          <ul className="approval-costs" aria-label="Cost by item" data-testid="approval-costs">
            {(trip.bookings ?? []).map((leg: any, i: number) => (
              <li key={i}><span>{legName(leg)}</span><span className="mono tnum"><Rand amount={leg.amountZar}/></span></li>
            ))}
          </ul>
        )}

        {destination && (
          <DestinationNotice notice={destination} routeNote={destination.level === "extra-approval"
            ? (dual ? "This request needs two approvals (department, then finance) because of its destination." : "This destination needs an extra approval.")
            : null}/>
        )}

        {overCap && (
          <div className="approval-alert" role="note">
            <Icon name="alert" size={14} color="var(--rose)"/>
            <span><strong>Approved again after a price change.</strong> The total is now <Rand amount={trip.totalZar}/>, <Rand amount={trip.dynamicReapprovalDeltaZar}/> above the earlier approval of <Rand amount={trip.approvedCapZar}/>.</span>
          </div>
        )}

        {(reason || exceptions.length > 0) && (
          <div className={`approval-reason${reason ? "" : " is-missing"}`} data-testid="policy-justification">
            <div className="approval-block-label">Traveller&apos;s reason for the policy exception</div>
            {reason
              ? <><p>&ldquo;{reason.text}&rdquo;</p><small>Given {fmtDate(eventDay(reason.at ?? reason.submittedAt))} when the request was submitted.</small></>
              : <p>No reason was recorded for this request.</p>}
          </div>
        )}

        <div className="approval-policy">
          <div className="approval-block-label">
            Travel policy
            {policy && <span style={{marginLeft: 8}}>{policy.outcome === "within" ? <Chip tone="savanna" dot>All rules met</Chip> : <Chip tone={policy.outcome === "over" ? "rose" : "amber"} dot>{exceptions.length} exception{exceptions.length === 1 ? "" : "s"}</Chip>}</span>}
          </div>
          {policy ? <PolicyResults results={policy.results} label="Policy results for this trip" items={(trip.bookings ?? []).map((leg: any) => legName(leg))}/> : <p className="approval-muted">No per-rule policy result was recorded for this request.</p>}
          {alternatives.length > 0 && (
            <div className="approval-alternatives" data-testid="policy-alternatives">
              <div className="approval-block-label">Cheaper option within policy</div>
              <ul>
                {alternatives.map((a: any) => (
                  <li key={`${a.legIndex}-${a.alternative.offerId}`}>
                    <span className="approval-alt-from">{a.kind === "hotel" ? "Hotel" : "Flight"}: {a.vendor} <Rand amount={a.amountZar}/></span>
                    <Icon name="arrow" size={11}/>
                    <span className="approval-alt-to">{a.alternative.label || a.alternative.vendor} <Rand amount={a.alternative.amountZar}/></span>
                    <Chip tone="savanna">saves <Rand amount={a.alternative.savingZar}/></Chip>
                  </li>
                ))}
              </ul>
              <p className="approval-muted">Offered in the same search{alternatives.length > 1 ? "es" : ""} and within policy. To ask for it, decline with a note; the traveller can choose it and submit again.</p>
            </div>
          )}
          {atSubmission && (
            <p className="approval-muted" data-testid="policy-at-submission">
              Checked when the request was submitted, {fmtDate(eventDay(atSubmission.at))}{(atSubmission.round ?? 1) > 1 ? ` (round ${atSubmission.round})` : ""}.
              {submittedCaps
                ? submittedCaps.defaultNightlyCapZar != null
                  ? <> Hotel caps then in force: default <Rand amount={submittedCaps.defaultNightlyCapZar}/> a night{submittedCaps.cities?.length ? `, plus ${submittedCaps.cities.length} cit${submittedCaps.cities.length === 1 ? "y" : "ies"} with their own cap` : ""}.</>
                  : submittedCaps.cities?.length ? <> Hotel caps then in force for {submittedCaps.cities.length} cit{submittedCaps.cities.length === 1 ? "y" : "ies"}.</> : null
                : <> No hotel caps were set then.</>}
            </p>
          )}
        </div>

        {quoteExpired && (
          <div className="approval-alert" role="alert">
            <Icon name="clock" size={14} color="var(--rose)"/>
            <span><strong>The quoted prices have expired.</strong> A decision needs current prices. {canRequote
              ? "Refresh the prices; your approver then sees the new amounts."
              : `${ownerName(trip, me)} is asked on their trip page to refresh the prices. The decision buttons return once the prices are current.`}</span>
            {canRequote && <button type="button" className="btn btn--primary" disabled={pending} onClick={() => onAdvance("requote")}><Icon name="refresh" size={12}/> Refresh prices</button>}
          </div>
        )}
        {!canAct && reviewer && ownerWaiting && (
          <div className="waiting-note owner-waiting" id="trip-decision" data-testid="waiting-on">
            <Icon name="clock" size={14} color="var(--amber)"/>
            <strong>Waiting on {reviewer.actorName} · {reviewer.roleLabel}</strong>
            <span>
              Only they can make this decision.{" "}
              {atSubmission?.at ? `Sent ${fmtDate(eventDay(atSubmission.at))}. ` : ""}
              {dueAt ? `Decision due ${dueText(dueAt, now)}${trip.approvalDue?.overdue ? " (overdue)" : ""}. ` : ""}
              {dual && !finance ? "After this decision it goes to finance; booking starts once both approve." : "Once approved, Safiri books and pays (simulated) and your itinerary appears on this page."}
              {" "}You are told here and by e-mail either way.
            </span>
            {withdrawOp ? (
              <div className="owner-waiting-actions" data-testid="owner-withdraw">
                <span>Changed your plans? Withdraw the request: {reviewer.actorName.split(" ")[0]} no longer needs to decide, and nothing is booked.</span>
                <WithdrawControl approver={reviewer.actorName} onAdvance={(key, note) => onAdvance(withdrawOp.key ?? key, note)} pending={pending}/>
              </div>
            ) : (
              <span className="owner-waiting-actions">
                To change the request before it is decided, ask {reviewer.actorName.split(" ")[0]} to decline it with a note, then plan it again from the AI Hub. Withdrawing a request yourself is not available yet.
              </span>
            )}
          </div>
        )}
        {!canAct && reviewer && !ownerWaiting && (
          <div className="waiting-note" id="trip-decision" data-testid="waiting-on">
            <Icon name="clock" size={14} color="var(--amber)"/>
            <strong>Waiting on {reviewer.actorName} · {reviewer.roleLabel}</strong>
            <span>Only they can make this decision. You can follow its progress here.</span>
          </div>
        )}

        {canAct && (
          <div className="approval-decision" id="trip-decision">
            {!self && (
              <div className="approval-note">
                <label htmlFor="decision-note" className="approval-block-label">Decision note</label>
                <textarea
                  id="decision-note"
                  ref={noteRef}
                  value={note}
                  onChange={(e) => { setNote(e.target.value); if (noteError && e.target.value.trim()) setNoteError(null); }}
                  placeholder="Optional when approving; required to decline. The traveller sees it."
                  rows={2}
                  className="input"
                  aria-invalid={Boolean(noteError)}
                  aria-describedby={noteError ? "decision-note-error" : undefined}
                />
                {noteError && <div id="decision-note-error" className="field-error">{noteError}</div>}
              </div>
            )}
            <div className="approval-buttons">
              {decisionOps.map((op) => (
                <button
                  key={op.key}
                  data-testid={`op-${op.key}`}
                  disabled={pending || (quoteExpired && op.tone === "primary")}
                  onClick={() => decide(op.key)}
                  className={`btn ${op.tone === "primary" ? "btn--primary" : op.tone === "danger" ? "btn--ghost" : "btn--secondary"}`}
                  style={op.tone === "danger" ? { color: "var(--rose)" } : undefined}
                >
                  <Icon name={op.tone === "danger" ? "x" : "check"} size={12}/> {dual && !finance && op.key === "approve" ? "Approve as department head" : dual && !finance && op.key === "decline" ? "Decline as department head" : op.label}
                </button>
              ))}
            </div>
            {/* Demo roles only: the traveller's own "withdraw", shown beside the approver's buttons. */}
            {!sessionRequired && !self && reviewer && withdrawOp && <WithdrawControl approver={reviewer.actorName} onAdvance={(key, note) => onAdvance(withdrawOp.key ?? key, note)} pending={pending} asTraveller/>}
          </div>
        )}
      </div>

      {canRequote && (
        <PlanOffers trip={trip} now={now} editable onChosen={(fresh) => window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: fresh }))}/>
      )}

      <div className="card approval-details">
        <div className="section-label" style={{marginBottom: 8, display: "flex", alignItems: "center", gap: 8}}>Prepared travel options <SimulatedBadge detail="Simulated quotes: fixed example schedules and prices."/></div>
        <div style={{marginBottom: 12}}>
          {trip.bookings.map((leg, i) => leg.kind === "flight" ? <FlightCard key={i} leg={leg} travellers={trip.travellerIds.length}/> : <div key={i} style={{display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderBottom: "1px solid var(--divider)", fontSize: 12}}>
            <Icon name={leg.kind === "hotel" ? "hotel" : "car"} size={14} color="var(--brand)"/>
            <span style={{flex: 1, color: "var(--text-strong)"}}>{leg.vendor}<span style={{color: "var(--text-3)", marginLeft: 8}}>{LEG_KIND[leg.kind] ?? leg.kind}</span></span>
            <Rand amount={leg.amountZar}/>
          </div>)}
        </div>
        {(trip.brief?.notes || trip.initialPrompt) && (
          <div style={{fontSize: 12, color: "var(--text-2)", marginBottom: 10}}>
            {trip.brief?.notes && <div style={{marginBottom: 4}}>{trip.brief.notes}</div>}
            {trip.initialPrompt && <div style={{fontStyle: "italic", color: "var(--text-3)", borderLeft: "2px solid var(--brand)", paddingLeft: 8}}>Original request: &ldquo;{trip.initialPrompt}&rdquo;</div>}
          </div>
        )}
        <p style={{fontSize: 11, color: "var(--text-3)", lineHeight: 1.6, margin: 0}}>This is a demonstration. No real booking or charge will be made.</p>
      </div>
    </div>
  );
};

/* ============================================================ */
/* SEARCH — moved to ./booking-views.tsx (Addendum A redesign)   */
/* ============================================================ */

const cityCode = (s?: string) => {
  if (!s) return "";
  const m: Record<string, string> = {
    "cape town": "CPT",
    durban: "DUR",
    johannesburg: "JNB",
    joburg: "JNB",
    lagos: "LOS",
    london: "LHR",
  };
  return m[s.toLowerCase()] ?? s.toUpperCase().slice(0, 3);
};

const BookingSearchView_LEGACY = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [flights, setFlights] = useState<any[]>([]);
  const [hotels, setHotels] = useState<any[]>([]);
  const [loadingInv, setLoadingInv] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [tab, setTab] = useState<"flights" | "hotels">("flights");

  // What's the origin/destination? Derive from the first existing flight booking,
  // or default JNB → trip.destination.
  const firstFlight = trip.bookings?.find((b: any) => b.kind === "flight");
  const from = (firstFlight?.metadata?.from ?? "JNB") as string;
  const to = (firstFlight?.metadata?.to ?? cityCode(trip.destination)) as string;
  const pax = trip.travellerIds?.length ?? 1;
  const cityForHotel = cityCode(trip.destination);

  useEffect(() => {
    let dead = false;
    setLoadingInv(true);
    Promise.all([
      fetch(`/api/inventory/flights?from=${from}&to=${to}&pax=${pax}&cabin=eco`).then((r) => r.json()).catch(() => null),
      fetch(`/api/inventory/hotels?city=${cityForHotel}&nights=2&rooms=${Math.max(1, Math.ceil(pax / 2))}`).then((r) => r.json()).catch(() => null),
    ])
      .then(([f, h]) => {
        if (dead) return;
        setFlights(f?.fares ?? []);
        setHotels(h?.hotels ?? []);
      })
      .finally(() => !dead && setLoadingInv(false));
    return () => { dead = true; };
  }, [from, to, pax, cityForHotel]);

  const selectFlight = async (fare: any) => {
    if (replacing) return;
    setReplacing(true);
    try {
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "flight",
          booking: {
            vendor: fare.carrier,
            reference: fare.flightCode,
            amountZar: fare.totalForPaxZar,
            vatZar: Math.round(fare.totalForPaxZar * 0.13),
            metadata: { from: fare.from, to: fare.to, depTime: fare.depTime, class: fare.classCabin, bee: fare.bbeeLevel },
          },
        }),
      });
      // Reload trip from server.
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) {
        // Mutate in place — parent component owns `trip` via props but the
        // next /advance call will read the freshest. For now, force a refresh
        // by re-fetching via the parent's flow: we can't directly update it.
        // Simplest: dispatch a custom DOM event the parent listens to.
        window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
      }
    } finally {
      setReplacing(false);
    }
  };

  const selectHotel = async (hotel: any) => {
    if (replacing) return;
    setReplacing(true);
    try {
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "hotel",
          booking: {
            vendor: hotel.name,
            amountZar: hotel.totalForStayZar,
            vatZar: Math.round(hotel.totalForStayZar * 0.13),
            metadata: { area: hotel.area, nights: hotel.nights, rooms: hotel.rooms, rating: hotel.rating, bee: hotel.bbeeLevel },
          },
        }),
      });
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
    } finally {
      setReplacing(false);
    }
  };

  const selectedFlightRef = firstFlight?.reference;
  const firstHotel = trip.bookings?.find((b: any) => b.kind === "hotel");
  const selectedHotelName = firstHotel?.vendor;

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <div className="section-label">Search inventory — {from} → {to} · {pax} pax</div>
          <div style={{flex: 1}}/>
          <button
            onClick={() => setTab("flights")}
            className={`btn ${tab === "flights" ? "btn--primary" : "btn--secondary"}`}
            style={{fontSize: 12, padding: "5px 12px"}}
          >
            <Icon name="plane2" size={12}/> Flights ({flights.length})
          </button>
          <button
            onClick={() => setTab("hotels")}
            className={`btn ${tab === "hotels" ? "btn--primary" : "btn--secondary"}`}
            style={{fontSize: 12, padding: "5px 12px"}}
          >
            <Icon name="hotel" size={12}/> Hotels ({hotels.length})
          </button>
        </div>

        {loadingInv && (
          <div style={{display: "flex", alignItems: "center", gap: 8, padding: 14, color: "var(--text-3)"}}>
            <RunDot/> Loading inventory…
          </div>
        )}

        {!loadingInv && tab === "flights" && (
          <div style={{display: "flex", flexDirection: "column", gap: 8}}>
            {flights.length === 0 && <div style={{padding: 12, color: "var(--text-3)", fontSize: 12}}>No flights match for {from} → {to}.</div>}
            {flights.map((f, i) => {
              const isSelected = f.flightCode === selectedFlightRef;
              return (
                <div key={i} style={{
                  padding: 12,
                  background: isSelected ? "var(--brand-tint)" : "var(--surface)",
                  border: `1px solid ${isSelected ? "var(--brand-border)" : "var(--border)"}`,
                  borderLeft: isSelected ? "3px solid var(--brand)" : "1px solid var(--border)",
                  borderRadius: 10,
                  display: "grid", gridTemplateColumns: "auto 100px 1fr 120px 100px", gap: 12, alignItems: "center",
                }}>
                  <Icon name="plane2" size={14} color="var(--text-3)"/>
                  <div>
                    <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{f.carrier}</div>
                    <div className="mono" style={{fontSize: 10, color: "var(--text-3)"}}>{f.flightCode}</div>
                  </div>
                  <div style={{fontSize: 11, color: "var(--text-3)"}}>
                    {f.depTime} → {f.arrTime} · {f.from}→{f.to} · {f.durationMinutes}min
                    <div style={{display: "flex", gap: 4, marginTop: 4}}>
                      <Chip tone="savanna">BEE L{f.bbeeLevel}</Chip>
                      <Chip>{f.classCabin}</Chip>
                    </div>
                  </div>
                  <div className="mono tnum" style={{textAlign: "right", fontSize: 14, color: "var(--text-strong)"}}>
                    <Rand amount={f.totalForPaxZar}/>
                    <div style={{fontSize: 10, color: "var(--text-3)"}}>× {pax} pax</div>
                  </div>
                  <button
                    className={`btn ${isSelected ? "btn--ghost" : "btn--secondary"}`}
                    style={{fontSize: 11, padding: "5px 10px"}}
                    onClick={() => !isSelected && selectFlight(f)}
                    disabled={replacing || isSelected}
                  >
                    {isSelected ? "✓ Selected" : "Choose"}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {!loadingInv && tab === "hotels" && (
          <div style={{display: "flex", flexDirection: "column", gap: 8}}>
            {hotels.length === 0 && <div style={{padding: 12, color: "var(--text-3)", fontSize: 12}}>No hotels found in {cityForHotel}.</div>}
            {hotels.map((h, i) => {
              const isSelected = h.name === selectedHotelName;
              return (
                <div key={i} style={{
                  padding: 12,
                  background: isSelected ? "var(--brand-tint)" : "var(--surface)",
                  border: `1px solid ${isSelected ? "var(--brand-border)" : "var(--border)"}`,
                  borderLeft: isSelected ? "3px solid var(--brand)" : "1px solid var(--border)",
                  borderRadius: 10,
                  display: "grid", gridTemplateColumns: "auto 1fr 1fr 120px 100px", gap: 12, alignItems: "center",
                }}>
                  <Icon name="hotel" size={14} color="var(--text-3)"/>
                  <div>
                    <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{h.name}</div>
                    <div style={{fontSize: 11, color: "var(--text-3)"}}>{h.area} · ★ {h.rating}</div>
                  </div>
                  <div style={{fontSize: 11, color: "var(--text-3)"}}>
                    {h.rooms} rooms × {h.nights} nts
                    <div style={{display: "flex", gap: 4, marginTop: 4}}>
                      <Chip tone="savanna">BEE L{h.bbeeLevel}</Chip>
                      {h.eskomBackup && <Chip tone="savanna">Eskom backup</Chip>}
                    </div>
                  </div>
                  <div className="mono tnum" style={{textAlign: "right", fontSize: 14, color: "var(--text-strong)"}}>
                    <Rand amount={h.totalForStayZar}/>
                  </div>
                  <button
                    className={`btn ${isSelected ? "btn--ghost" : "btn--secondary"}`}
                    style={{fontSize: 11, padding: "5px 10px"}}
                    onClick={() => !isSelected && selectHotel(h)}
                    disabled={replacing || isSelected}
                  >
                    {isSelected ? "✓ Selected" : "Choose"}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div style={{
          marginTop: 14, padding: "12px 14px",
          background: "var(--surface-2)", borderRadius: 8,
          display: "flex", justifyContent: "space-between", alignItems: "center",
        }}>
          <span className="section-label">Current cart total</span>
          <span className="mono tnum" style={{fontSize: 20, color: "var(--text-strong)"}}>
            <Rand amount={trip.totalZar}/>
          </span>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
    </div>
  );
};

/* ============================================================ */
/* Group passport collection (PRD §12 Q8) — organizer panel      */
/* ============================================================ */

const collectStatusChip = (status: string) => {
  switch (status) {
    case "collected": return <Chip tone="savanna">collected</Chip>;
    case "review":    return <Chip tone="indigo">reviewing</Chip>;
    case "scanning":  return <Chip tone="indigo">scanning…</Chip>;
    default:          return <Chip tone="amber">waiting</Chip>;
  }
};

const CollectPanel = ({ trip }: any) => {
  const [sessions, setSessions] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const start = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/trips/${trip.id}/collect`, { method: "POST" }).then((r) => r.json());
      if (r.sessions) setSessions(r.sessions);
    } finally {
      setBusy(false);
    }
  };

  // Live poll while the panel is open and someone is still outstanding.
  useEffect(() => {
    if (!sessions) return;
    if (sessions.every((s) => s.status === "collected")) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/trips/${trip.id}/collect`).then((r) => r.json());
      if (r.sessions) setSessions(r.sessions);
    }, 3000);
    return () => clearInterval(t);
  }, [sessions, trip.id]);

  const copy = (token: string, path: string) => {
    try { navigator.clipboard?.writeText(origin + path); } catch {}
    setCopied(token);
    setTimeout(() => setCopied((c) => (c === token ? null : c)), 1500);
  };

  const pending = sessions?.filter((s) => s.status !== "collected") ?? [];
  const done = (sessions?.length ?? 0) - pending.length;

  if (!sessions) {
    return (
      <div style={{
        marginTop: 8, padding: "12px 14px",
        background: "var(--brand-tint)", border: "1px solid var(--brand-border)",
        borderRadius: 10, display: "flex", alignItems: "center", gap: 12,
      }}>
        <Icon name="info" size={14} color="var(--brand)" />
        <span style={{ fontSize: 12, color: "var(--text-2)", flex: 1 }}>
          Some travellers still need to upload a passport. Send each a phone link — they snap a photo,
          OCR fills the rest, bookings stay held meanwhile.
        </span>
        <button
          onClick={start}
          disabled={busy}
          style={{
            padding: "8px 14px", border: "none", borderRadius: 8, whiteSpace: "nowrap",
            background: "var(--brand)", color: "#1a0f03", fontWeight: 600, fontSize: 12,
            cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1,
          }}
        >
          {busy ? "Opening…" : "📲 Send passport links"}
        </button>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 8, padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-strong)" }}>Passport collection</span>
        <SimulatedBadge detail="Simulated document reading: extracted passport details are fixed example data."/>
        <Chip tone={done === sessions.length ? "savanna" : "indigo"}>{done}/{sessions.length} done</Chip>
        <div style={{ flex: 1 }} />
        {done < sessions.length && <RunDot color="var(--brand)" />}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {sessions.map((s) => (
          <div key={s.token} style={{
            display: "flex", alignItems: "center", gap: 10,
            padding: "8px 10px", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8,
          }}>
            <Avatar name={s.firstName || s.name} size={26} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, color: "var(--text-strong)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</div>
              <div style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>{s.department || s.travellerId}</div>
            </div>
            {collectStatusChip(s.status)}
            {s.status !== "collected" && (
              <>
                <button onClick={() => copy(s.token, s.path)} style={miniBtn}>
                  {copied === s.token ? "Copied ✓" : "Copy link"}
                </button>
                <a href={s.path} target="_blank" rel="noreferrer" style={{ ...miniBtn, textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
                  Open ↗
                </a>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

const miniBtn: any = {
  padding: "5px 9px", border: "1px solid var(--border-strong)", borderRadius: 6,
  background: "var(--surface-2)", color: "var(--text-2)", fontSize: 11, cursor: "pointer", whiteSpace: "nowrap",
};

/* ============================================================ */
/* BOOK — Booking cart status                                    */
/* ============================================================ */

const BookingCartView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [surging, setSurging] = useState(false);
  const fmtDate = (iso?: string) =>
    iso ? new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "—";
  const subtotal = (trip.bookings ?? []).reduce((s: number, b: any) => s + (b.amountZar ?? 0), 0);
  const vat = Math.round(subtotal * 0.13);
  const corpDiscount = Math.round(subtotal * 0.058);
  const grandTotal = subtotal + vat - corpDiscount;
  const approvedCap = trip.approvedCapZar ?? subtotal;

  const flightLegs = (trip.bookings ?? []).filter((b: any) => b.kind === "flight");
  const hotelLegs = (trip.bookings ?? []).filter((b: any) => b.kind === "hotel");
  const groundLegs = (trip.bookings ?? []).filter((b: any) => b.kind === "ground");
  const otherLegs = (trip.bookings ?? []).filter((b: any) => !["flight", "hotel", "ground"].includes(b.kind));

  const simulatePriceSurge = async () => {
    if (surging) return;
    const flight = trip.bookings?.find((b: any) => b.kind === "flight");
    if (!flight) return;
    setSurging(true);
    try {
      const newAmount = Math.round(flight.amountZar * 1.3);
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "flight",
          booking: {
            vendor: flight.vendor,
            reference: flight.reference,
            amountZar: newAmount,
            vatZar: Math.round(newAmount * 0.13),
            metadata: { ...(flight.metadata ?? {}), surge: true },
          },
        }),
      });
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
    } finally {
      setSurging(false);
    }
  };

  const LegCard = ({ b, icon, title, lines, status }: any) => (
    <div style={{
      padding: 14, marginBottom: 10,
      background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10,
      display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 14, alignItems: "center",
    }}>
      <div style={{
        width: 36, height: 36, borderRadius: 8,
        background: "var(--surface-2)",
        display: "grid", placeItems: "center",
      }}>
        <Icon name={icon} size={16} color="var(--brand)"/>
      </div>
      <div>
        <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap"}}>
          <span style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)"}}>{title}</span>
          {b.reference && (
            <span className="mono" style={{
              fontSize: 10, color: "var(--text-3)",
              background: "var(--surface-2)", padding: "1px 6px", borderRadius: 3,
            }}>
              {b.reference}
            </span>
          )}
          {b.metadata?.surge && <Chip tone="rose">price surged +30%</Chip>}
        </div>
        <div style={{display: "flex", gap: 12, flexWrap: "wrap", fontSize: 11, color: "var(--text-3)"}}>
          {lines.map((l: string, i: number) => <span key={i}>{l}</span>)}
        </div>
      </div>
      <div style={{textAlign: "right"}}>
        <Chip tone={status === "confirmed" ? "savanna" : status === "held" ? "brand" : undefined} dot={status === "held"}>
          {status ?? "draft"}
        </Chip>
        <div className="mono tnum" style={{fontSize: 14, color: "var(--text-strong)", marginTop: 6}}>
          <Rand amount={b.amountZar}/>
        </div>
      </div>
    </div>
  );

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20, marginBottom: 16}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <Icon name="bookmark" size={16} color="var(--brand)"/>
          <div className="section-label">Order summary — Book stage</div>
          <div style={{flex: 1}}/>
          <Chip tone="brand" dot>holding inventory</Chip>
        </div>

        {/* Route + dates banner */}
        <div style={{
          padding: 14, marginBottom: 16,
          background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10,
          display: "grid", gridTemplateColumns: "1fr auto 1fr auto", gap: 14, alignItems: "center",
        }}>
          <div>
            <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>From</div>
            <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)", marginTop: 4}}>{trip.origin || "—"}</div>
            <div style={{fontSize: 11, color: "var(--text-3)"}}>{fmtDate(trip.startDate)}</div>
          </div>
          <Icon name="arrow" size={16} color="var(--text-3)"/>
          <div>
            <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>To</div>
            <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)", marginTop: 4}}>{trip.destination || "—"}</div>
            <div style={{fontSize: 11, color: "var(--text-3)"}}>{fmtDate(trip.endDate)}</div>
          </div>
          <div style={{textAlign: "right"}}>
            <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>Travellers</div>
            <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)", marginTop: 4}}>{trip.travellerIds?.length ?? 1}</div>
            <div style={{fontSize: 11, color: "var(--text-3)"}}>{trip.costCentreId}</div>
          </div>
        </div>

        {/* Legs */}
        {flightLegs.length > 0 && (
          <>
            <div className="section-label" style={{marginBottom: 8}}>Flights · {flightLegs.length}</div>
            {flightLegs.map((b: any, i: number) => (
              <LegCard
                key={`f${i}`}
                b={b}
                icon="plane2"
                title={b.vendor}
                status={b.status}
                lines={[
                  `${b.metadata?.from ?? "—"} → ${b.metadata?.to ?? "—"}`,
                  b.metadata?.depTime ? `dep ${b.metadata.depTime}` : null,
                  b.metadata?.class ? `cabin ${b.metadata.class}` : null,
                  b.metadata?.bee ? `BEE L${b.metadata.bee}` : null,
                ].filter(Boolean)}
              />
            ))}
          </>
        )}
        {hotelLegs.length > 0 && (
          <>
            <div className="section-label" style={{marginTop: 14, marginBottom: 8}}>Hotels · {hotelLegs.length}</div>
            {hotelLegs.map((b: any, i: number) => (
              <LegCard
                key={`h${i}`}
                b={b}
                icon="hotel"
                title={b.vendor}
                status={b.status}
                lines={[
                  b.metadata?.area ? `${b.metadata.area}` : null,
                  b.metadata?.rooms ? `${b.metadata.rooms} room${b.metadata.rooms > 1 ? "s" : ""}` : null,
                  b.metadata?.nights ? `${b.metadata.nights} night${b.metadata.nights > 1 ? "s" : ""}` : null,
                  b.metadata?.rating ? `★ ${b.metadata.rating}` : null,
                ].filter(Boolean)}
              />
            ))}
          </>
        )}
        {groundLegs.length > 0 && (
          <>
            <div className="section-label" style={{marginTop: 14, marginBottom: 8}}>Ground · {groundLegs.length}</div>
            {groundLegs.map((b: any, i: number) => (
              <LegCard
                key={`g${i}`}
                b={b}
                icon="car"
                title={b.vendor}
                status={b.status}
                lines={[
                  b.metadata?.transfers ? `${b.metadata.transfers} transfer${b.metadata.transfers > 1 ? "s" : ""}` : null,
                ].filter(Boolean)}
              />
            ))}
          </>
        )}
        {otherLegs.length > 0 && otherLegs.map((b: any, i: number) => (
          <LegCard key={`o${i}`} b={b} icon="file" title={`${b.vendor} · ${b.kind}`} status={b.status} lines={[]}/>
        ))}

        {(trip.bookings ?? []).length === 0 && (
          <div style={{padding: 24, textAlign: "center", color: "var(--text-3)", fontSize: 12}}>
            No inventory held yet — return to Search.
          </div>
        )}

        {/* Travellers / group info collection */}
        {(trip.travellerIds?.length ?? 0) > 0 && (() => {
          const tList: any[] = trip.travellers ?? trip.travellerIds.map((id: string) => ({ id, firstName: id, lastName: "", hasPassport: false }));
          const isGroup = tList.length > 1;
          const onFile = tList.filter((t) => t.hasPassport).length;
          return (
            <>
              <div style={{display: "flex", alignItems: "center", gap: 10, marginTop: 18, marginBottom: 8}}>
                <div className="section-label">
                  {isGroup ? `Group · ${tList.length} travellers` : "Traveller"}
                </div>
                {isGroup && (
                  <Chip tone={onFile === tList.length ? "savanna" : "rose"}>
                    {onFile}/{tList.length} passport on file
                  </Chip>
                )}
              </div>
              <div style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
                gap: 8,
              }}>
                {tList.map((t: any) => (
                  <div key={t.id} style={{
                    display: "flex", alignItems: "center", gap: 10,
                    padding: "8px 12px",
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)", borderRadius: 10,
                    fontSize: 12,
                  }}>
                    <Avatar name={t.firstName || t.id} size={28}/>
                    <div style={{flex: 1, minWidth: 0}}>
                      <div style={{color: "var(--text-strong)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>
                        {t.firstName || t.id} {t.lastName ?? ""}
                      </div>
                      <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>
                        {t.id}{t.department ? ` · ${t.department}` : ""}
                      </div>
                    </div>
                    {t.hasPassport
                      ? <Chip tone="savanna">passport</Chip>
                      : <Chip tone="rose">QR pending</Chip>}
                  </div>
                ))}
              </div>
              {onFile < tList.length && <CollectPanel trip={trip} />}
            </>
          );
        })()}

        {/* Totals breakdown */}
        <div style={{marginTop: 18, padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>Subtotal</span>
            <span className="mono tnum" style={{color: "var(--text-2)"}}><Rand amount={subtotal}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>VAT 15% (recoverable)</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>+ <Rand amount={vat}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 10}}>
            <span style={{color: "var(--text-3)"}}>Corporate discount</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>− <Rand amount={corpDiscount}/></span>
          </div>
          <div style={{borderTop: "1px solid var(--border)", paddingTop: 10, display: "flex", justifyContent: "space-between", alignItems: "baseline"}}>
            <span style={{fontSize: 13, fontWeight: 600, color: "var(--text-strong)"}}>Charge total</span>
            <span className="mono tnum" style={{fontSize: 22, fontWeight: 600, color: "var(--text-strong)"}}>
              <Rand amount={grandTotal}/>
            </span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--text-mute)", marginTop: 6, fontFamily: "var(--font-mono)"}}>
            <span>vs approved cap</span>
            <span style={{color: grandTotal > approvedCap * 1.05 ? "var(--rose)" : "var(--savanna)"}}>
              <Rand amount={approvedCap}/>
            </span>
          </div>
        </div>

        {/* Demo affordance */}
        <div style={{
          marginTop: 14, padding: 12,
          background: "var(--surface-2)",
          border: "1px dashed var(--border-strong)",
          borderRadius: 8,
          display: "flex", alignItems: "center", gap: 10,
        }}>
          <Icon name="zap" size={14} color="var(--rose)"/>
          <div style={{flex: 1, fontSize: 11, color: "var(--text-3)"}}>
            <strong style={{color: "var(--text-strong)"}}>Demo:</strong> simulate a 30% price surge to trigger the dynamic re-approval flow.
          </div>
          <button
            data-testid="simulate-surge"
            className="btn btn--secondary"
            style={{fontSize: 12, color: "var(--rose)"}}
            disabled={surging || !trip.bookings?.some((b: any) => b.kind === "flight")}
            onClick={simulatePriceSurge}
          >
            <Icon name="zap" size={11}/> {surging ? "Surging…" : "Simulate +30% surge"}
          </button>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
    </div>
  );
};

/* ============================================================ */
/* PAY — Payment confirmation                                    */
/* ============================================================ */

const PaymentCardView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const subtotal = (trip.bookings ?? []).reduce((s: number, b: any) => s + (b.amountZar ?? 0), 0);
  const vat = Math.round(subtotal * 0.13);
  const corpDiscount = Math.round(subtotal * 0.058);
  const grandTotal = subtotal + vat - corpDiscount;
  const approved = trip.approvedCapZar ?? subtotal;
  const delta = grandTotal - approved;
  const overTolerance = approved > 0 && delta / approved > 0.05;
  const settled = trip.paymentRecord;
  const { demoDay } = useBusinessCalendar();
  const fmtDate = (iso?: string) =>
    iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20, marginBottom: 16}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <Icon name="wallet" size={16} color={settled ? "var(--savanna)" : "var(--brand)"}/>
          <div className="section-label">{settled ? "Receipt" : "Payment authorisation"} — Pay stage</div>
          <SimulatedBadge detail="Simulated payment: no card is charged."/>
          <div style={{flex: 1}}/>
          {settled ? (
            <Chip tone="savanna" dot>settled</Chip>
          ) : overTolerance ? (
            <Chip tone="rose" dot>charge blocked</Chip>
          ) : (
            <Chip tone="brand" dot>ready to charge</Chip>
          )}
        </div>

        {/* Status banner */}
        {settled ? (
          <div style={{
            padding: 14, background: "var(--savanna-tint)",
            border: "1px solid var(--savanna)", borderRadius: 10, marginBottom: 16,
            display: "flex", gap: 12, alignItems: "center",
          }}>
            <Icon name="check" size={20} color="var(--savanna)"/>
            <div style={{flex: 1}}>
              <div style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)"}}>
                Charged <Rand amount={settled.chargedZar}/> to •••• {settled.cardLast4}
              </div>
              <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>
                Reference <span className="mono">{settled.reference}</span> · settled {demoDay ? new Date(`${demoDay}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : fmtDate(settled.settledAt)}
              </div>
            </div>
          </div>
        ) : overTolerance ? (
          <div style={{
            padding: 14, background: "var(--rose-tint)",
            border: "1px solid var(--rose)", borderRadius: 10, marginBottom: 16,
            display: "flex", gap: 10, alignItems: "flex-start",
          }}>
            <Icon name="alert" size={16} color="var(--rose)" style={{marginTop: 2}}/>
            <div style={{flex: 1, fontSize: 13, color: "var(--text-strong)"}}>
              Total exceeds approved cap by more than 5%. Charge blocked — re-approval required before the card can be debited.
            </div>
          </div>
        ) : (
          <div style={{
            padding: 14, background: "var(--brand-tint)",
            border: "1px solid var(--brand-border)", borderRadius: 10, marginBottom: 16,
            display: "flex", gap: 10, alignItems: "flex-start",
          }}>
            <Icon name="lock" size={16} color="var(--brand)" style={{marginTop: 2}}/>
            <div style={{flex: 1, fontSize: 13, color: "var(--text-2)"}}>
              Within approved tolerance. Ready to charge the corporate card (•••• 4242) and confirm all held inventory.
            </div>
          </div>
        )}

        {/* Method + recipient */}
        <div style={{
          display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12,
          marginBottom: 16,
        }}>
          <div style={{padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
            <div className="section-label" style={{marginBottom: 6}}>Payment method</div>
            <div style={{display: "flex", alignItems: "center", gap: 10}}>
              <div style={{
                width: 36, height: 24, borderRadius: 4,
                background: "linear-gradient(135deg, #1E4F9E, #0067B8)",
                display: "grid", placeItems: "center",
              }}>
                <Icon name="wallet" size={11} color="#fff"/>
              </div>
              <div>
                <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>Corporate Visa •••• {settled?.cardLast4 ?? "4242"}</div>
                <div style={{fontSize: 10, color: "var(--text-3)"}}>Issued to {trip.costCentreId}</div>
              </div>
            </div>
          </div>
          <div style={{padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
            <div className="section-label" style={{marginBottom: 6}}>Billed to</div>
            <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{trip.costCentreId}</div>
            <div style={{fontSize: 10, color: "var(--text-3)", marginTop: 2}}>{trip.orgId} · auto-coded to GL</div>
          </div>
        </div>

        {/* What's being charged */}
        <div className="section-label" style={{marginBottom: 8}}>What&apos;s being charged</div>
        <div style={{border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden", marginBottom: 14}}>
          {(trip.bookings ?? []).map((b: any, i: number) => (
            <div key={i} style={{
              padding: "10px 14px",
              display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, alignItems: "center",
              borderTop: i > 0 ? "1px solid var(--divider)" : "none",
              fontSize: 12,
            }}>
              <Icon name={b.kind === "flight" ? "plane2" : b.kind === "hotel" ? "hotel" : b.kind === "ground" ? "car" : "file"} size={13} color="var(--text-3)"/>
              <div>
                <div style={{color: "var(--text-strong)"}}>{b.vendor}{b.reference ? <span className="mono" style={{marginLeft: 6, fontSize: 10, color: "var(--text-3)"}}>{b.reference}</span> : null}</div>
                <div style={{fontSize: 10, color: "var(--text-3)"}}>{b.kind}</div>
              </div>
              <span className="mono tnum" style={{color: "var(--text-strong)"}}><Rand amount={b.amountZar}/></span>
            </div>
          ))}
          {(trip.bookings ?? []).length === 0 && (
            <div style={{padding: 14, color: "var(--text-3)", fontSize: 12, textAlign: "center"}}>No bookings.</div>
          )}
        </div>

        {/* Charge breakdown */}
        <div style={{padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>Subtotal</span>
            <span className="mono tnum" style={{color: "var(--text-2)"}}><Rand amount={subtotal}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>VAT 15% (recoverable from SARS)</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>+ <Rand amount={vat}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 10}}>
            <span style={{color: "var(--text-3)"}}>Corporate discount</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>− <Rand amount={corpDiscount}/></span>
          </div>
          <div style={{
            borderTop: "1px solid var(--border)", paddingTop: 10,
            display: "flex", justifyContent: "space-between", alignItems: "baseline",
          }}>
            <span style={{fontSize: 13, fontWeight: 600, color: "var(--text-strong)"}}>
              {settled ? "Total charged" : "To be charged"}
            </span>
            <span className="mono tnum" style={{fontSize: 24, fontWeight: 600, color: "var(--text-strong)"}}>
              <Rand amount={settled?.chargedZar ?? grandTotal}/>
            </span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--text-mute)", marginTop: 6, fontFamily: "var(--font-mono)"}}>
            <span>vs approved cap</span>
            <span style={{color: overTolerance ? "var(--rose)" : "var(--savanna)"}}>
              <Rand amount={approved}/>{delta !== 0 ? ` (${delta > 0 ? "+" : "−"}R\u00A0${formatZarNumber(Math.abs(delta))})` : ""}
            </span>
          </div>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
    </div>
  );
};

/* ============================================================ */
/* DISTRIBUTE — Confirmation                                     */
/* ============================================================ */

const DistributionCardView_LEGACY = ({ trip, operations, onAdvance, pending }: ViewProps) => (
  <div>
    <div className="card card-shadow" style={{padding: 20}}>
      <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
        <Icon name="check" size={16} color="var(--savanna)"/>
        <div className="section-label">Trip confirmed — Distribute stage</div>
      </div>

      <div style={{display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 18}}>
        <Field label="Trip" value={trip.id} mono/>
        <Field label="Destination" value={trip.destination}/>
        <Field label="Travellers" value={`${trip.travellerIds?.length ?? 1}`}/>
        <Field label="Total charged" value={<Rand amount={trip.paymentRecord?.chargedZar ?? trip.totalZar}/>} mono/>
      </div>

      <div className="section-label" style={{marginBottom: 8}}>Itinerary recipients</div>
      <div style={{display: "flex", flexDirection: "column", gap: 6}}>
        {(trip.travellerIds ?? []).map((id: string, i: number) => (
          <div key={i} style={{
            padding: "8px 12px",
            background: "var(--surface-2)",
            border: "1px solid var(--border)", borderRadius: 8,
            display: "flex", alignItems: "center", gap: 10,
          }}>
            <Avatar name={id} size={24}/>
            <span style={{flex: 1, fontSize: 12, color: "var(--text-strong)", fontFamily: "var(--font-mono)"}}>{id}</span>
            <Chip tone="savanna">WhatsApp</Chip>
            <Chip tone="savanna">Email</Chip>
            <Chip tone="savanna">Calendar</Chip>
          </div>
        ))}
      </div>
    </div>
    <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
  </div>
);

/* ============================================================ */
/* MATCH — Expense table (real receipts)                         */
/* ============================================================ */

const useReceiptsForTrip = (tripId: string) => {
  const [receipts, setReceipts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let dead = false;
    if (version === 0) setLoading(true);
    fetch(`/api/expenses?tripId=${tripId}`)
      .then((r) => r.json())
      .then((j) => !dead && setReceipts((j.receipts ?? []).filter((r: any) => r.tripId === tripId)))
      .catch(() => !dead && setReceipts([]))
      .finally(() => !dead && setLoading(false));
    return () => { dead = true; };
  }, [tripId, version]);
  return { receipts, loading, reload: () => setVersion((n) => n + 1) };
};

/** After a receipt is added, changed or removed: reload the list and the trip total. */
const refreshClaim = async (tripId: string, reload: () => void) => {
  reload();
  try {
    const r = await fetch(`/api/trips/${encodeURIComponent(tripId)}`);
    if (r.ok) {
      const fresh = await r.json();
      window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: fresh.trip ?? fresh }));
    }
  } catch { /* the list is already reloading; the total follows on the next poll */ }
};

/** Why a receipt needs a check, in the claimant's words (lib/expenses/rules ids). */
const CLAIMANT_WHY: Record<string, (r: any) => string> = {
  "daily-limit": () => "It is above the daily limit for this kind of expense; say what it was for.",
  "booking-mismatch": () => "It differs from what was booked; finance may ask why.",
  "foreign-currency": () => "It was paid in another currency; finance checks the rand amount.",
  duplicate: () => "It looks like another receipt on this claim (same supplier, amount and day).",
  "late-submission": () => "It was added some time after the trip; finance may ask why.",
  "per-diem-meals": () => "It is a meal on a day you also claim a daily allowance.",
  "missing-receipt": () => "No receipt document is attached yet; add it to the receipt.",
  "tax-invoice": () => "The tax invoice details are incomplete, so the VAT may not be claimable.",
  "personal-keyword": () => "It may be a personal expense; say what it was for.",
  "weekend-holiday": (r) => `${fmtDay(r.date, { weekday: true }) || "The day"} is a weekend or public holiday; say why it was for work.`,
  unmatched: () => "No booking or card payment matches it; finance may ask about it.",
};

/** A receipt's status in words; a flagged one says why (U14). Finance reads the rule's own message. */
const receiptStatus = (r: any, claimant = false): { short: string; why: string | null } => {
  if (r.status === "matched") return { short: "Matched", why: null };
  if (r.status === "auto") return { short: "Checked", why: null };
  const hit = r.review?.hits?.[0];
  const words = hit && claimant ? CLAIMANT_WHY[hit.ruleId]?.(r) : null;
  return { short: "Needs a check", why: words ?? (hit ? (hit.message || hit.title) : r.receiptAttached === false ? "No receipt is attached yet." : "No booking or card payment matches this amount; finance may ask about it.") };
};

const ExpenseTableView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const { receipts, loading, reload } = useReceiptsForTrip(trip.id);
  const { sessionRequired, user } = useAuth();
  const claimant = sessionRequired && user?.role !== "finance" && user?.role !== "admin";
  const [editing, setEditing] = useState(null);
  const [closed, setClosed] = useState(null);
  const changed = () => refreshClaim(trip.id, reload);
  const rowClosed = (code, message) => { setClosed({ code, message }); setEditing(null); changed(); };
  const totalSpend = receipts.reduce((s, r) => s + (r.amountZar ?? 0), 0);
  const totalVat = receipts.reduce((s, r) => s + (r.vatZar ?? 0), 0);
  const flaggedCount = receipts.filter((r) => r.status === "flag").length;

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <div className="section-label">{claimant ? "Your receipts" : "Receipts — expense matching"}</div>
          <Chip>{receipts.length} {receipts.length === 1 ? "receipt" : "receipts"}</Chip>
          {flaggedCount > 0 && <Chip tone="amber">{flaggedCount} {claimant ? (flaggedCount === 1 ? "needs a check" : "need a check") : "flagged"}</Chip>}
          <div style={{flex: 1}}/>
          <span className="mono tnum" style={{fontSize: 13, color: "var(--text-strong)"}}>
            <Rand amount={totalSpend}/>
          </span>
        </div>

        {loading && (
          <div style={{padding: 14, color: "var(--text-3)"}}>
            <RunDot/> Loading receipts…
          </div>
        )}

        {!loading && receipts.length === 0 && (
          <div style={{padding: 14, color: "var(--text-3)", fontSize: 12}}>
            No receipts attached to this trip.
          </div>
        )}

        {!loading && receipts.length > 0 && (
          <div style={{
            border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden",
          }}>
            <div style={{
              display: "grid", gridTemplateColumns: "minmax(0, 2fr) 90px 80px 100px 116px",
              padding: "8px 12px", background: "var(--surface-2)",
              fontSize: 10, color: "var(--text-3)",
              textTransform: "uppercase", letterSpacing: "0.06em",
              fontFamily: "var(--font-mono)",
            }}>
              <span>Vendor</span><span>Date</span><span style={{textAlign: "right"}}>VAT</span>
              <span style={{textAlign: "right"}}>Amount</span>
              <span style={{textAlign: "center"}}>Status</span>
            </div>
            {receipts.map((r, i) => {
              const tone = r.status === "flag" ? "amber" : r.status === "auto" ? "brand" : "savanna";
              const status = receiptStatus(r, claimant);
              return (
                <div key={i} style={{
                  display: "grid", gridTemplateColumns: "minmax(0, 2fr) 90px 80px 100px 116px",
                  padding: "10px 12px", alignItems: "center",
                  borderTop: "1px solid var(--divider)",
                  fontSize: 12,
                  background: r.status === "flag" ? "var(--amber-tint)" : "transparent",
                }}>
                  <div>
                    <div style={{color: "var(--text-strong)"}}>{r.vendor}</div>
                    <div style={{fontSize: 10, color: "var(--text-3)"}}>
                      {CATEGORY_LABELS[r.category] ?? r.category}
                      <ReceiptRowExtras trip={trip} receipt={r} onEdit={setEditing} onChanged={changed} onClosed={rowClosed}/>
                    </div>
                    {status.why && <div className="receipt-why" data-testid="receipt-why">{status.why}</div>}
                  </div>
                  <span style={{fontSize: 11, color: "var(--text-3)"}}>{fmtDay(r.date) || r.date}</span>
                  <span className="mono tnum" style={{fontSize: 11, color: "var(--text-3)", textAlign: "right"}}>
                    {r.vatZar > 0 ? <Rand amount={r.vatZar}/> : "—"}
                  </span>
                  <span className="mono tnum" style={{textAlign: "right", color: "var(--text-strong)"}}>
                    {r.amountZar > 0 ? <Rand amount={r.amountZar}/> : "incl."}
                  </span>
                  <div style={{display: "flex", justifyContent: "center"}}>
                    <Chip tone={tone} dot={r.status === "flag"}>{status.short}</Chip>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <ReceiptEntryPanel trip={trip} editing={editing} onEdit={setEditing} onChanged={changed} closed={closed} setClosed={setClosed}/>

        <div style={{
          marginTop: 14, padding: "10px 12px",
          background: "var(--surface-2)", borderRadius: 8,
          display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 14,
        }}>
          <Field label="Total spend" value={<Rand amount={totalSpend}/>} mono/>
          <Field label="VAT (potential)" value={<Rand amount={totalVat}/>} mono/>
          <Field label={claimant ? "Need a check" : "Flagged"} value={`${flaggedCount}`}/>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={claimant ? operations.map((op) => op.key === "review-flags" ? { ...op, label: "Submit claim to finance" } : op) : operations} onAdvance={onAdvance} pending={pending}
        hint={claimant ? "Next you answer any questions about your receipts, then submit the claim to finance." : undefined}/>
    </div>
  );
};

/* ============================================================ */
/* RESOLVE — Loop over all flagged receipts                      */
/* ============================================================ */

/** A receipt finance is checking, as its claimant sees it: why, and an answer box once finance has asked. */
function ClaimantFlag({ receipt: r, onSent }: { receipt: any; onSent: () => void }) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const request = r.review?.state === "awaiting-employee" ? r.review?.infoRequest : null;
  const ask = r.employeeAsk?.primary;
  const send = async () => {
    if (!text.trim()) { setMessage("Write your answer for finance."); return; }
    setBusy(true); setMessage(null);
    try {
      const form = new FormData();
      form.append("data", JSON.stringify({ receiptId: r.id, message: text.trim() }));
      if (file) form.append("file", file);
      await apiJson("/api/expenses/respond", file
        ? { method: "POST", body: form }
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ receiptId: r.id, message: text.trim() }) });
      setText(""); setFile(null);
      onSent();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Your answer could not be sent.");
    } finally { setBusy(false); }
  };
  return (
    <div data-testid="claimant-flag" style={{padding: 14, marginBottom: 12, background: "var(--surface-2, transparent)", border: `1px solid ${request ? "var(--rose)" : "var(--divider)"}`, borderRadius: 10}}>
      <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap"}}>
        <Icon name="receipt" size={14}/>
        <span style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{r.vendor}</span>
        <Chip>{CATEGORY_LABELS[r.category] ?? r.category}</Chip>
        <Chip tone={request ? "rose" : undefined}>{request ? "Finance asked you a question" : "Being checked by finance"}</Chip>
        <div style={{flex: 1}}/>
        <span className="mono tnum" style={{fontSize: 14, color: "var(--text-strong)"}}><Rand amount={r.amountZar}/></span>
      </div>
      <div style={{fontSize: 12, color: "var(--text-3)"}}>
        {fmtDay(r.date) || r.date}{ask ? ` · ${ask.reason}` : ""}
      </div>
      {request ? (
        <div style={{marginTop: 10}}>
          <div style={{fontSize: 13, color: "var(--text-strong)", marginBottom: 8}}>Finance asks: “{request.message}”</div>
          <label className="review-label" htmlFor={`claimant-answer-${r.id}`}>Your answer</label>
          <textarea id={`claimant-answer-${r.id}`} className="input" rows={2} maxLength={2000} value={text} onChange={(e) => { setText(e.target.value); setMessage(null); }} placeholder="Explain the expense, or say what you have attached."/>
          <div style={{display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 8}}>
            <input type="file" accept="application/pdf,image/jpeg,image/png" aria-label={`Attach a document for ${r.vendor}`} onChange={(e) => setFile(e.target.files?.[0] ?? null)}/>
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void send()}><Icon name="arrow" size={12}/> Send answer</button>
          </div>
          {message && <div className="field-error" role="alert">{message}</div>}
        </div>
      ) : (
        r.review?.infoRequest?.response
          ? <div style={{fontSize: 12, color: "var(--text-2)", marginTop: 8}}>You answered: “{r.review.infoRequest.response.message}”. Finance is looking at it.</div>
          : null
      )}
    </div>
  );
}

const ReceiptResolveView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const { receipts, loading, reload } = useReceiptsForTrip(trip.id);
  const [entryClosed, setEntryClosed] = useState(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [resolved, setResolved] = useState<Record<string, "business" | "personal">>({});
  const [resolveError, setResolveError] = useState<string | null>(null);

  const flagged = receipts.filter((r) => r.status === "flag" && !resolved[r.id]);
  const allResolved = !loading && flagged.length === 0;
  const { sessionRequired: signedIn, user: me } = useAuth();
  const claimant = signedIn && ((me?.role !== "finance" && me?.role !== "admin") || trip.ownerId === me?.id);

  const resolveOne = async (receiptId: string, decision: "business" | "personal") => {
    setResolving(receiptId);
    setResolveError(null);
    try {
      await apiJson("/api/expenses/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ receiptId, decision }),
      });
      setResolved((prev) => ({ ...prev, [receiptId]: decision }));
      const updated = await apiJson(`/api/trips/${trip.id}`);
      window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: updated.trip }));
    } catch (error) {
      setResolveError(error instanceof Error ? error.message : "Could not save this decision. Please try again.");
    } finally {
      setResolving(null);
    }
  };

  if (loading) {
    return (
      <div className="card card-shadow" style={{padding: 20}}>
        <RunDot/> Loading flagged receipts…
      </div>
    );
  }

  // With sign-in only finance decides a flagged receipt. The claimant sees what
  // finance is checking and answers when finance has asked.
  if (claimant) {
    return (
      <div data-testid="claim-with-finance">
        <div className="card card-shadow" style={{padding: 20}}>
          <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 10}}>
            <Icon name="check" size={16} color="var(--savanna)"/>
            <div className="section-label">Submitted to finance</div>
          </div>
          <p style={{fontSize: 13, color: "var(--text-2)", margin: "0 0 14px"}}>
            {flagged.length === 0
              ? "Finance has no questions on this claim."
              : `Finance is checking ${flagged.length} receipt${flagged.length === 1 ? "" : "s"}. You do not need to do anything unless finance asks you a question; you are told when it is decided.`}
          </p>
          {flagged.map((r) => <ClaimantFlag key={r.id} receipt={r} onSent={() => refreshClaim(trip.id, reload)}/>)}
        </div>
        <div className="card" style={{padding: "4px 20px 14px", marginTop: 12}}>
          <ReceiptEntryPanel trip={trip} editing={null} onEdit={() => {}} onChanged={() => refreshClaim(trip.id, reload)} closed={entryClosed} setClosed={setEntryClosed}/>
        </div>
        {allResolved && <OperationsFooter trip={trip} operations={operations.filter((op) => op.key === "flag-business").map((op) => ({...op, label: "Finish"}))} onAdvance={onAdvance} pending={pending}/>}
      </div>
    );
  }

  return (
    <div>
      {resolveError && <div role="alert" style={{padding: 12, marginBottom: 12, color: "var(--rose)"}}>{resolveError}</div>}
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <Icon name="alert" size={16} color={flagged.length > 0 ? "var(--rose)" : "var(--savanna)"}/>
          <div className="section-label">
            {flagged.length > 0
              ? `${flagged.length} receipt${flagged.length === 1 ? " needs" : "s need"} your decision`
              : "All flagged receipts resolved"}
          </div>
        </div>

        {flagged.length === 0 && Object.keys(resolved).length === 0 && (
          <div style={{padding: 14, color: "var(--text-3)", fontSize: 12}}>
            No flagged receipts on this trip.
          </div>
        )}

        {flagged.map((r) => (
          <div key={r.id} style={{
            padding: 14, marginBottom: 12,
            background: "var(--rose-tint)", border: "1px solid var(--rose)",
            borderRadius: 10,
          }}>
            <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap"}}>
              <Icon name="receipt" size={14} color="var(--rose)"/>
              <span style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{r.vendor}</span>
              <Chip tone="rose">{CATEGORY_LABELS[r.category] ?? r.category}</Chip>
              <div style={{flex: 1}}/>
              <span className="mono tnum" style={{fontSize: 14, color: "var(--text-strong)"}}>
                <Rand amount={r.amountZar}/>
              </span>
            </div>
            <div style={{fontSize: 11, color: "var(--text-3)", marginBottom: 12}}>
              {fmtDay(r.date) || r.date} · VAT <Rand amount={r.vatZar}/> · {receiptStatus(r, claimant).why ?? "No booking or card payment matches it"}
            </div>
            <div style={{fontSize: 12, color: "var(--text-2)", marginBottom: 10}}>Was this a business expense?</div>
            <div style={{display: "flex", gap: 8, flexWrap: "wrap"}}>
              <button
                className="btn btn--secondary"
                style={{fontSize: 12}}
                disabled={Boolean(resolving) || pending}
                onClick={() => resolveOne(r.id, "business")}
              >
                <Icon name="check" size={12}/> Business
              </button>
              <button
                className="btn btn--secondary"
                style={{fontSize: 12}}
                disabled={Boolean(resolving) || pending}
                onClick={() => resolveOne(r.id, "personal")}
              >
                <Icon name="x" size={12}/> Personal
              </button>
            </div>
          </div>
        ))}

        {Object.entries(resolved).length > 0 && (
          <div style={{marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--divider)"}}>
            <div className="section-label" style={{marginBottom: 8}}>Resolved this session</div>
            <div style={{display: "flex", flexDirection: "column", gap: 6}}>
              {Object.entries(resolved).map(([id, dec]) => {
                const r = receipts.find((x) => x.id === id);
                if (!r) return null;
                return (
                  <div key={id} style={{display: "flex", alignItems: "center", gap: 8, fontSize: 12}}>
                    <Icon name="check" size={11} color="var(--savanna)"/>
                    <span style={{color: "var(--text-strong)"}}>{r.vendor}</span>
                    <span className="mono tnum" style={{color: "var(--text-3)"}}><Rand amount={r.amountZar}/></span>
                    <Chip tone={dec === "business" ? "savanna" : undefined}>{dec}</Chip>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <div className="card" style={{padding: "4px 20px 14px", marginTop: 12}}>
        <ReceiptEntryPanel trip={trip} editing={null} onEdit={() => {}} onChanged={() => refreshClaim(trip.id, reload)} closed={entryClosed} setClosed={setEntryClosed}/>
      </div>
      <OperationsFooter trip={trip} operations={operations.filter((op) => op.key === "flag-business").map((op) => ({...op, label: claimant ? "Submit claim to finance" : "Continue to VAT summary"}))} onAdvance={onAdvance} pending={pending || Boolean(resolving) || !allResolved} hint={allResolved ? (claimant ? "Finance checks the claim next; you can follow it here." : undefined) : claimant ? "Answer the question on each receipt to submit." : "Classify each flagged receipt to continue."}/>
    </div>
  );
};

/* ============================================================ */
/* VAT-BATCH / POST-GL                                           */
/* ============================================================ */

const VatBatchView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let dead = false;
    setData(null);
    setError(null);
    apiJson("/api/expenses")
      .then((result) => !dead && setData(result))
      .catch((e) => !dead && setError(e.message || "Unable to load VAT summary."));
    return () => { dead = true; };
  }, [trip.id, trip.updatedAt, reload]);
  const receipts = (data?.receipts ?? []).filter((r) => r.tripId === trip.id);
  const invoices = (data?.vatInvoices ?? []).filter((v) => v.tripId === trip.id && v.sarsValid);
  const amount = receipts.reduce((total, receipt) => total + receipt.amountZar, 0);
  const vat = invoices.reduce((total, invoice) => total + invoice.vatZar, 0);
  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <div className="section-label">VAT summary — this trip</div>
          <SimulatedBadge detail="Simulated VAT: demonstration rules only. Nothing is filed with SARS."/>
        </div>
        {error ? <div role="alert" style={{color: "var(--rose)", fontSize: 12}}>{error} <button className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}>Retry</button></div> : !data ? <div style={{fontSize: 12, color: "var(--text-3)"}}><RunDot/> Loading receipts and VAT…</div> : <>
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 16, marginBottom: 14}}>
            <Field label="Receipts on this trip" value={receipts.length} mono/>
            <Field label="Recorded receipt total" value={<Rand amount={amount}/>} mono/>
            <Field label="Simulated eligible VAT" value={<Rand amount={vat}/>} mono/>
          </div>
          <div style={{fontSize: 12, color: "var(--text-3)", lineHeight: 1.6}}>
            {invoices.length} eligible demo invoice{invoices.length === 1 ? "" : "s"} from the saved receipts. This summary has not been submitted to SARS.
          </div>
        </>}
      </div>
      <OperationsFooter trip={trip} operations={operations.map((op) => op.key === "post-gl" ? { ...op, label: "Review simulated journal" } : op)} onAdvance={onAdvance} pending={pending || !data}/>
    </div>
  );
};

const PostGlView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let dead = false;
    setData(null);
    setError(null);
    apiJson("/api/expenses")
      .then((result) => !dead && setData(result))
      .catch((e) => !dead && setError(e.message || "Unable to load journal summary."));
    return () => { dead = true; };
  }, [trip.id, trip.updatedAt, reload]);
  const ledgerCall = (trip.stageOutputs ?? []).flatMap((output) => output.toolCalls ?? []).find((call) => call.fn === "post_to_ledger" && call.ok && call.result?.journalEntry);
  const posted = trip.stage === "done" || Boolean(ledgerCall);
  const receipts = (data?.receipts ?? []).filter((r) => r.tripId === trip.id);
  const invoices = (data?.vatInvoices ?? []).filter((v) => v.tripId === trip.id && v.sarsValid);
  const amount = receipts.reduce((total, receipt) => total + receipt.amountZar, 0);
  const vat = invoices.reduce((total, invoice) => total + invoice.vatZar, 0);
  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <Icon name={posted ? "check" : "file"} size={16} color={posted ? "var(--savanna)" : "var(--brand)"}/>
          <div className="section-label">{posted ? "Simulated journal posted" : "Simulated journal — pending posting"}</div>
          <SimulatedBadge detail="Simulated journal entry: nothing is posted to an external ledger."/>
          <Chip tone={posted ? "savanna" : "amber"}>{posted ? "Posted" : "Pending"}</Chip>
        </div>
        {error ? <div role="alert" style={{color: "var(--rose)", fontSize: 12}}>{error} <button className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}>Retry</button></div> : !data ? <div style={{fontSize: 12, color: "var(--text-3)"}}><RunDot/> Loading journal summary…</div> : <>
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 16, marginBottom: 14}}>
            <Field label="Recorded receipt total" value={<Rand amount={amount}/>} mono/>
            <Field label="Simulated eligible VAT" value={<Rand amount={vat}/>} mono/>
            <Field label="Journal reference" value={ledgerCall?.result?.journalEntry || (posted ? "Demo completion recorded" : "Not posted")} mono/>
          </div>
          <div style={{padding: 12, background: "var(--surface-2)", borderRadius: 8, fontSize: 12, color: "var(--text-2)", lineHeight: 1.6}}>
            {posted ? "The simulated posting is recorded for this trip." : "Review this trip's receipt and VAT totals, then confirm the simulated posting."} {trip.stage === "done" ? "Reconciliation is complete." : "Reconciliation remains open until you finish."} No external ledger or SARS submission is made.
          </div>
        </>}
      </div>
      <OperationsFooter trip={trip} operations={operations.map((op) => op.key === "finish-expense" ? { ...op, label: posted ? "Finish reconciliation" : "Post simulated journal & finish" } : op)} onAdvance={onAdvance} pending={pending || !data}/>
    </div>
  );
};

/* ============================================================ */
/* Registry                                                      */
/* ============================================================ */

export const STAGE_VIEWS = {
  "trip-brief": TripBriefView,
  "approval-card": ApprovalCardView,
  "booking-search": BookingSearchView,
  "booking-cart": BookingCartView,
  "payment-card": PaymentCardView,
  "distribution-card": TripItinerary,
  "expense-table": ExpenseTableView,
  "receipt-resolve": ReceiptResolveView,
  "vat-batch-card": VatBatchView,
  "post-gl-card": PostGlView,
} as const;
