"use client";

/**
 * Travel-policy results as the traveller and the approver see them: an
 * outcome chip per option or cart, one line per rule, and how long a quote
 * is still valid. Shapes follow lib/policy/rules.ts (PolicyEvaluation) as the
 * search results (`offer.policy`) and the evaluate_policy tool return them.
 */

import { useEffect, useState } from "react";
import type { BookingLeg } from "@/lib/db/schema";
import { Chip, Icon, Rand } from "./atoms";
import { useDemoConfig } from "./demo-context";
import { CITIES } from "@/lib/agents/inventory-gen";

export type PolicyOutcome = "within" | "over" | "approval-required";
export type PolicyRuleResult = { ruleId: string; outcome: PolicyOutcome; overByZar: number | null; message: string; itemIndex?: number };
export type PolicyEvaluation = { outcome: PolicyOutcome; results: PolicyRuleResult[]; projectedTotalZar?: number };

/** The trip's policy fields the server stores (lib/policy/justification.ts). */
export type PolicyJustification = { text: string; submittedBy: string; at: string; submittedAt?: string; outcome: PolicyOutcome; ruleIds: string[]; round: number };

/** Short names for the rule ids in lib/policy/rules.ts. */
export const RULE_NAMES: Record<string, string> = {
  "R01-budget": "Cost-centre budget",
  "R02-tier-cap": "Trip limit for the traveller's tier",
  "R03-class": "Cabin class",
  "R04-bee": "Preferred suppliers (B-BBEE)",
  "R06-hotel-band": "Hotel rate band",
};
export const ruleName = (id: string) => RULE_NAMES[id] ?? id;

/** Minimum reason length the server accepts (MIN_JUSTIFICATION_CHARS). */
export const MIN_REASON_CHARS = 10;

const largestOverBy = (results: PolicyRuleResult[]) =>
  results.reduce((max, r) => (r.outcome === "over" && typeof r.overByZar === "number" && r.overByZar > max ? r.overByZar : max), 0);

/** One chip for an option or a cart: In policy / Over by R x / Needs approval. */
export function PolicyChip({ policy }: { policy: PolicyEvaluation | null | undefined }) {
  if (!policy) return null;
  if (policy.outcome === "within") return <Chip tone="savanna" dot>In policy</Chip>;
  if (policy.outcome === "over") {
    const by = largestOverBy(policy.results);
    return <Chip tone="rose" dot>{by > 0 ? <>Over by <Rand amount={by}/></> : "Over policy"}</Chip>;
  }
  return <Chip tone="amber" dot>Needs approval</Chip>;
}

const outcomeChip = (r: PolicyRuleResult) =>
  r.outcome === "within" ? <Chip tone="savanna">Within</Chip>
    : r.outcome === "over" ? <Chip tone="rose">{typeof r.overByZar === "number" && r.overByZar > 0 ? <>Over by <Rand amount={r.overByZar}/></> : "Over"}</Chip>
      : <Chip tone="amber">Needs approval</Chip>;

/**
 * Per-rule lines. `onlyExceptions` hides rules that are within policy (used
 * on option cards, where space is short).
 */
/** "Flight · FlySafair" for a cart leg, used to say which item a rule is about (U11). */
export function legName(leg: { kind?: string; vendor?: string; metadata?: Record<string, unknown> } | undefined): string | null {
  if (!leg) return null;
  const kind = leg.kind === "flight" ? "Flight" : leg.kind === "hotel" ? "Hotel" : leg.kind === "car" ? "Car" : leg.kind === "ground" ? "Transfer" : "Item";
  return `${kind} · ${leg.vendor ?? ""}`.trim();
}

