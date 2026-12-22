/**
 * Demo scenario fixtures.
 *
 * These are NOT engines. They are just (title, prompt, pipeline) tuples shown
 * as Quick-Start tiles in the Hub. Clicking a tile drops the seed prompt into
 * the textarea and submits — the same pipeline runner handles them all.
 *
 * Pattern 06 (expense reconciliation) is the only scenario that targets the
 * EXPENSE pipeline; the rest go through BOOKING.
 */

import type { PipelineKind, Receipt, Trip } from "../db/schema";
import { calendarDayStartMs, calendarNowMs } from "./calendar";
import { resolveCity } from "../agents/inventory-gen";
import { vatForReceipt } from "../tax/vat";
import { evaluateRules } from "../expenses/queue";
import { EXPENSE_RULES } from "../expenses/rules";

export interface ScenarioFixture {
  id: "01" | "02" | "03" | "04" | "05" | "06";
  title: string;
  /** One-liner shown under the title on the Quick-Start tile. */
  subtitle: string;
  /** Material icon name (from atoms.tsx). */
  icon: string;
  pipeline: PipelineKind;
  seedPrompt: string;
  /** Initiator user id (resolved by the runner). Defaults to USR-sipho if missing. */
  seedActorId?: string;
  /** Optional pre-seed for the draft Trip — bookings, destination, etc.
   *  Useful when a scenario needs an existing trip in the DB (Pattern 06).
   *  Booking VAT is not seeded: startTrip derives it from lib/tax/vat.ts. */
  seedTrip?: Record<string, unknown>;
  /**
   * The traveller's reason for an out-of-policy fixture cart. Server-defined:
   * the runner records it only when the seeded cart is exactly this
   * fixture's cart (scenarioForSeedCart), never from a client field.
   */
  justification?: string;
}

