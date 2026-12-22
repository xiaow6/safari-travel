"use client";

/**
 * V6: what a fare includes, in plain words — stops and layover, baggage,
 * change and refund rules. Reads a FlightOffer (stops/via/layoverMinutes/
 * baggage/fareRules) or a booked leg's metadata, which round 9 copies from it.
 * Every part is optional: fares without the fields show nothing.
 */

import { CITIES } from "@/lib/agents/inventory-gen";
import { fmtZar } from "./format";

type Baggage = { cabinKg?: number; checkedBags?: number; checkedKgEach?: number };
type Rules = { changeable?: boolean; changeFeeZar?: number; refundable?: boolean; refundFeeZar?: number; summary?: string };
export type FlightFactsSource = { stops?: unknown; via?: unknown; layoverMinutes?: unknown; baggage?: unknown; fareRules?: unknown };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const cityOf = (code: string) => CITIES.find((c) => c.iata === code)?.name ?? code;
const hm = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}` : `${minutes} min`);

export function stopsText(src: FlightFactsSource): string | null {
  const stops = num(src.stops);
  const via = typeof src.via === "string" && src.via ? src.via : undefined;
  if (stops === undefined && !via) return null;
  if (stops === 0 && !via) return "Direct";
  const layover = num(src.layoverMinutes);
  const count = stops ?? 1;
  return `${count} stop${count === 1 ? "" : "s"}${via ? ` via ${cityOf(via)}` : ""}${layover ? ` · ${hm(layover)} layover` : ""}`;
}

export function baggageText(src: FlightFactsSource): string | null {
  const b = src.baggage && typeof src.baggage === "object" ? (src.baggage as Baggage) : null;
  if (!b) return null;
  const parts: string[] = [];
  if (num(b.cabinKg)) parts.push(`${b.cabinKg} kg cabin bag`);
  const checked = num(b.checkedBags);
  if (checked === 0) parts.push("no checked bag");
  else if (checked) parts.push(`${checked} checked bag${checked === 1 ? "" : "s"}${num(b.checkedKgEach) ? ` of ${b.checkedKgEach} kg` : ""}`);
  return parts.length ? parts.join(" + ") : null;
}

export function rulesText(src: FlightFactsSource): string | null {
  const r = src.fareRules && typeof src.fareRules === "object" ? (src.fareRules as Rules) : null;
  if (!r) return null;
  const parts: string[] = [];
  if (r.changeable === false) parts.push("No changes");
  else if (r.changeable) parts.push(num(r.changeFeeZar) ? `Changes ${fmtZar(r.changeFeeZar!)} a person` : "Free changes");
  if (r.refundable === false) parts.push("no refund");
  else if (r.refundable) parts.push(num(r.refundFeeZar) ? `refund less ${fmtZar(r.refundFeeZar!)} a person` : "full refund");
  if (parts.length) return parts.join(" · ").replace(/^./, (c) => c.toUpperCase());
  return typeof r.summary === "string" && r.summary ? r.summary : null;
}

/** One compact line (or a list in the itinerary): stops · baggage · rules. */
export function FlightFacts({ source, layout = "line", testId }: { source: FlightFactsSource | null | undefined; layout?: "line" | "list"; testId?: string }) {
  if (!source) return null;
  const items = [
    { key: "stops", label: "Route", text: stopsText(source) },
    { key: "bags", label: "Baggage", text: baggageText(source) },
    { key: "rules", label: "Changes and refunds", text: rulesText(source) },
  ].filter((i): i is { key: string; label: string; text: string } => Boolean(i.text));
  if (!items.length) return null;
  if (layout === "list") {
    return (
      <dl className="flight-facts flight-facts--list" data-testid={testId}>
        {items.map((i) => <div key={i.key}><dt>{i.label}</dt><dd>{i.text}</dd></div>)}
      </dl>
    );
  }
  // Separated by a thin rule drawn in CSS, clipped at the start of each wrapped line,
  // so no line starts or ends with a stray separator (round 12, V5).
  return (
    <span className="flight-facts" data-testid={testId}>
      <span className="flight-facts-row">
        {items.map((i) => <span key={i.key} className={`flight-fact flight-fact--${i.key}`} title={i.label}>{i.text}</span>)}
      </span>
    </span>
  );
}

/**
 * Short facts on one line, separated by a thin rule that is clipped at the start of each
 * wrapped line (no stray "·" at a line's start or end). Each part never breaks inside.
 */
export function FactLine({ parts, className, testId }: { parts: Array<string | null | undefined | false>; className?: string; testId?: string }) {
  const shown = parts.filter((p): p is string => typeof p === "string" && p.length > 0);
  if (!shown.length) return null;
  return (
    <span className={`flight-facts fact-line${className ? ` ${className}` : ""}`} data-testid={testId}>
      <span className="flight-facts-row">{shown.map((p, i) => <span key={`${i}:${p}`} className="flight-fact">{p}</span>)}</span>
    </span>
  );
}
