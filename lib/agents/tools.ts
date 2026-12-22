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

import { flightTargetPrice, hotelTargetPrice } from "../policy/target-price";
import { hotelCapsForTrip } from "../policy/trip";
import { businessNowIso } from "../pipeline/clock";
import { appendAudit, db, newId } from "../db/store";
import { demoReference } from "./demo-reference";
import { assertCartEditable } from "../pipeline/approval";
import { approverForRole, type ApproverRole } from "../pipeline/approver-roles";
import { ApprovalRoutingError } from "../org/approval-policy";
import { budgetPosition } from "../policy/budget";
import { getInventoryProvider, providerNowMs, type CabinClass, type FlightOffer, type HotelOffer } from "../providers";
import { checkOutAfter } from "../providers/demo/inventory";
import { reserveBookings, settleTripPayment } from "../providers/fulfilment";
import { recordIssuedOffers } from "../providers/issued";
import { legFromFlightOffer, legFromHotelOffer } from "../providers/offer-legs";
import { evaluateCart, TIER_CAP_ZAR as TIER_CAP, type PolicyContext, type PolicyEvaluation, type PolicyItem, type PolicyOutcome } from "../policy/rules";
import { evaluateOfferForTrip, itemFromFlightOffer, itemFromHotelOffer, itemFromLeg, otherLegsFor, policyContextFor } from "../policy/trip";
import { refreshTripPolicy } from "../policy/state";
import { destinationNotice, destinationNoticeForTrip, orgRestrictedDestinations, restrictedDestinationsForTrip } from "../policy/destinations";
import { sumZar, vatForBookingLeg } from "../tax/vat";
import { isoDate } from "../travel/time";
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
  handler: (args, ctx) => {
    const cc = db.state.costCentres.find((c) => c.id === String(args.id));
    if (!cc) return { error: "not_found" };
    // Computed spend and committed trips (lib/policy/budget.ts), not the stored spentZarFy.
    const position = budgetPosition(cc, { excludeTripId: ctx?.tripId });
    return {
      id: cc.id,
      code: cc.code,
      budgetZarFy: cc.budgetZarFy,
      spentZarFy: position.spentZar,
      committedZarFy: position.committedZar,
      remainingZarFy: position.remainingZar,
      ownerId: cc.ownerId,
    };
  },
};

/** Trip a tool call is about: the run's trip, or an explicit tripId argument. */
function tripFor(args: Record<string, unknown>, ctx: ToolContext | undefined): Trip | undefined {
  const id = ctx?.tripId ?? (typeof args.tripId === "string" ? args.tripId : undefined);
  return id ? db.state.trips.find((t) => t.id === id) : undefined;
}

/** Policy context for a search: the trip's traveller, else an explicit travellerId. */
function searchPolicyContext(args: Record<string, unknown>, trip: Trip | undefined): PolicyContext | undefined {
  if (trip) return policyContextFor(trip.ownerId, trip.costCentreId, trip);
  return typeof args.travellerId === "string" ? policyContextFor(args.travellerId, typeof args.costCentreId === "string" ? args.costCentreId : undefined) : undefined;
}

/**
 * Restricted destinations that apply to a search: the trip's (submission copy
 * once submitted), else the traveller's organisation's current list.
 */
function searchDestinations(args: Record<string, unknown>, trip: Trip | undefined) {
  if (trip) return restrictedDestinationsForTrip(trip);
  const traveller = typeof args.travellerId === "string" ? db.state.users.find((u) => u.id === args.travellerId) : undefined;
  return traveller ? orgRestrictedDestinations(traveller.orgId) : null;
}

/* ============================================================ */
/* Travel inventory tools                                        */
/* ============================================================ */