const scenarioDefinitions: ScenarioFixture[] = [
  {
    id: "01",
    title: "Solo day-trip · Durban",
    subtitle: "Policy auto-approval · traveller confirms the R 1,840 booking",
    icon: "plane",
    pipeline: "booking",
    seedPrompt:
      "Quick day-trip to Durban tomorrow for the customer meeting. Just me, want to be back same day.",
    seedActorId: "USR-sipho",
    seedTrip: {
      destination: "Durban",
      bookings: [
        { kind: "flight", vendor: "FlySafair", reference: "FA204", amountZar: 920, metadata: { dep: "06:00", from: "JNB", to: "DUR", bee: 1 } },
        { kind: "flight", vendor: "FlySafair", reference: "FA245", amountZar: 920, metadata: { dep: "19:30", from: "DUR", to: "JNB", bee: 1 } },
      ],
    },
  },
  {
    id: "02",
    title: "Over-policy biz class · Lagos",
    subtitle: "Department head → CFO · both approvals required before booking",
    icon: "shield",
    pipeline: "booking",
    seedPrompt:
      "Need biz class to Lagos for AfCFTA Wed → Fri — over my normal cap, but the conference justifies it.",
    seedActorId: "USR-sipho",
    justification: "Speaking at the AfCFTA conference; the overnight sectors need business class to present on arrival.",
    seedTrip: {
      destination: "Lagos",
      bookings: [
        { kind: "flight", vendor: "SAA", reference: "SA60", amountZar: 29880, metadata: { class: "biz", bee: 1 } },
        { kind: "hotel", vendor: "Lagos Continental", amountZar: 8420, metadata: { nights: 2, bee: 3 } },
        { kind: "visa", vendor: "SA High Commission", amountZar: 1200, metadata: { expedite: true, bee: 2 } },
        { kind: "ground", vendor: "Bolt Corporate", amountZar: 1740, metadata: { transfers: 3, bee: 1 } },
      ],
    },
  },
  {
    id: "03",
    title: "Group trip · Cape Town × 5",
    subtitle: "Five travellers · shared itinerary and budget review",
    icon: "users",
    pipeline: "booking",
    seedPrompt:
      "Take 5 of my Risk team to Cape Town for the FSCA quarterly review next Tuesday — back Thursday evening.",
    seedActorId: "USR-sipho",
    seedTrip: {
      destination: "Cape Town",
      paxCount: 5,
      bookings: [
        { kind: "flight", vendor: "FlySafair", reference: "FA213/FA216", amountZar: 12420, metadata: { pax: 5, bee: 1 } },
        { kind: "hotel", vendor: "Radisson Red V&A", amountZar: 16080, metadata: { rooms: 3, nights: 2, bee: 1 } },
        { kind: "ground", vendor: "Bolt Corporate", amountZar: 1360, metadata: { transfers: 4, bee: 1 } },
      ],
    },
  },
  {
    id: "04",
    title: "Book on behalf · CFO → London",
    subtitle: "Assistant books using a verified permission grant",
    icon: "user",
    pipeline: "booking",
    seedPrompt: "Book Mandla to London next Tuesday, Claridge's, biz class.",
    seedActorId: "USR-naledi",
    justification: "CFO attending executive meetings in London; 11-hour overnight sectors and the meeting venue hotel.",
    seedTrip: {
      destination: "London",
      ownerId: "USR-mandla",
      travellerIds: ["USR-mandla"],
      bookings: [
        { kind: "flight", vendor: "BA", reference: "BA54", amountZar: 78400, metadata: { class: "biz", bee: 2 } },
        { kind: "hotel", vendor: "Claridge's", amountZar: 37200, metadata: { nights: 3, bee: 1 } },
        { kind: "ground", vendor: "Heathrow Express", amountZar: 1800, metadata: { transfers: 2, bee: 1 } },
      ],
    },
  },
  {
    id: "05",
    title: "Extended stay · Cape Town",
    subtitle: "Review a new travel request with two extra nights",
    icon: "refresh",
    pipeline: "booking",
    seedPrompt:
      "My Wed FSCA meeting moved to Friday — push the return flight to Sat morning.",
    seedActorId: "USR-sipho",
    seedTrip: {
      destination: "Cape Town",
      bookings: [
        { kind: "flight", vendor: "FlySafair", reference: "FA218", amountZar: 1480, metadata: { changeFor: "FA216", bee: 1 } },
        { kind: "hotel", vendor: "Radisson Red V&A", amountZar: 5800, metadata: { extraNights: 2, bee: 1 } },
      ],
    },
  },
  {
    id: "06",
    title: "Expense + VAT · Joburg trip",
    // Filled in from the sample receipts and the expense rules (expenseSubtitle).
    subtitle: "",
    icon: "receipt",
    pipeline: "expense",
    seedPrompt: "Finalise expenses from last week's Joburg trip.",
    seedActorId: "USR-sipho",
    seedTrip: {
      destination: "Johannesburg",
      status: "completed",
      seedReceipts: true,
    },
  },
];