export function PolicyResults({ results, onlyExceptions = false, label, items }: { results: PolicyRuleResult[]; onlyExceptions?: boolean; label?: string; items?: Array<string | null> }) {
  const shown = onlyExceptions ? results.filter((r) => r.outcome !== "within") : results;
  if (!shown.length) return null;
  // Exceptions first, then the rules that passed.
  const order: Record<PolicyOutcome, number> = { over: 0, "approval-required": 1, within: 2 };
  const sorted = [...shown].sort((a, b) => order[a.outcome] - order[b.outcome]);
  return (
    <ul className="policy-results" aria-label={label ?? "Policy results"}>
      {sorted.map((r, i) => (
        <li key={`${r.ruleId}-${r.itemIndex ?? ""}-${i}`} className={`policy-result is-${r.outcome}`}>
          <span className="policy-result-chip">{outcomeChip(r)}</span>
          <span className="policy-result-name">{ruleName(r.ruleId)}{r.itemIndex != null && items?.[r.itemIndex] ? <small className="policy-result-item">{items[r.itemIndex]}</small> : null}</span>
          <span className="policy-result-message">{r.message}</span>
        </li>
      ))}
    </ul>
  );
}

/** "Now" on the business calendar: the fixed demo date in AI demo mode, else the clock. */
export function useBusinessNow(tickMs = 30_000): number {
  const { mode, baseDate } = useDemoConfig();
  const fixed = mode === "demo" && baseDate ? Date.parse(`${baseDate}T09:00:00Z`) : null;
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== null) { setNow(fixed); return; }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), tickMs);
    return () => window.clearInterval(timer);
  }, [fixed, tickMs]);
  return now;
}

/** "2 h 15 min", "40 min", "3 days". */
export function durationText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

const clock = (iso: string) => new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" }) + " SAST";

/** Earliest quote expiry of legs not yet reserved; null when none carries one. */
export function earliestQuoteExpiry(legs: Pick<BookingLeg, "quoteExpiresAt" | "status">[]): string | null {
  const open = legs.filter((leg) => leg.quoteExpiresAt && (leg.status ?? "draft") === "draft").map((leg) => leg.quoteExpiresAt!);
  if (!open.length) return null;
  return open.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
}

export type QuoteState = { kind: "none" } | { kind: "valid"; expiresAt: string; leftMs: number } | { kind: "expired"; expiresAt: string };

export function quoteState(expiresAt: string | null | undefined, now: number): QuoteState {
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) return { kind: "none" };
  const left = Date.parse(expiresAt) - now;
  return left > 0 ? { kind: "valid", expiresAt, leftMs: left } : { kind: "expired", expiresAt };
}

/** Inline quote note for an option or a leg. */
export function QuoteNote({ expiresAt, now }: { expiresAt: string | null | undefined; now: number }) {
  const q = quoteState(expiresAt, now);
  if (q.kind === "none") return null;
  return (
    <span className={`quote-note${q.kind === "expired" ? " is-expired" : ""}`} title={clock(q.expiresAt)}>
      <Icon name="clock" size={11}/>
      {q.kind === "valid" ? <>Quote valid {durationText(q.leftMs)}</> : <>Quote expired {clock(q.expiresAt)}</>}
    </span>
  );
}

export const quoteClock = clock;

/** The cart's policy result recorded by the latest evaluate_policy call, if any. */
export function latestCartPolicy(trip: { stageOutputs?: Array<{ toolCalls?: Array<{ fn: string; ok: boolean; result?: unknown }> }> }): (PolicyEvaluation & { totalZar?: number }) | null {
  const outputs = trip.stageOutputs ?? [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    const calls = outputs[i].toolCalls ?? [];
    for (let j = calls.length - 1; j >= 0; j--) {
      const call = calls[j];
      const result = call.result as { outcome?: PolicyOutcome; results?: PolicyRuleResult[]; totalZar?: number } | undefined;
      if (call.fn === "evaluate_policy" && call.ok && result?.outcome && Array.isArray(result.results)) {
        return { outcome: result.outcome, results: result.results, totalZar: result.totalZar };
      }
    }
  }
  return null;
}

/**
 * Policy result of each offer the AI's searches returned, by offerId, so a
 * cart leg chosen from those searches can show its result.
 */