const searchFlights: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "search_flights",
      description:
        "Search the flight inventory for one-way fares on a date, matching a route, cabin class, and required seat count. Returns dated fares sorted by AI-preferred ordering (BEE level, then price); each fare has an offerId to pass to propose_cart, plus quoteExpiresAt and source (\"demo\" = simulated).",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: "Origin airport IATA, e.g. JNB." },
          to: { type: "string", description: "Destination IATA, e.g. CPT." },
          date: { type: "string", description: "Local departure date, YYYY-MM-DD (outbound: trip.startDate; return: trip.endDate)." },
          returnDate: { type: "string", description: "Optional return date for a round-trip fare, YYYY-MM-DD. Omit to search one way." },
          paxCount: { type: "integer", description: "Number of seats needed.", default: 1 },
          cabin: {
            type: "string",
            enum: ["eco", "premium-eco", "biz"],
            description: "Cabin class.",
            default: "eco",
          },
          travellerId: { type: "string", description: "Traveller whose policy each fare is checked against, when there is no trip context." },
        },
        required: ["from", "to", "date"],
      },
    },
  },
  handler: async (args, ctx) => {
    const pax = Math.max(1, Number(args.paxCount ?? 1));
    if (typeof args.date !== "string" || !args.date) return { error: "date_required" };
    const { offers } = await getInventoryProvider().searchFlights({
      origin: String(args.from),
      destination: String(args.to),
      passengers: pax,
      cabin: String(args.cabin ?? "eco") as CabinClass,
      departureDate: isoDate(args.date, "date"),
      ...(typeof args.returnDate === "string" && args.returnDate ? { returnDate: isoDate(args.returnDate, "returnDate") } : {}),
    });
    const trip = tripFor(args, ctx);
    const policyCtx = searchPolicyContext(args, trip);
    const destinations = searchDestinations(args, trip);
    const fares = offers.map((offer) => ({
      ...offer,
      destination: destinationNotice(destinations, offer.to),
      policy: policyCtx ? evaluateOfferForTrip(itemFromFlightOffer(offer), otherLegsFor(trip, "flight", { from: offer.from, to: offer.to }), policyCtx, trip) : null,
    }));
    if (trip) recordIssuedOffers(trip, "flight", offers);
    return { count: fares.length, fares, targetPrice: flightTargetPrice(offers) };
  },
};

const searchHotels: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "search_hotels",
      description: "Search the lodging inventory for a city and stay dates. Returns AI-preferred ranking; each hotel has an offerId to pass to propose_cart, plus quoteExpiresAt and source (\"demo\" = simulated).",
      parameters: {
        type: "object",
        properties: {
          city: { type: "string", description: "Airport-style IATA city code, e.g. CPT." },
          checkIn: { type: "string", description: "Check-in date, YYYY-MM-DD (usually trip.startDate)." },
          checkOut: { type: "string", description: "Check-out date, YYYY-MM-DD (usually trip.endDate). Defaults to checkIn + nights." },
          nights: { type: "integer", description: "Number of nights; only used when checkOut is omitted.", default: 1 },
          rooms: { type: "integer", description: "Number of rooms.", default: 1 },
          travellerId: { type: "string", description: "Traveller whose policy each hotel is checked against, when there is no trip context." },
        },
        required: ["city", "checkIn"],
      },
    },
  },
  handler: async (args, ctx) => {
    if (typeof args.checkIn !== "string" || !args.checkIn) return { error: "checkIn_required" };
    const checkIn = isoDate(args.checkIn, "checkIn");
    const checkOut = typeof args.checkOut === "string" && args.checkOut
      ? isoDate(args.checkOut, "checkOut")
      : checkOutAfter(checkIn, Number(args.nights ?? 1) || 1);
    const { offers } = await getInventoryProvider().searchHotels({
      city: String(args.city),
      checkIn,
      checkOut,
      rooms: Math.max(1, Number(args.rooms ?? 1)),
    });
    const trip = tripFor(args, ctx);
    const policyCtx = searchPolicyContext(args, trip);
    const destinations = searchDestinations(args, trip);
    const hotels = offers.map((offer) => ({
      ...offer,
      destination: destinationNotice(destinations, offer.city),
      policy: policyCtx ? evaluateOfferForTrip(itemFromHotelOffer(offer), otherLegsFor(trip, "hotel"), policyCtx, trip) : null,
    }));
    if (trip) recordIssuedOffers(trip, "hotel", offers);
    return { count: hotels.length, hotels, targetPrice: hotelTargetPrice(offers, policyCtx?.hotelCaps ?? (trip ? hotelCapsForTrip(trip) : null)) };
  },
};