/** Fixed sample schedules, not live airline availability or issued tickets. */
const sampleFlightSchedules: Record<string, Array<{
  flightCode: string;
  from: string;
  to: string;
  direction: "outbound" | "return";
  depTime: string;
  arrTime: string;
  durationMinutes: number;
  arrivalDayOffset: number;
}>> = {
  "01": [
    { flightCode: "FA204", from: "JNB", to: "DUR", direction: "outbound", depTime: "06:00", arrTime: "07:05", durationMinutes: 65, arrivalDayOffset: 0 },
    { flightCode: "FA245", from: "DUR", to: "JNB", direction: "return", depTime: "19:30", arrTime: "20:35", durationMinutes: 65, arrivalDayOffset: 0 },
  ],
  "02": [
    { flightCode: "SA60", from: "JNB", to: "LOS", direction: "outbound", depTime: "14:55", arrTime: "19:25", durationMinutes: 330, arrivalDayOffset: 0 },
    { flightCode: "SA61", from: "LOS", to: "JNB", direction: "return", depTime: "22:50", arrTime: "05:20", durationMinutes: 330, arrivalDayOffset: 1 },
  ],
  "03": [
    { flightCode: "FA213", from: "JNB", to: "CPT", direction: "outbound", depTime: "07:25", arrTime: "09:35", durationMinutes: 130, arrivalDayOffset: 0 },
    { flightCode: "FA216", from: "CPT", to: "JNB", direction: "return", depTime: "18:50", arrTime: "21:00", durationMinutes: 130, arrivalDayOffset: 0 },
  ],
  "04": [
    { flightCode: "BA54", from: "JNB", to: "LHR", direction: "outbound", depTime: "19:20", arrTime: "05:30", durationMinutes: 670, arrivalDayOffset: 1 },
    { flightCode: "BA55", from: "LHR", to: "JNB", direction: "return", depTime: "21:25", arrTime: "09:15", durationMinutes: 650, arrivalDayOffset: 1 },
  ],
  "05": [
    { flightCode: "FA218", from: "CPT", to: "JNB", direction: "return", depTime: "10:00", arrTime: "12:10", durationMinutes: 130, arrivalDayOffset: 0 },
  ],
};

/** Dates count from the business calendar's today: fixed in a demonstration, so every presentation has the same dates; the real day (when the process started) in a pilot. */
export const SCENARIOS: ScenarioFixture[] = scenarioDefinitions.map((scenario) => {
  const offset = scenario.id === "06" ? -7 : scenario.id === "01" ? 1 : 7;
  const nights: Record<string, number> = { "01": 0, "02": 2, "03": 2, "04": 3, "05": 2, "06": 1 };
  const date = (days: number) => `${new Date(calendarDayStartMs() + days * 86_400_000).toISOString().slice(0, 10)}T09:00:00.000Z`;
  const startDate = date(offset);
  const endDate = date(offset + nights[scenario.id]);
  const outbound = startDate.slice(0, 10);
  const returning = endDate.slice(0, 10);
  const purposes: Record<string, string> = {
    "01": "Customer meeting", "02": "AfCFTA conference", "03": "FSCA quarterly review",
    "04": "Executive meetings", "05": "Extended FSCA visit", "06": "Completed business visit",
  };
  const prompts: Record<string, string> = {
    "01": `Book a same-day trip from Johannesburg to Durban on ${outbound} for a customer meeting. Just me; return on ${returning}.`,
    "02": `Book business class from Johannesburg to Lagos from ${outbound} to ${returning} for the AfCFTA conference, including a hotel, transfers and visa assistance. Review the policy exception.`,
    "03": `Take 5 of my Risk team from Johannesburg to Cape Town for the FSCA quarterly review, departing ${outbound} and returning ${returning}.`,
    "04": `Book Mandla from Johannesburg to London from ${outbound} to ${returning}, with Claridge's and business class. I am his authorised assistant.`,
    "05": `Review an extended stay in Cape Town from ${outbound} to ${returning}: two extra hotel nights and a return flight to Johannesburg on ${returning}.`,
    "06": `Finalise the sample expenses from the Johannesburg visit from ${outbound} to ${returning}.`,
  };
  const seedTrip: Record<string, unknown> = {
    ...scenario.seedTrip,
    ...(scenario.pipeline === "booking" ? { approvalWorkflow: { kind: scenario.id === "01" ? "self" : scenario.id === "02" ? "dual" : "single" } } : {}),
    origin: "Johannesburg",
    startDate,
    endDate,
    brief: { status: "complete", purpose: purposes[scenario.id], notes: "Demonstration itinerary with simulated inventory." },
  };
  const bookings = seedTrip.bookings as Array<Record<string, any>> | undefined;
  let flightIndex = 0;
  bookings?.forEach((leg, index) => {
    leg.status = "draft";
    leg.metadata = { ...leg.metadata, ...(leg.kind === "flight" ? { flightCode: leg.reference, date: index === 1 ? endDate : startDate } : {}) };
    if (leg.kind === "flight") {
      const roundTrip = ["02", "03", "04"].includes(scenario.id);
      const schedules = sampleFlightSchedules[scenario.id];
      const picks = roundTrip ? schedules : [schedules[flightIndex]];
      const segments = picks.map(({ direction, ...schedule }) => ({
        ...schedule,
        date: direction === "return" ? endDate : startDate,
        cabin: leg.metadata.class ?? "eco",
        pax: Number(seedTrip.paxCount ?? (seedTrip.travellerIds as string[] | undefined)?.length ?? 1),
        simulated: true,
      }));
      leg.metadata = { ...leg.metadata, ...segments[0] };
      if (roundTrip) {
        leg.metadata.roundTrip = true;
        leg.metadata.segments = segments;
        leg.metadata.returnDate = endDate;
        leg.metadata.returnFrom = segments[1].from;
        leg.metadata.returnTo = "JNB";
      }
      flightIndex += 1;
    }
    delete leg.reference;
  });
  const subtitle = scenario.id === "06" ? expenseSubtitle(startDate, endDate, String(seedTrip.destination)) : scenario.subtitle;
  return { ...scenario, subtitle, seedPrompt: prompts[scenario.id], seedTrip };
}).sort((a, b) => ["01", "03", "06", "02", "04", "05"].indexOf(a.id) - ["01", "03", "06", "02", "04", "05"].indexOf(b.id));

