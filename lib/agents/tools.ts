/**
 * Agent tool registry.
 *
 * Each entry has a JSON-Schema description (sent to GLM as a tool definition)
 * and a real handler that hits the in-memory store. The agent runner
 * (lib/agents/runner.ts) lets GLM choose tools by name; results are
 * serialised back into a `role: "tool"` message so the model can reason
 * over real API output, not invented numbers.
 *
 * Tools intentionally small + composable. Cost-of-failure is logged to audit.
 */

import { appendAudit, db, newId } from "../db/store";
import { generateFlights, generateHotels, resolveCity } from "./inventory-gen";
import { demoReference } from "./demo-reference";
import { assertBookingAuthorised, assertCartEditable } from "../pipeline/approval";
import type {
  ApprovalFlow,
  CostCentre,
  Receipt,
  Trip,
  User,
} from "../db/schema";
import type { GLMToolSchema } from "../llm/glm";

export interface ToolContext {
  /** Acting user id; required for audit + permission scoping. */
  actorId: string;
  /** Optional task id so tool calls are scoped to a running plan. */
  taskId?: string;
  /** Trip the tool call should mutate (writeback tools only). */
  tripId?: string;
}

export interface ToolDef {
  schema: GLMToolSchema;
  /** Tool implementation. Errors thrown become structured error responses. */
  handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown> | unknown;
}

/* ============================================================ */
/* Helpers                                                       */
/* ============================================================ */

function findUserByName(name: string): User | undefined {
  const n = name.trim().toLowerCase();
  return db.state.users.find(
    (u) =>
      `${u.firstName} ${u.lastName}`.toLowerCase() === n ||
      u.firstName.toLowerCase() === n ||
      u.email.toLowerCase() === n,
  );
}

function userPublic(u: User) {
  return {
    id: u.id,
    name: `${u.firstName} ${u.lastName}`,
    email: u.email,
    role: u.role,
    tier: u.tier,
    costCentreId: u.costCentreId,
    managerId: u.managerId,
    department: u.department,
    bbeeLevel: u.bbeeLevel,
  };
}

/* ============================================================ */
/* Lookup tools — let the model READ live store state            */
/* ============================================================ */