/* ============================================================ */
/* Policy + approval tools                                       */
/* ============================================================ */

/** Legacy verdict names kept for existing callers (runner self-service check, stage prompts). */
const legacyVerdict: Record<PolicyOutcome, "pass" | "warn" | "fail"> = { within: "pass", "approval-required": "warn", over: "fail" };

/**
 * evaluate_policy — the trip's cart against the shared rule set in
 * lib/policy/rules.ts, the same rules each search option is labelled with.
 * With a trip (run context or tripId) the cart legs are judged; without one, a
 * single flight described by cabin / sectorMinutes and the total.
 */
const evaluatePolicy: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "evaluate_policy",
      description:
        "Run the travel policy against a draft trip. Returns one result per rule (outcome within | over | approval-required, overByZar, message), the overall outcome, legacy pass/warn/fail verdicts and the routing recommendation.",
      parameters: {
        type: "object",
        properties: {
          travellerId: { type: "string" },
          totalZar: { type: "number", description: "Cart total; ignored when the trip's cart is known." },
          costCentreId: { type: "string" },
          cabin: { type: "string", enum: ["eco", "premium-eco", "biz"], default: "eco" },
          sectorMinutes: { type: "number", description: "Longest leg duration in minutes." },
          paxCount: { type: "integer", default: 1 },
          tripId: { type: "string", description: "Trip whose cart to evaluate; defaults to the run's trip." },
        },
        required: ["travellerId", "totalZar", "costCentreId"],
      },
    },
  },
  handler: (args, ctx) => {
    const traveller = db.state.users.find((u) => u.id === String(args.travellerId));
    const cc = db.state.costCentres.find((c) => c.id === String(args.costCentreId));
    const pax = Math.max(1, Number(args.paxCount ?? 1));
    if (!traveller || !cc) return { error: "unknown_traveller_or_cc" };
    const trip = tripFor(args, ctx);
    const policyCtx = policyContextFor(traveller.id, cc.id, trip)!;

    const quoted = trip?.bookings.filter((b) => b.kind === "flight" || b.kind === "hotel") ?? [];
    let evaluation: PolicyEvaluation;
    let total: number;
    if (trip && quoted.length) {
      // Same items and total as submission (lib/policy/justification.ts).
      const items = trip.bookings.map((leg) => itemFromLeg(leg, trip));
      total = items.reduce((sum, item) => sum + item.amountZar, 0);
      evaluation = evaluateCart(items, policyCtx, total);
    } else {
      total = Number(args.totalZar ?? 0);
      const flight: PolicyItem = { kind: "flight", vendor: "the selected carrier", amountZar: total, cabin: String(args.cabin ?? "eco"), durationMinutes: Number(args.sectorMinutes ?? 0) };
      evaluation = evaluateCart([flight], policyCtx, total);
    }

    const rules = evaluation.results.map((r) => ({ id: r.ruleId, verdict: legacyVerdict[r.outcome], reason: r.message, ...(r.itemIndex !== undefined ? { itemIndex: r.itemIndex } : {}) }));
    const exceptions = evaluation.results.filter((r) => r.outcome !== "within").length;
    const cap = TIER_CAP[traveller.tier] ?? 0;
    const group = pax >= 3;
    const route =
      exceptions > 0 || total > cap
        ? group
          ? "FLOW-group"
          : traveller.tier >= 3
            ? "FLOW-international"
            : "FLOW-manager"
        : total <= 12000 && traveller.tier <= 2
          ? "FLOW-self-cap"
          : "FLOW-manager";

    return {
      outcome: evaluation.outcome,
      results: evaluation.results,
      totalZar: total,
      rules,
      overallVerdict: evaluation.outcome === "within" ? "pass" : "warn",
      routeFlowId: route,
      destination: trip ? destinationNoticeForTrip(trip) : null,
    };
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
    // Approvers come from the organisation's approval settings, never a fixed person.
    let approverId: string;
    try {
      approverId = approverForRole(traveller, nextStep.kind as ApproverRole).id;
    } catch (error) {
      if (error instanceof ApprovalRoutingError) return { error: error.code, message: error.message };
      throw error;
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
    const totalVatZar = sumZar(valid.map((v) => v.vatZar));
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
/* Pipeline write tools — reservation and payment go through       */
/* lib/providers (demo provider today; never a real supplier).    */
/* ============================================================ */

/** Helper: locate a booking on a trip by kind + optional vendor match. */
function findBooking(trip: Trip, kind: string, vendor?: string) {
  return trip.bookings.find(
    (b) => b.kind === kind && (!vendor || b.vendor.toLowerCase().includes(vendor.toLowerCase())),
  );
}

/** Reserve one cart leg through the shared fulfilment path (approval check first). */
async function reserveLeg(
  args: Record<string, unknown>,
  kind: "flight" | "hotel" | "ground",
  vendor?: string,
): Promise<{ error: string } | { reference: string; vendor: string; amountZar: number }> {
  const trip = db.state.trips.find((t) => t.id === String(args.tripId));
  if (!trip) return { error: "trip_not_found" };
  const booking = findBooking(trip, kind, vendor);
  await reserveBookings(trip, booking ? [booking] : []);
  if (!booking?.reference) return { error: `no_${kind}_in_cart` };
  return { reference: booking.reference, vendor: booking.vendor, amountZar: booking.amountZar };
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
  handler: async (args) => {
    const leg = await reserveLeg(args, "flight", args.vendor as string | undefined);
    if ("error" in leg) return leg;
    return { pnr: leg.reference, vendor: leg.vendor, amountZar: leg.amountZar };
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
  handler: async (args) => {
    const leg = await reserveLeg(args, "hotel");
    if ("error" in leg) return leg;
    return { confirmation: leg.reference, vendor: leg.vendor, amountZar: leg.amountZar };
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
  handler: async (args) => {
    const leg = await reserveLeg(args, "ground");
    if ("error" in leg) return leg;
    return { voucher: leg.reference, vendor: leg.vendor, amountZar: leg.amountZar };
  },
};

/**
 * propose_cart — used by the PLAN stage agent (and SEARCH when re-quoting) to
 * write its chosen itinerary back to the trip BEFORE booking. Every flight and
 * hotel must name an offerId returned by search_flights / search_hotels; the
 * price, schedule and dates come from that offer, never from the caller.
 * Expired or unknown offers are refused and the cart is left unchanged.
 *
 * Replaces the cart's flight and hotel legs; legs that search cannot quote
 * (ground, visa) are kept as they are. Sets trip.totalZar and the initial cap;
 * once a cap exists, re-quotes preserve it for drift checks.
 */
const proposeCart: ToolDef = {
  schema: {
    type: "function",
    function: {
      name: "propose_cart",
      description:
        "Write the chosen flights and hotel to the trip so the approver sees the real route and cost. Pass only offerId values returned by search_flights / search_hotels in this conversation; prices and times are taken from those offers. Replaces previous flight/hotel legs. Bookings stay 'draft' until the Book stage.",
      parameters: {
        type: "object",
        properties: {
          flights: {
            type: "array",
            description: "1 or 2 flight offers (outbound + return), in travel order. Empty if no flight needed.",
            items: {
              type: "object",
              properties: {
                offerId: { type: "string", description: "offerId of a fare from search_flights." },
              },
              required: ["offerId"],
            },
          },
          hotel: {
            type: "object",
            description: "Hotel offer. Omit if same-day return (no overnight).",
            properties: {
              offerId: { type: "string", description: "offerId of a hotel from search_hotels." },
            },
            required: ["offerId"],
          },
        },
      },
    },
  },
  handler: async (args, ctx) => {
    const tripId = ctx?.tripId ?? (args.tripId as string | undefined);
    if (!tripId) return { error: "no_trip_context" };
    const trip = db.state.trips.find((t) => t.id === tripId);
    if (!trip) return { error: "trip_not_found" };

    assertCartEditable(trip);

    const flightIds = (Array.isArray(args.flights) ? args.flights : []).map((f) => (f as Record<string, unknown>)?.offerId);
    const hotelArg = args.hotel as Record<string, unknown> | null | undefined;
    const hotelId = hotelArg ? hotelArg.offerId : undefined;
    if (args.ground !== undefined) return { error: "ground_not_quotable", message: "Ground transport has no searchable offers; leave it out." };
    if (flightIds.some((id) => typeof id !== "string" || !id) || (hotelArg && (typeof hotelId !== "string" || !hotelId))) {
      return { error: "offer_id_required", message: "Each flight and hotel needs an offerId from search_flights / search_hotels." };
    }

    const inventory = getInventoryProvider();
    const now = providerNowMs();
    const resolve = async <K extends "flight" | "hotel">(offerId: string, kind: K) => {
      const found = await inventory.getOffer(offerId);
      if (!found || found.kind !== kind) return { error: "unknown_offer", offerId };
      if (Date.parse(found.offer.quoteExpiresAt) <= now) return { error: "offer_expired", offerId, quoteExpiresAt: found.offer.quoteExpiresAt };
      return { offer: found.offer as K extends "flight" ? FlightOffer : HotelOffer };
    };

    const ctxVat = { origin: trip.origin, destination: trip.destination };
    const bookings: Trip["bookings"] = [];
    for (const offerId of flightIds as string[]) {
      const found = await resolve(offerId, "flight");
      if ("error" in found) return found;
      bookings.push(legFromFlightOffer(found.offer, ctxVat));
    }
    if (typeof hotelId === "string") {
      const found = await resolve(hotelId, "hotel");
      if ("error" in found) return found;
      bookings.push(legFromHotelOffer(found.offer, ctxVat));
    }
    // Legs search cannot quote (ground, visa) stay as they were.
    bookings.push(...trip.bookings.filter((b) => b.kind !== "flight" && b.kind !== "hotel"));

    trip.bookings = bookings;
    trip.totalZar = bookings.reduce((s, b) => s + b.amountZar, 0);
    trip.approvedCapZar ??= trip.totalZar;
    refreshTripPolicy(trip);
    trip.updatedAt = new Date().toISOString();

    appendAudit({
      orgId: trip.orgId,
      actorId: ctx?.actorId ?? "ai",
      actorKind: "ai",
      action: "trip:cart:proposed",
      subjectKind: "trip",
      subjectId: trip.id,
      payload: {
        legCount: bookings.length,
        totalZar: trip.totalZar,
        vatZar: sumZar(bookings.map((b) => b.vatZar)),
        offers: bookings.filter((b) => b.offerId).map((b) => ({ kind: b.kind, offerId: b.offerId, quoteExpiresAt: b.quoteExpiresAt, source: b.source })),
      },
    });

    return {
      tripId: trip.id,
      legCount: bookings.length,
      totalZar: trip.totalZar,
      bookings: bookings.map((b) => ({ kind: b.kind, vendor: b.vendor, amountZar: b.amountZar, vatZar: b.vatZar, offerId: b.offerId, quoteExpiresAt: b.quoteExpiresAt, source: b.source })),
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
  handler: async (args) => {
    const trip = db.state.trips.find((t) => t.id === String(args.tripId));
    if (!trip) return { error: "trip_not_found" };
    const payment = await settleTripPayment(trip);
    return { reference: payment.reference, chargedZar: payment.chargedZar };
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
      deliveredAt: businessNowIso(),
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