export function findScenario(id: string): ScenarioFixture | undefined {
  return SCENARIOS.find((s) => s.id === id);
}

/**
 * The scenario whose cart this is: same legs in the same order, compared on
 * what a cart leg means (kind, vendor, amount, metadata), so the same cart
 * matches whether or not required-mode seed cleaning dropped other fields.
 */
export function scenarioForSeedCart(bookings: unknown): ScenarioFixture | undefined {
  if (!Array.isArray(bookings) || bookings.length === 0) return undefined;
  const sent = cartKey(bookings);
  return SCENARIOS.find((scenario) => {
    const legs = scenario.seedTrip?.bookings;
    return Array.isArray(legs) && cartKey(legs) === sent;
  });
}

function cartKey(legs: unknown[]): string {
  return canonicalJson(legs.map((leg) => {
    const { kind, vendor, amountZar, metadata } = (leg ?? {}) as Record<string, unknown>;
    return { kind, vendor, amountZar, metadata: metadata ?? {} };
  }));
}

/** JSON with object keys sorted, so a client echo of a fixture compares equal. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
    : v);
}

/**
 * Sample receipts for an expense claim, dated within the trip. VAT and
 * tax-invoice particulars are filled in; placeholder numbers (40000000NN,
 * SAMPLE-INV-NN) are not real suppliers' details. The runner stores them
 * with ids; the scenario 06 subtitle counts them with the same rules.
 */