export function offerPolicies(trip: { stageOutputs?: Array<{ toolCalls?: Array<{ fn: string; ok: boolean; result?: unknown }> }> }): Map<string, PolicyEvaluation> {
  const map = new Map<string, PolicyEvaluation>();
  for (const output of trip.stageOutputs ?? []) {
    for (const call of output.toolCalls ?? []) {
      if (!call.ok || (call.fn !== "search_flights" && call.fn !== "search_hotels")) continue;
      const result = call.result as { fares?: Array<{ offerId?: string; policy?: PolicyEvaluation | null }>; hotels?: Array<{ offerId?: string; policy?: PolicyEvaluation | null }> } | undefined;
      for (const offer of [...(result?.fares ?? []), ...(result?.hotels ?? [])]) {
        if (offer.offerId && offer.policy) map.set(offer.offerId, offer.policy);
      }
    }
  }
  return map;
}

/**
 * The business calendar the server reports (/api/demo). In the demonstration
 * the business date is fixed, so an event recorded while it runs (a reason
 * given, a policy check, a payment) is shown on that business day rather
 * than on the browser's or server's real date. Outside the demonstration the
 * recorded timestamp is used as it is.
 */
export function useBusinessCalendar() {
  const { mode, baseDate } = useDemoConfig();
  const demoDay = mode === "demo" && baseDate && /^\d{4}-\d{2}-\d{2}$/.test(baseDate) ? baseDate : null;
  /** YYYY-MM-DD of a recorded event on the business calendar. */
  const eventDay = (iso?: string | null): string | undefined => (demoDay ?? (iso ? iso.slice(0, 10) : undefined));
  /** The current business month as YYYY-MM, or null when it follows the real clock. */
  const businessMonth = demoDay ? demoDay.slice(0, 7) : null;
  return { demoDay, eventDay, businessMonth };
}

/** The organisation's restricted-destination row that applies to a trip (lib/policy/destinations.ts). */
export type DestinationNoticeInfo = {
  code: string; scope: "city" | "country"; level: "blocked" | "extra-approval" | "advisory";
  note: string; advisory: string | null; city: string | null; country: string | null;
};

const DEST_HEAD: Record<DestinationNoticeInfo["level"], string> = {
  blocked: "Blocked destination",
  "extra-approval": "Destination needs an extra approval",
  advisory: "Travel advisory",
};

/** Notice for a restricted destination; `routeNote` adds what it did to the approval route. */
/** "Cape Town" for CPT, "Nigeria" for NG; the code itself when the page cannot name it. */
export function destinationPlace(notice: Pick<DestinationNoticeInfo, "code" | "scope" | "city" | "country">): string {
  const code = String(notice.code ?? "").toUpperCase();
  if (notice.scope === "country") {
    try { const name = new Intl.DisplayNames(["en"], { type: "region" }).of(code); if (name && name !== code) return name; } catch { /* fall through */ }
    return code;
  }
  const city = CITIES.find((c) => c.iata === code || c.iata === notice.city);
  return city?.name ?? notice.city ?? code;
}

export function DestinationNotice({ notice, routeNote }: { notice: DestinationNoticeInfo | null | undefined; routeNote?: string | null }) {
  if (!notice) return null;
  const place = destinationPlace(notice);
  return (
    <div className={`dest-notice is-${notice.level}`} role="note" data-testid="destination-notice" aria-label={DEST_HEAD[notice.level]}>
      <Icon name={notice.level === "advisory" ? "info" : "alert"} size={14}/>
      <div>
        <strong>{DEST_HEAD[notice.level]}: {place}{notice.scope === "country" ? ` (${notice.code}, whole country)` : ""}</strong>
        <p>{notice.note}</p>
        {notice.advisory && <p className="dest-advice"><span>Advice:</span> {notice.advisory}</p>}
        {routeNote && <p className="dest-route">{routeNote}</p>}
      </div>
    </div>
  );
}