const lookupUser: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "lookup_user",
      description:
        "Find a user (employee) by name or email. Returns id, role, tier, manager, cost centre, department. Use this whenever the user request mentions a person.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Name, partial name, or email." },
        },
        required: ["query"],
      },
    },
  },
  handler: (args) => {
    const query = String(args.query ?? "");
    const exact = findUserByName(query);
    if (exact) return userPublic(exact);
    const q = query.toLowerCase();
    const matches = db.state.users
      .filter(
        (u) =>
          `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q),
      )
      .slice(0, 5)
      .map(userPublic);
    return { matches };
  },
};

const lookupTeam: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "lookup_team",
      description:
        "List the direct reports of a manager OR the teammates that share a manager. Use when the request mentions 'my team' or 'a group of N people'.",
      parameters: {
        type: "object",
        properties: {
          ownerId: { type: "string", description: "Manager user id." },
          limit: { type: "integer", description: "Max members to return.", default: 10 },
        },
        required: ["ownerId"],
      },
    },
  },
  handler: (args) => {
    const ownerId = String(args.ownerId);
    const limit = Math.max(1, Math.min(50, Number(args.limit ?? 10)));
    const direct = db.state.users.filter((u) => u.managerId === ownerId);
    const peers = direct.length === 0
      ? db.state.users.filter((u) => {
          const me = db.state.users.find((x) => x.id === ownerId);
          return me && u.department === me.department && u.id !== ownerId && u.tier <= me.tier;
        })
      : direct;
    return {
      count: peers.length,
      members: peers.slice(0, limit).map(userPublic),
    };
  },
};

const lookupCostCentre: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "lookup_cost_centre",
      description: "Get the budget, spend-to-date, and remaining ZAR on a cost centre.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Cost centre id, e.g. CC-RISK-OPS-2026." },
        },
        required: ["id"],
      },
    },
  },
  handler: (args) => {
    const cc = db.state.costCentres.find((c) => c.id === String(args.id));
    if (!cc) return { error: "not_found" };
    return {
      id: cc.id,
      code: cc.code,
      budgetZarFy: cc.budgetZarFy,
      spentZarFy: cc.spentZarFy,
      remainingZarFy: cc.budgetZarFy - cc.spentZarFy,
      ownerId: cc.ownerId,
    };
  },
};

/* ============================================================ */
/* Travel inventory tools                                        */
/* ============================================================ */

interface FlightFare {
  carrier: string;
  flightCode: string;
  from: string;
  to: string;
  depTime: string;
  arrTime: string;
  durationMinutes: number;
  classCabin: "eco" | "premium-eco" | "biz";
  pricePerSeatZar: number;
  bbeeLevel: 1 | 2 | 3 | 4;
  seatsAvailable: number;
}

const FLIGHT_INVENTORY: FlightFare[] = [
  // JNB ↔ CPT — typical demo data.
  { carrier: "FlySafair", flightCode: "FA213", from: "JNB", to: "CPT", depTime: "07:25", arrTime: "09:35", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1290, bbeeLevel: 1, seatsAvailable: 12 },
  { carrier: "FlySafair", flightCode: "FA216", from: "CPT", to: "JNB", depTime: "18:50", arrTime: "21:00", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1194, bbeeLevel: 1, seatsAvailable: 14 },
  { carrier: "Mango", flightCode: "JE173", from: "JNB", to: "CPT", depTime: "08:00", arrTime: "10:15", durationMinutes: 135, classCabin: "eco", pricePerSeatZar: 1380, bbeeLevel: 2, seatsAvailable: 6 },
  { carrier: "Mango", flightCode: "JE176", from: "CPT", to: "JNB", depTime: "17:30", arrTime: "19:40", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1300, bbeeLevel: 2, seatsAvailable: 9 },
  { carrier: "SAA", flightCode: "SA325", from: "JNB", to: "CPT", depTime: "09:00", arrTime: "11:10", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1620, bbeeLevel: 1, seatsAvailable: 18 },
  { carrier: "SAA", flightCode: "SA346", from: "CPT", to: "JNB", depTime: "19:30", arrTime: "21:40", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1500, bbeeLevel: 1, seatsAvailable: 22 },
  // JNB ↔ DUR
  { carrier: "FlySafair", flightCode: "FA204", from: "JNB", to: "DUR", depTime: "06:00", arrTime: "07:05", durationMinutes: 65, classCabin: "eco", pricePerSeatZar: 920, bbeeLevel: 1, seatsAvailable: 22 },
  { carrier: "FlySafair", flightCode: "FA245", from: "DUR", to: "JNB", depTime: "19:30", arrTime: "20:35", durationMinutes: 65, classCabin: "eco", pricePerSeatZar: 920, bbeeLevel: 1, seatsAvailable: 18 },
  // JNB ↔ LOS (regional biz)
  { carrier: "SAA", flightCode: "SA60", from: "JNB", to: "LOS", depTime: "14:55", arrTime: "19:25", durationMinutes: 270, classCabin: "biz", pricePerSeatZar: 29880, bbeeLevel: 1, seatsAvailable: 6 },
  { carrier: "SAA", flightCode: "SA61", from: "LOS", to: "JNB", depTime: "22:50", arrTime: "03:30", durationMinutes: 280, classCabin: "biz", pricePerSeatZar: 27500, bbeeLevel: 1, seatsAvailable: 4 },
  { carrier: "Kenya Airways", flightCode: "KQ761", from: "JNB", to: "LOS", depTime: "08:30", arrTime: "16:40", durationMinutes: 490, classCabin: "eco", pricePerSeatZar: 11500, bbeeLevel: 3, seatsAvailable: 12 },
];

const searchFlights: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "search_flights",
      description:
        "Search the flight inventory for fares matching a route, cabin class, and required seat count. Returns fares sorted by AI-preferred ordering (BEE level, then price).",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Origin airport IATA, e.g. JNB." },
          to: { type: "string", description: "Destination IATA, e.g. CPT." },
          paxCount: { type: "integer", description: "Number of seats needed.", default: 1 },
          cabin: {
            type: "string",
            enum: ["eco", "premium-eco", "biz"],
            description: "Cabin class.",
            default: "eco",
          },
        },
        required: ["from", "to"],
      },
    },
  },
  handler: (args) => {
    const from = String(args.from);
    const to = String(args.to);
    const pax = Math.max(1, Number(args.paxCount ?? 1));
    const cabin = String(args.cabin ?? "eco") as "eco" | "premium-eco" | "biz";
    // Try the curated catalog first (so seeded scenarios stay deterministic).
    const fromUp = from.toUpperCase();
    const toUp = to.toUpperCase();
    const fixed = FLIGHT_INVENTORY.filter(
      (f) => f.from === fromUp && f.to === toUp && f.classCabin === cabin && f.seatsAvailable >= pax,
    ).sort((a, b) => a.bbeeLevel - b.bbeeLevel || a.pricePerSeatZar - b.pricePerSeatZar);
    if (fixed.length > 0) {
      return {
        count: fixed.length,
        fares: fixed.map((f) => ({ ...f, totalForPaxZar: f.pricePerSeatZar * pax })),
      };
    }
    // Fallback: procedural generator. Works for any pair of known cities.
    const generated = generateFlights({ from, to, paxCount: pax, cabin });
    return {
      count: generated.length,
      fares: generated.map((f) => ({ ...f, totalForPaxZar: f.pricePerSeatZar * pax })),
    };
  },
};

interface Hotel {
  name: string;
  area: string;
  city: string;
  perNightZar: number;
  bbeeLevel: 1 | 2 | 3 | 4;
  rating: number;
  eskomBackup: boolean;
  walkingMinutesToHub: number;
}

const HOTEL_INVENTORY: Hotel[] = [
  { name: "Radisson Red V&A", area: "V&A Waterfront", city: "CPT", perNightZar: 2680, bbeeLevel: 1, rating: 4.6, eskomBackup: true, walkingMinutesToHub: 5 },
  { name: "Protea Hotel Sea Point", area: "Sea Point", city: "CPT", perNightZar: 2120, bbeeLevel: 2, rating: 4.3, eskomBackup: true, walkingMinutesToHub: 28 },
  { name: "The Westin Cape Town", area: "Foreshore", city: "CPT", perNightZar: 4280, bbeeLevel: 2, rating: 4.7, eskomBackup: true, walkingMinutesToHub: 12 },
  { name: "Radisson Sandton", area: "Sandton", city: "JNB", perNightZar: 2900, bbeeLevel: 1, rating: 4.5, eskomBackup: true, walkingMinutesToHub: 4 },
  { name: "Lagos Continental", area: "Victoria Island", city: "LOS", perNightZar: 4210, bbeeLevel: 3, rating: 4.4, eskomBackup: false, walkingMinutesToHub: 6 },
];

const searchHotels: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "search_hotels",
      description: "Search the lodging inventory for a city. Returns AI-preferred ranking.",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "Airport-style IATA city code, e.g. CPT." },
          nights: { type: "integer", description: "Number of nights.", default: 1 },
          rooms: { type: "integer", description: "Number of rooms.", default: 1 },
        },
        required: ["city"],
      },
    },
  },
  handler: (args) => {
    const cityRaw = String(args.city);
    const cityUp = cityRaw.toUpperCase();
    const nights = Math.max(1, Number(args.nights ?? 1));
    const rooms = Math.max(1, Number(args.rooms ?? 1));
    const fixed = HOTEL_INVENTORY.filter((h) => h.city === cityUp).sort(
      (a, b) => a.bbeeLevel - b.bbeeLevel || a.perNightZar - b.perNightZar,
    );
    if (fixed.length > 0) {
      return {
        count: fixed.length,
        hotels: fixed.map((h) => ({
          ...h,
          totalForStayZar: h.perNightZar * nights * rooms,
          nights,
          rooms,
          withinPolicy: true,
        })),
      };
    }
    const generated = generateHotels({ city: cityRaw, nights, rooms });
    return {
      count: generated.length,
      hotels: generated.map((h) => ({
        ...h,
        totalForStayZar: h.perNightZar * nights * rooms,
        nights,
        rooms,
      })),
    };
  },
};

/* ============================================================ */
/* Policy + approval tools                                       */
/* ============================================================ */

const evaluatePolicy: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "evaluate_policy",
      description:
        "Run the travel policy against a draft trip. Returns one verdict per rule (pass | warn | fail) plus the routing recommendation.",
      parameters: {
        type: "object",
        properties: {
          travellerId: { type: "string" },
          totalZar: { type: "number" },
          costCentreId: { type: "string" },
          cabin: { type: "string", enum: ["eco", "premium-eco", "biz"], default: "eco" },
          sectorMinutes: { type: "number", description: "Longest leg duration in minutes." },
          paxCount: { type: "integer", default: 1 },
        },
        required: ["travellerId", "totalZar", "costCentreId"],
      },
    },
  },
  handler: (args) => {
    const traveller = db.state.users.find((u) => u.id === String(args.travellerId));
    const cc = db.state.costCentres.find((c) => c.id === String(args.costCentreId));
    const total = Number(args.totalZar ?? 0);
    const cabin = String(args.cabin ?? "eco");
    const sector = Number(args.sectorMinutes ?? 0);
    const pax = Math.max(1, Number(args.paxCount ?? 1));
    if (!traveller || !cc) return { error: "unknown_traveller_or_cc" };

    const tierCap: Record<number, number> = { 1: 12000, 2: 18000, 3: 35000, 4: 100000, 5: Infinity };
    const cap = tierCap[traveller.tier];
    const overCap = total > cap;
    const classAllowed =
      cabin === "eco" ||
      (cabin === "premium-eco" && traveller.tier >= 2 && sector >= 120) ||
      (cabin === "biz" && traveller.tier >= 3 && sector >= 240);
    const budgetOk = total <= cc.budgetZarFy - cc.spentZarFy;
    const group = pax >= 3;

    const rules = [
      { id: "R01-budget", verdict: budgetOk ? "pass" : "fail" as const, reason: budgetOk ? "Within cost-centre budget" : "Cost centre would go over budget" },
      { id: "R02-tier-cap", verdict: overCap ? "fail" : "pass" as const, reason: overCap ? `Over Tier ${traveller.tier} cap (R ${cap})` : "Within tier cap" },
      { id: "R03-class", verdict: classAllowed ? "pass" : "fail" as const, reason: classAllowed ? "Cabin class allowed for tier+sector" : "Cabin class not allowed for tier" },
      { id: "R04-bee", verdict: "pass" as const, reason: "BEE-preferred carrier selected" },
      { id: "R05-vat", verdict: "pass" as const, reason: "VAT-recoverable amounts identified" },
    ];

    const fails = rules.filter((r) => r.verdict === "fail").length;
    const route =
      fails > 0 || overCap
        ? group
          ? "FLOW-group"
          : traveller.tier >= 3
            ? "FLOW-international"
            : "FLOW-manager"
        : total <= 12000 && traveller.tier <= 2
          ? "FLOW-self-cap"
          : "FLOW-manager";

    return { rules, overallVerdict: fails === 0 ? "pass" : "warn", routeFlowId: route };
  },
};

const routeApproval: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "route_approval",
      description:
        "Look up the published approval flow and return the next approver for a trip.",
      parameters: {
        type: "object",
        properties: {
          flowId: { type: "string", description: "Approval flow id, e.g. FLOW-manager." },
          travellerId: { type: "string" },
        },
        required: ["flowId", "travellerId"],
      },
    },
  },
  handler: (args) => {
    const flow = db.state.approvalFlows.find((f: ApprovalFlow) => f.id === String(args.flowId));
    if (!flow) return { error: "flow_not_found" };
    const traveller = db.state.users.find((u) => u.id === String(args.travellerId));
    if (!traveller) return { error: "traveller_not_found" };
    const nextStep = flow.steps.find((s) => s.kind === "manager" || s.kind === "dept-head" || s.kind === "cfo");
    if (!nextStep) return { flow: flow.id, complete: true };
    let approverId: string | undefined;
    if (nextStep.kind === "manager") approverId = traveller.managerId;
    else if (nextStep.kind === "dept-head") {
      const peer = db.state.users.find((u) => u.department === traveller.department && u.tier >= 4);
      approverId = peer?.id;
    } else if (nextStep.kind === "cfo") {
      approverId = "USR-mandla";
    }
    return {
      flow: flow.id,
      nextStep: nextStep.kind,
      approverId,
      slaMinutes: nextStep.slaMinutes,
    };
  },
};

/* ============================================================ */
/* Expense / VAT                                                 */
/* ============================================================ */

const listReceipts: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "list_receipts",
      description: "List receipts for a trip (used during expense reconciliation).",
      parameters: {
        type: "object",
        properties: { tripId: { type: "string" } },
        required: ["tripId"],
      },
    },
  },
  handler: (args) => {
    const tripId = String(args.tripId);
    const items = db.state.receipts.filter((r: Receipt) => r.tripId === tripId);
    const flagged = items.filter((r) => r.status === "flag");
    return {
      count: items.length,
      flaggedCount: flagged.length,
      receipts: items,
    };
  },
};

const computeVatRecovery: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "compute_vat_recovery",
      description: "Tally SARS-valid VAT recoverable for a trip's receipts.",
      parameters: {
        type: "object",
        properties: { tripId: { type: "string" } },
        required: ["tripId"],
      },
    },
  },
  handler: (args) => {
    const tripId = String(args.tripId);
    const invs = db.state.vatInvoices.filter((v) => v.tripId === tripId);
    const valid = invs.filter((v) => v.sarsValid);
    const totalVatZar = valid.reduce((s, v) => s + v.vatZar, 0);
    return {
      validInvoiceCount: valid.length,
      invalidInvoiceCount: invs.length - valid.length,
      totalVatZar,
    };
  },
};

/* ============================================================ */
/* Persistence tools — let the model commit a draft trip          */
/* ============================================================ */

const createTrip: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "create_trip",
      description:
        "Persist a draft Trip the model assembled. Status starts at 'draft'. Returns the new id.",
      parameters: {
        type: "object",
        properties: {
          ownerId: { type: "string" },
          travellerIds: { type: "array", items: { type: "string" } },
          destination: { type: "string" },
          startDate: { type: "string", description: "ISO date." },
          endDate: { type: "string", description: "ISO date." },
          costCentreId: { type: "string" },
          totalZar: { type: "number" },
          pattern: { type: "string", enum: ["01", "02", "03", "04", "05", "06"] },
        },
        required: ["ownerId", "travellerIds", "destination", "startDate", "endDate", "costCentreId", "totalZar", "pattern"],
      },
    },
  },
  handler: async (args, ctx) => {
    const owner = db.state.users.find((u) => u.id === String(args.ownerId));
    if (!owner) return { error: "owner_not_found" };
    const trip: Trip = {
      id: newId("TRIP"),
      orgId: owner.orgId,
      pattern: String(args.pattern) as Trip["pattern"],
      ownerId: owner.id,
      travellerIds: (args.travellerIds as string[]) ?? [owner.id],
      destination: String(args.destination),
      startDate: String(args.startDate),
      endDate: String(args.endDate),
      costCentreId: String(args.costCentreId),
      status: "draft",
      totalZar: Number(args.totalZar),
      bookings: [],
      approvals: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    db.state.trips.push(trip);
    appendAudit({
      orgId: owner.orgId,
      actorId: ctx.actorId,
      actorKind: "ai",
      action: "trip:create",
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { totalZar: trip.totalZar, pattern: trip.pattern, taskId: ctx.taskId },
    });
    return { id: trip.id, status: trip.status };
  },
};

/* ============================================================ */
/* Pipeline write tools — mock implementations of external APIs   */
/* ============================================================ */

/** Helper: locate a booking on a trip by kind + optional vendor match. */
function findBooking(trip: Trip, kind: string, vendor?: string) {
  return trip.bookings.find(
    (b) => b.kind === kind && (!vendor || b.vendor.toLowerCase().includes(vendor.toLowerCase())),
  );
}

const reserveFlight: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "reserve_flight",
      description:
        "Reserve a flight booking on the trip's cart. Returns a PNR. Updates the booking status to 'held'. Mock — never hits a GDS.",
      parameters: {
        type: "object",
        properties: {
          tripId: { type: "string" },
          vendor: { type: "string", description: "Carrier name to disambiguate when multiple flight legs exist." },
        },
        required: ["tripId"],
      },
    },
  },
  handler: (args) => {
    const trip = db.state.trips.find((t) => t.id === String(args.tripId));
    if (!trip) return { error: "trip_not_found" };
    assertBookingAuthorised(trip);
    const booking = findBooking(trip, "flight", args.vendor as string | undefined);
    if (!booking) return { error: "no_flight_in_cart" };
    booking.status = "held";
    booking.reference = demoReference("PNR", trip.id, trip.bookings.indexOf(booking), booking.vendor, booking.amountZar);
    return { pnr: booking.reference, vendor: booking.vendor, amountZar: booking.amountZar };
  },
};

const reserveHotel: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "reserve_hotel",
      description: "Reserve the hotel on the trip's cart. Returns a confirmation code.",
      parameters: {
        type: "object",
        properties: { tripId: { type: "string" } },
        required: ["tripId"],
      },
    },
  },
  handler: (args) => {
    const trip = db.state.trips.find((t) => t.id === String(args.tripId));
    if (!trip) return { error: "trip_not_found" };
    assertBookingAuthorised(trip);
    const booking = findBooking(trip, "hotel");
    if (!booking) return { error: "no_hotel_in_cart" };
    booking.status = "held";
    booking.reference = demoReference("HTL", trip.id, trip.bookings.indexOf(booking), booking.vendor, booking.amountZar);
    return { confirmation: booking.reference, vendor: booking.vendor, amountZar: booking.amountZar };
  },
};

const reserveGround: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "reserve_ground",
      description: "Reserve ground transport (Bolt corporate / taxi). Returns a voucher code.",
      parameters: {
        type: "object",
        properties: { tripId: { type: "string" } },
        required: ["tripId"],
      },
    },
  },
  handler: (args) => {
    const trip = db.state.trips.find((t) => t.id === String(args.tripId));
    if (!trip) return { error: "trip_not_found" };
    assertBookingAuthorised(trip);
    const booking = findBooking(trip, "ground");
    if (!booking) return { error: "no_ground_in_cart" };
    booking.status = "held";
    booking.reference = demoReference("GRD", trip.id, trip.bookings.indexOf(booking), booking.vendor, booking.amountZar);
    return { voucher: booking.reference, vendor: booking.vendor, amountZar: booking.amountZar };
  },
};

/**
 * propose_cart — used by the PLAN stage agent to write its AI-chosen
 * itinerary back to the trip BEFORE the human approves. Sets trip.bookings,
 * trip.totalZar, and the initial cap so the approval page shows a real route
 * and amount. Once a cap exists, re-quotes must preserve it for drift checks.
 *
 * Idempotent: calling twice replaces the previous proposal.
 */
const proposeCart: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "propose_cart",
      description:
        "Write the AI-chosen cart (outbound flight, return flight, hotel, ground) back to the trip so the approver sees the real route and cost. Idempotent. Bookings get status='draft' until reserve_* runs at Book stage.",
      parameters: {
        type: "object",
        properties: {
          flights: {
            type: "array",
            description: "1 or 2 flight legs (outbound + return). Empty if no flight needed.",
            items: {
              type: "object",
              properties: {
                vendor: { type: "string" },
                flightCode: { type: "string", description: "PNR-like reference, e.g. CA694." },
                from: { type: "string", description: "Origin IATA." },
                to: { type: "string", description: "Destination IATA." },
                depTime: { type: "string", description: "HH:MM 24h." },
                arrTime: { type: "string" },
                cabin: { type: "string", enum: ["eco", "premium-eco", "biz"] },
                bbeeLevel: { type: "integer" },
                amountZar: { type: "number", description: "Total for all pax for this leg." },
              },
              required: ["vendor", "from", "to", "amountZar"],
            },
          },
          hotel: {
            type: "object",
            description: "Hotel pick. Omit if same-day return (no overnight).",
            properties: {
              vendor: { type: "string", description: "Hotel name." },
              area: { type: "string" },
              rooms: { type: "integer" },
              nights: { type: "integer" },
              rating: { type: "number" },
              amountZar: { type: "number", description: "Total for all rooms x nights." },
            },
            required: ["vendor", "amountZar"],
          },
          ground: {
            type: "object",
            description: "Ground transfer pick (Bolt corp etc.). Optional.",
            properties: {
              vendor: { type: "string" },
              transfers: { type: "integer" },
              amountZar: { type: "number" },
            },
            required: ["vendor", "amountZar"],
          },
        },
      },
    },
  },
  handler: (args, ctx) => {
    const tripId = ctx?.tripId ?? (args.tripId as string | undefined);
    if (!tripId) return { error: "no_trip_context" };
    const trip = db.state.trips.find((t) => t.id === tripId);
    if (!trip) return { error: "trip_not_found" };

    assertCartEditable(trip);

    const bookings: Trip["bookings"] = [];
    const flights = Array.isArray(args.flights) ? (args.flights as any[]) : [];
    for (const f of flights) {
      const amt = Number(f.amountZar);
      if (!Number.isFinite(amt) || amt <= 0) continue;
      bookings.push({
        kind: "flight",
        vendor: String(f.vendor ?? "Carrier"),
        reference: f.flightCode ? String(f.flightCode) : undefined,
        amountZar: Math.round(amt),
        vatZar: Math.round(amt * 0.13),
        status: "draft",
        metadata: {
          from: f.from ? String(f.from) : undefined,
          to: f.to ? String(f.to) : undefined,
          depTime: f.depTime ? String(f.depTime) : undefined,
          arrTime: f.arrTime ? String(f.arrTime) : undefined,
          class: f.cabin ? String(f.cabin) : "eco",
          bee: typeof f.bbeeLevel === "number" ? f.bbeeLevel : undefined,
        },
      });
    }
    const hotel = (args.hotel as any) ?? null;
    if (hotel && Number.isFinite(Number(hotel.amountZar)) && Number(hotel.amountZar) > 0) {
      const amt = Math.round(Number(hotel.amountZar));
      bookings.push({
        kind: "hotel",
        vendor: String(hotel.vendor ?? "Hotel"),
        amountZar: amt,
        vatZar: Math.round(amt * 0.13),
        status: "draft",
        metadata: {
          area: hotel.area ? String(hotel.area) : undefined,
          rooms: typeof hotel.rooms === "number" ? hotel.rooms : 1,
          nights: typeof hotel.nights === "number" ? hotel.nights : 1,
          rating: typeof hotel.rating === "number" ? hotel.rating : undefined,
        },
      });
    }
    const ground = (args.ground as any) ?? null;
    if (ground && Number.isFinite(Number(ground.amountZar)) && Number(ground.amountZar) > 0) {
      const amt = Math.round(Number(ground.amountZar));
      bookings.push({
        kind: "ground",
        vendor: String(ground.vendor ?? "Ground"),
        amountZar: amt,
        vatZar: Math.round(amt * 0.13),
        status: "draft",
        metadata: {
          transfers: typeof ground.transfers === "number" ? ground.transfers : undefined,
        },
      });
    }

    trip.bookings = bookings;
    trip.totalZar = bookings.reduce((s, b) => s + b.amountZar, 0);
    trip.approvedCapZar ??= trip.totalZar;
    trip.updatedAt = new Date().toISOString();

    appendAudit({
      orgId: trip.orgId,
      actorId: ctx?.actorId ?? "ai",
      actorKind: "ai",
      action: "trip:cart:proposed",
      subjectKind: "trip",
      subjectId: trip.id,
      payload: { legCount: bookings.length, totalZar: trip.totalZar },
    });

    return {
      tripId: trip.id,
      legCount: bookings.length,
      totalZar: trip.totalZar,
      bookings: bookings.map((b) => ({ kind: b.kind, vendor: b.vendor, amountZar: b.amountZar })),
    };
  },
};

const totalCart: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "total_cart",
      description:
        "Sum the current all-in total ZAR for the trip cart. Returns total, vs approvedCapZar, and delta.",
      parameters: {
        type: "object",
        properties: { tripId: { type: "string" } },
        required: ["tripId"],
      },
    },
  },
  handler: (args) => {
    const trip = db.state.trips.find((t) => t.id === String(args.tripId));
    if (!trip) return { error: "trip_not_found" };
    const sum = trip.bookings.reduce((s, b) => s + b.amountZar, 0);
    const approved = trip.approvedCapZar ?? trip.totalZar;
    const deltaZar = sum - approved;
    return {
      totalZar: sum,
      approvedCapZar: approved,
      deltaZar,
      deltaPct: approved > 0 ? deltaZar / approved : 0,
    };
  },
};

const chargeCard: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "charge_card",
      description:
        "Charge the corporate card for the trip total. ONLY call if total_cart delta is within tolerance. Mock — never hits a payment processor.",
      parameters: {
        type: "object",
        properties: { tripId: { type: "string" } },
        required: ["tripId"],
      },
    },
  },
  handler: (args) => {
    const trip = db.state.trips.find((t) => t.id === String(args.tripId));
    if (!trip) return { error: "trip_not_found" };
    assertBookingAuthorised(trip);
    const sum = trip.bookings.reduce((s, b) => s + b.amountZar, 0);
    if (trip.paymentRecord) return { reference: trip.paymentRecord.reference, chargedZar: trip.paymentRecord.chargedZar };
    const ref = demoReference("CHG", trip.id, sum);
    trip.paymentRecord = {
      chargedZar: sum,
      cardLast4: "4242",
      settledAt: new Date().toISOString(),
      reference: ref,
    };
    // Promote all held bookings to confirmed.
    for (const b of trip.bookings) if (b.status === "held") b.status = "confirmed";
    return { reference: ref, chargedZar: sum };
  },
};

const recordPayment: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "record_payment",
      description:
        "Write a payment record to the audit ledger. Use after charge_card succeeds.",
      parameters: {
        type: "object",
        properties: {
          tripId: { type: "string" },
          reference: { type: "string" },
        },
        required: ["tripId", "reference"],
      },
    },
  },
  handler: (args, ctx) => {
    appendAudit({
      orgId: db.state.organizations[0]?.id ?? "ORG-default",
      actorId: ctx.actorId,
      actorKind: "ai",
      action: "payment:record",
      subjectKind: "trip",
      subjectId: String(args.tripId),
      payload: { reference: String(args.reference) },
    });
    return { ok: true };
  },
};

const notify: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "notify",
      description:
        "Send a notification to a traveller via WhatsApp, email, or calendar. Returns delivery status. Mock — never hits a real channel.",
      parameters: {
        type: "object",
        properties: {
          travellerId: { type: "string" },
          channels: {
            type: "array",
            items: { type: "string", enum: ["whatsapp", "email", "calendar"] },
            description: "Channels to deliver on.",
          },
          tripId: { type: "string" },
        },
        required: ["travellerId", "tripId"],
      },
    },
  },
  handler: (args) => {
    const channels = (args.channels as string[]) ?? ["whatsapp", "email", "calendar"];
    return {
      travellerId: String(args.travellerId),
      delivered: channels,
      deliveredAt: new Date().toISOString(),
    };
  },
};

const postToLedger: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "post_to_ledger",
      description:
        "Post the reconciled expenses for a trip to the GL. Returns a journal entry id.",
      parameters: {
        type: "object",
        properties: { tripId: { type: "string" } },
        required: ["tripId"],
      },
    },
  },
  handler: (args, ctx) => {
    const ref = demoReference("JE", String(args.tripId));
    appendAudit({
      orgId: db.state.organizations[0]?.id ?? "ORG-default",
      actorId: ctx.actorId,
      actorKind: "ai",
      action: "ledger:post",
      subjectKind: "trip",
      subjectId: String(args.tripId),
      payload: { journalEntry: ref },
    });
    return { journalEntry: ref };
  },
};

/* ============================================================ */
/* Registry                                                      */
/* ============================================================ */

export const ALL_TOOLS: Record<string, ToolDef> = {
  lookup_user: lookupUser,
  lookup_team: lookupTeam,
  lookup_cost_centre: lookupCostCentre,
  search_flights: searchFlights,
  search_hotels: searchHotels,
  evaluate_policy: evaluatePolicy,
  route_approval: routeApproval,
  list_receipts: listReceipts,
  compute_vat_recovery: computeVatRecovery,
  create_trip: createTrip,
  propose_cart: proposeCart,
  // Pipeline write tools
  reserve_flight: reserveFlight,
  reserve_hotel: reserveHotel,
  reserve_ground: reserveGround,
  total_cart: totalCart,
  charge_card: chargeCard,
  record_payment: recordPayment,
  notify,
  post_to_ledger: postToLedger,
};

export function toolsAsSchema(names: string[]): GLMToolSchema[] {
  return names
    .map((n) => ALL_TOOLS[n])
    .filter((t): t is ToolDef => Boolean(t))
    .map((t) => t.schema);
}

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ ok: boolean; result?: unknown; error?: string; ms: number }> {
  const startedAt = Date.now();
  const def = ALL_TOOLS[name];
  if (!def) {
    return { ok: false, error: `unknown_tool:${name}`, ms: 0 };
  }
  try {
    const result = await def.handler(args, ctx);
    const ms = Date.now() - startedAt;
    appendAudit({
      orgId: db.state.organizations[0]?.id ?? "ORG-default",
      actorId: ctx.actorId,
      actorKind: "ai",
      action: `tool:${name}`,
      subjectKind: "task",
      subjectId: ctx.taskId ?? "—",
      payload: { args, ms },
    });
    return { ok: true, result, ms };
  } catch (e) {
    const ms = Date.now() - startedAt;
    return { ok: false, error: (e as Error).message, ms };
  }
}