export function sampleExpenseReceipts(trip: Pick<Trip, "startDate" | "endDate" | "destination">): Array<Omit<Receipt, "id" | "tripId">> {
  const parsedStart = Date.parse(trip.startDate);
  const startMs = Number.isFinite(parsedStart) ? parsedStart : calendarNowMs();
  const parsedEnd = Date.parse(trip.endDate);
  const endMs = Number.isFinite(parsedEnd) && parsedEnd >= startMs ? parsedEnd : startMs + 86_400_000;
  const firstDay = new Date(startMs).toISOString().slice(0, 10);
  const secondDay = new Date(Math.min(startMs + 86_400_000, endMs)).toISOString().slice(0, 10);
  const sample: Array<Pick<Receipt, "vendor" | "amountZar" | "date" | "category" | "status">> = [
    { vendor: "FlySafair · FA213", amountZar: 1480, date: firstDay, category: "flight", status: "matched" },
    { vendor: "Uber · airport → office", amountZar: 412, date: firstDay, category: "ground", status: "auto" },
    { vendor: "Radisson Sandton", amountZar: 2900, date: firstDay, category: "hotel", status: "matched" },
    { vendor: "Test Kitchen · dinner", amountZar: 1290, date: firstDay, category: "meals", status: "auto" },
    { vendor: "Uber · hotel → meeting", amountZar: 84, date: secondDay, category: "ground", status: "matched" },
    { vendor: "Truth Coffee", amountZar: 76, date: secondDay, category: "meals", status: "flag" },
    { vendor: "Hotel breakfast (extra)", amountZar: 320, date: secondDay, category: "meals", status: "matched" },
    { vendor: "Uber · office → airport", amountZar: 84, date: secondDay, category: "ground", status: "matched" },
    { vendor: "Sandton City lunch", amountZar: 712, date: secondDay, category: "meals", status: "matched" },
    { vendor: "Airport coffee", amountZar: 54, date: secondDay, category: "meals", status: "matched" },
    { vendor: "Spar groceries (snacks)", amountZar: 198, date: secondDay, category: "meals", status: "matched" },
    { vendor: "Cab tip", amountZar: 60, date: firstDay, category: "ground", status: "matched" },
    { vendor: "Vodacom data top-up", amountZar: 60, date: firstDay, category: "other", status: "matched" },
  ];
  // VAT is the South African VAT contained in each VAT-inclusive amount (lib/tax/vat.ts).
  const domestic = (resolveCity(trip.destination)?.country ?? "ZA") === "ZA";
  let invoiceSerial = 0;
  return sample.map((r) => {
    const vatZar = vatForReceipt(r.category, r.amountZar, { domestic, vendor: r.vendor }).vatZar;
    if (!(vatZar > 0)) return { ...r, vatZar, currency: "ZAR" };
    invoiceSerial += 1;
    const serial = String(invoiceSerial).padStart(2, "0");
    const invoice = { kind: r.amountZar > 5000 ? "full" as const : "abridged" as const, supplierVatNumber: `40000000${serial}`, invoiceNumber: `SAMPLE-INV-${serial}`, sample: true };
    return { ...r, vatZar, currency: "ZAR", invoice };
  });
}

/**
 * "Reconcile N sample receipts · K need review": K is how many sample
 * receipts the expense rules, at their default settings, send to finance.
 * An organisation that changes its rule settings may see a different count
 * in the claim itself.
 */
function expenseSubtitle(startDate: string, endDate: string, destination: string): string {
  const receipts = sampleExpenseReceipts({ startDate, endDate, destination }).map((r, i) => ({ ...r, id: `SAMPLE-${i}`, tripId: "SAMPLE" }));
  const trip: Trip = {
    id: "SAMPLE", orgId: "SAMPLE", pattern: "06", pipeline: "expense", ownerId: "SAMPLE", travellerIds: [], origin: "Johannesburg", destination,
    startDate, endDate, costCentreId: "SAMPLE", status: "completed", totalZar: 0, bookings: [], approvals: [],
    createdAt: new Date(calendarNowMs()).toISOString(), updatedAt: new Date(calendarNowMs()).toISOString(),
  };
  const ctx = { trip, claimReceipts: receipts, sourceBookings: [], submittedAt: new Date(calendarNowMs()) };
  const defaults = Object.fromEntries(EXPENSE_RULES.map((rule) => [rule.id, { enabled: rule.defaultEnabled, params: structuredClone(rule.defaults) }]));
  const review = receipts.filter((receipt) => evaluateRules(receipt, ctx, defaults).hits.length > 0).length;
  return `Reconcile ${receipts.length} sample receipts · ${review} ${review === 1 ? "needs" : "need"} review`;
}
