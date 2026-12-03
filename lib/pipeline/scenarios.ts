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

import type { PipelineKind } from "../db/schema";
import { getDemoNow } from "../server/config";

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
   *  Useful when a scenario needs an existing trip in the DB (Pattern 06). */
  seedTrip?: Record<string, unknown>;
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
        { kind: "flight", vendor: "FlySafair", reference: "FA204", amountZar: 920, vatZar: 120, metadata: { dep: "06:00", from: "JNB", to: "DUR" } },
        { kind: "flight", vendor: "FlySafair", reference: "FA245", amountZar: 920, vatZar: 120, metadata: { dep: "19:30", from: "DUR", to: "JNB" } },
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
    seedTrip: {
      destination: "Lagos",
      bookings: [
        { kind: "flight", vendor: "SAA", reference: "SA60", amountZar: 29880, vatZar: 3897, metadata: { class: "biz" } },
        { kind: "hotel", vendor: "Lagos Continental", amountZar: 8420, vatZar: 1098, metadata: { nights: 2 } },
        { kind: "visa", vendor: "SA High Commission", amountZar: 1200, vatZar: 0, metadata: { expedite: true } },
        { kind: "ground", vendor: "Bolt Corporate", amountZar: 1740, vatZar: 227, metadata: { transfers: 3 } },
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
        { kind: "flight", vendor: "FlySafair", reference: "FA213/FA216", amountZar: 12420, vatZar: 1620, metadata: { pax: 5 } },
        { kind: "hotel", vendor: "Radisson Red V&A", amountZar: 16080, vatZar: 2097, metadata: { rooms: 3, nights: 2 } },
        { kind: "ground", vendor: "Bolt Corporate", amountZar: 1360, vatZar: 177, metadata: { transfers: 4 } },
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
    seedTrip: {
      destination: "London",
      ownerId: "USR-mandla",
      travellerIds: ["USR-mandla"],
      bookings: [
        { kind: "flight", vendor: "BA", reference: "BA54", amountZar: 78400, vatZar: 10226, metadata: { class: "biz" } },
        { kind: "hotel", vendor: "Claridge's", amountZar: 37200, vatZar: 4854, metadata: { nights: 3 } },
        { kind: "ground", vendor: "Heathrow Express", amountZar: 1800, vatZar: 235, metadata: { transfers: 2 } },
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
        { kind: "flight", vendor: "FlySafair", reference: "FA218", amountZar: 1480, vatZar: 193, metadata: { changeFor: "FA216" } },
        { kind: "hotel", vendor: "Radisson Red V&A", amountZar: 5800, vatZar: 757, metadata: { extraNights: 2 } },
      ],
    },
  },
  {
    id: "06",
    title: "Expense + VAT · Joburg trip",
    subtitle: "Reconcile 13 sample receipts · 1 needs review",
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

/** A fixed demo calendar keeps every presentation on the same business dates. */
export const SCENARIOS: ScenarioFixture[] = scenarioDefinitions.map((scenario) => {
  const offset = scenario.id === "06" ? -7 : scenario.id === "01" ? 1 : 7;
  const nights: Record<string, number> = { "01": 0, "02": 2, "03": 2, "04": 3, "05": 2, "06": 1 };
  const date = (days: number) => `${new Date(getDemoNow().getTime() + days * 86_400_000).toISOString().slice(0, 10)}T09:00:00.000Z`;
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
  return { ...scenario, seedPrompt: prompts[scenario.id], seedTrip };
}).sort((a, b) => ["01", "03", "06", "02", "04", "05"].indexOf(a.id) - ["01", "03", "06", "02", "04", "05"].indexOf(b.id));

export function findScenario(id: string): ScenarioFixture | undefined {
  return SCENARIOS.find((s) => s.id === id);
}
