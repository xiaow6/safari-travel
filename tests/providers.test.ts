/**
 * Provider boundary unit tests.
 *
 * Covers the demo InventoryProvider / ReservationProvider / PaymentProvider contracts and the shared
 * fulfilment path (lib/providers/fulfilment.ts) that both the agent tools and
 * the pipeline runner use. In-memory only: no store file, no network.
 */
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import type { BookingLeg, Trip } from "../lib/db/schema";

process.env.SAFIRI_AI_MODE = "demo";
process.env.SAFIRI_DATA_FILE = ":memory:";

let providers: typeof import("../lib/providers");
let fulfilment: typeof import("../lib/providers/fulfilment");
let demoInventory: typeof import("../lib/providers/demo/inventory");
let demoReservation: typeof import("../lib/providers/demo/reservation");
let demoPayment: typeof import("../lib/providers/demo/payment");
let demoReference: typeof import("../lib/agents/demo-reference").demoReference;

const originalFetch = globalThis.fetch;
let networkCalls = 0;

before(async () => {
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("provider tests must not use the network");
  };
  providers = await import("../lib/providers");
  fulfilment = await import("../lib/providers/fulfilment");
  demoInventory = await import("../lib/providers/demo/inventory");
  demoReservation = await import("../lib/providers/demo/reservation");
  demoPayment = await import("../lib/providers/demo/payment");
  ({ demoReference } = await import("../lib/agents/demo-reference"));
});

after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(networkCalls, 0, "demo providers make no network requests");
});

const FIXED_NOW = Date.parse("2026-09-15T09:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function leg(kind: BookingLeg["kind"], vendor: string, amountZar: number, extra: Partial<BookingLeg> = {}): BookingLeg {
  return { kind, vendor, amountZar, vatZar: 0, status: "draft", metadata: {}, ...extra };
}

/** A legacy-shaped trip (no approvalWorkflow) that passes the booking check. */
function trip(bookings: BookingLeg[], extra: Partial<Trip> = {}): Trip {
  const total = bookings.reduce((sum, b) => sum + b.amountZar, 0);
  return {
    id: "TRIP-provider-test",
    orgId: "ORG-test",
    pattern: "01",
    ownerId: "USR-test",
    travellerIds: ["USR-test", "USR-other"],
    destination: "Cape Town",
    startDate: "2026-09-20T09:00:00.000Z",
    endDate: "2026-09-22T09:00:00.000Z",
    costCentreId: "CC-test",
    status: "approved",
    stage: "book",
    totalZar: total,
    approvedCapZar: total,
    bookings,
    approvals: [],
    createdAt: "2026-09-15T09:00:00.000Z",
    updatedAt: "2026-09-15T09:00:00.000Z",
    ...extra,
  };
}

describe("provider entry point", () => {
  it("returns the demo implementations, one instance each", () => {
    const inventory = providers.getInventoryProvider();
    const reservation = providers.getReservationProvider();
    const payment = providers.getPaymentProvider();
    assert.deepEqual([inventory.id, reservation.id, payment.id], ["demo", "demo", "demo"]);
    assert.equal(providers.getInventoryProvider(), inventory);
    assert.equal(providers.getReservationProvider(), reservation);
    assert.equal(providers.getPaymentProvider(), payment);
  });

  it("selects search, reservation and payment as separate objects", () => {
    const inventory: object = providers.getInventoryProvider();
    const reservation: object = providers.getReservationProvider();
    assert.notEqual(inventory, reservation);
    assert.ok(!("reserve" in inventory), "search providers carry no booking capability");
    assert.ok(!("searchFlights" in reservation), "reservation providers carry no search capability");
  });

  it("lets a read-only search source stand in without touching reservation or payment", async () => {
    // A minimal search-only implementation, as an open-data source would be.
    const openData: import("../lib/providers").InventoryProvider = {
      id: "open-data-stub",
      async searchFlights() {
        return { offers: [{ carrier: "Test Air", flightCode: "TA1", from: "JNB", to: "CPT", depTime: "08:00", arrTime: "10:05",
          departureDate: "2026-09-22", arrivalDate: "2026-09-22", arrivalDayOffset: 0,
          departureAt: "2026-09-22T08:00:00+02:00", arrivalAt: "2026-09-22T10:05:00+02:00",
          departureTimeZone: "Africa/Johannesburg", arrivalTimeZone: "Africa/Johannesburg",
          durationMinutes: 125, classCabin: "eco", pricePerSeatZar: 1000, seatsAvailable: 9, passengers: 1, totalForPaxZar: 1000,
          offerId: "od-1", quotedAt: "2026-09-15T09:00:00.000Z", quoteExpiresAt: "2026-09-15T10:00:00.000Z", source: "demo",
          supplierPrice: { amount: 55, currency: "USD" } }] };
      },
      async searchHotels() { return { offers: [] }; },
      async getOffer() { return undefined; },
    };
    const { offers } = await openData.searchFlights({ origin: "JNB", destination: "CPT", passengers: 1, cabin: "eco", departureDate: "2026-09-22" });
    assert.equal(offers[0].offerId, "od-1");
    assert.equal(providers.getReservationProvider().id, "demo");
    assert.equal(providers.getPaymentProvider().id, "demo");
  });
});

describe("demo InventoryProvider", () => {
  let clock = FIXED_NOW;
  const travel = () => demoInventory.createDemoInventoryProvider({ now: () => clock });
  const DATE = "2026-09-22";

  it("returns curated flights ordered by B-BBEE level then price, with pax totals", async () => {
    const { offers } = await travel().searchFlights({ origin: "jnb", destination: "cpt", passengers: 5, cabin: "eco", departureDate: DATE });
    assert.deepEqual(offers.map((o) => o.flightCode), ["FA213", "SA325", "JE173"]);
    for (const offer of offers) {
      assert.equal(offer.totalForPaxZar, offer.pricePerSeatZar * 5);
      assert.equal(offer.passengers, 5);
      assert.ok(offer.seatsAvailable >= 5);
      assert.equal(offer.source, "demo", "every demo offer is labelled as simulated");
    }
  });

  it("dates every flight offer with zoned departure and arrival times", async () => {
    const { offers } = await travel().searchFlights({ origin: "JNB", destination: "CPT", passengers: 1, cabin: "eco", departureDate: "2026-09-22T09:00:00.000Z" });
    const fa213 = offers.find((o) => o.flightCode === "FA213")!;
    assert.equal(fa213.departureDate, DATE, "a full timestamp is reduced to its date");
    assert.equal(fa213.arrivalDate, DATE);
    assert.equal(fa213.arrivalDayOffset, 0);
    assert.equal(fa213.depTime, "07:25", "the HH:MM fields stay for existing screens");
    assert.equal(fa213.departureAt, "2026-09-22T07:25:00+02:00");
    assert.equal(fa213.arrivalAt, "2026-09-22T09:35:00+02:00");
    assert.equal(fa213.departureTimeZone, "Africa/Johannesburg");
    assert.equal(fa213.arrivalTimeZone, "Africa/Johannesburg");
  });

  it("puts an overnight arrival on the next day, in the arrival airport's zone", async () => {
    const { offers } = await travel().searchFlights({ origin: "LOS", destination: "JNB", passengers: 1, cabin: "biz", departureDate: "2026-09-24" });
    const sa61 = offers.find((o) => o.flightCode === "SA61")!;
    assert.equal(sa61.departureAt, "2026-09-24T22:50:00+01:00", "Lagos is UTC+1");
    assert.equal(sa61.arrivalDate, "2026-09-25");
    assert.equal(sa61.arrivalDayOffset, 1);
    assert.equal(sa61.arrivalAt, "2026-09-25T03:30:00+02:00");
    const london = await travel().searchFlights({ origin: "JNB", destination: "LHR", passengers: 1, cabin: "biz", departureDate: "2026-12-01" });
    for (const offer of london.offers) {
      assert.match(offer.arrivalAt, /\+00:00$/, "London is UTC+0 in December");
      assert.ok(Date.parse(offer.arrivalAt) > Date.parse(offer.departureAt), "arrival is after departure");
      assert.equal(offer.arrivalDate, offer.arrivalAt.slice(0, 10));
    }
  });

  it("requires valid dates", async () => {
    await assert.rejects(travel().searchFlights({ origin: "JNB", destination: "CPT", passengers: 1, cabin: "eco", departureDate: "22/09/2026" }), /departureDate/);
    await assert.rejects(travel().searchFlights({ origin: "JNB", destination: "CPT", passengers: 1, cabin: "eco", departureDate: DATE, returnDate: "2026-09-20" }), /returnDate/);
    await assert.rejects(travel().searchHotels({ city: "CPT", checkIn: DATE, checkOut: DATE, rooms: 1 }), /checkOut/);
  });

  it("issues stable offer ids for the same query and different ids for different queries", async () => {
    const query = { origin: "JNB", destination: "CPT", passengers: 5, cabin: "eco" as const, departureDate: DATE };
    const first = await travel().searchFlights(query);
    const second = await travel().searchFlights(query);
    assert.deepEqual(second, first, "repeating a search repeats every offer, ids included");
    assert.equal(new Set(first.offers.map((o) => o.offerId)).size, first.offers.length, "offers in one result have distinct ids");
    const otherDate = await travel().searchFlights({ ...query, departureDate: "2026-09-23" });
    const otherPax = await travel().searchFlights({ ...query, passengers: 4 });
    for (const other of [otherDate, otherPax]) {
      assert.equal(other.offers.some((o) => first.offers.some((f) => f.offerId === o.offerId)), false);
    }
    const hotelQuery = { city: "CPT", checkIn: DATE, checkOut: "2026-09-24", rooms: 3 };
    assert.deepEqual(await travel().searchHotels(hotelQuery), await travel().searchHotels(hotelQuery));
  });

  it("stamps quotes from the business clock with a one-day validity", async () => {
    const { offers } = await travel().searchFlights({ origin: "JNB", destination: "DUR", passengers: 1, cabin: "eco", departureDate: DATE });
    for (const offer of offers) {
      assert.equal(offer.quotedAt, new Date(FIXED_NOW).toISOString());
      assert.equal(offer.quoteExpiresAt, new Date(FIXED_NOW + DAY_MS).toISOString());
      assert.equal(demoInventory.DEMO_QUOTE_TTL_MS, DAY_MS);
    }
    clock = FIXED_NOW + 25 * 60 * 1000;
    const sameHour = await travel().searchFlights({ origin: "JNB", destination: "DUR", passengers: 1, cabin: "eco", departureDate: DATE });
    assert.deepEqual(sameHour.offers.map((o) => o.offerId), offers.map((o) => o.offerId), "quotes are stable within the hour");
    clock = FIXED_NOW + 2 * DAY_MS;
    const later = await travel().searchFlights({ origin: "JNB", destination: "DUR", passengers: 1, cabin: "eco", departureDate: DATE });
    assert.equal(later.offers[0].quotedAt, new Date(FIXED_NOW + 2 * DAY_MS).toISOString());
    assert.notEqual(later.offers[0].offerId, offers[0].offerId, "a new quote time gives a new offer id");
    assert.deepEqual(later.offers.map((o) => o.totalForPaxZar), offers.map((o) => o.totalForPaxZar), "demo prices do not depend on the quote time");
    clock = FIXED_NOW;
  });

  it("looks up an issued offer as originally quoted and rejects unknown ids", async () => {
    const { offers } = await travel().searchFlights({ origin: "JNB", destination: "NBO", passengers: 2, cabin: "eco", departureDate: DATE });
    clock = FIXED_NOW + 3 * DAY_MS;
    const found = await travel().getOffer(offers[1].offerId);
    clock = FIXED_NOW;
    assert.deepEqual(found, { kind: "flight", offer: offers[1] }, "lookup returns the original quote, even after it expired");
    const hotels = await travel().searchHotels({ city: "CPT", checkIn: DATE, checkOut: "2026-09-24", rooms: 3 });
    assert.deepEqual(await travel().getOffer(hotels.offers[2].offerId), { kind: "hotel", offer: hotels.offers[2] });
    for (const bad of ["", "od-1", offers[0].offerId.replace(/\.[A-Z0-9]+\.q/, ".ZZ999.q"), "demo.fl.JNB.CPT.20260230.eco.1.FA213.q2026091509"]) {
      assert.equal(await travel().getOffer(bad), undefined, `unknown offer: ${bad}`);
    }
  });

  it("excludes curated fares without enough seats", async () => {
    const { offers } = await travel().searchFlights({ origin: "JNB", destination: "CPT", passengers: 7, cabin: "eco", departureDate: DATE });
    assert.ok(!offers.some((o) => o.flightCode === "JE173"), "Mango JE173 has only 6 seats");
  });

  it("falls back to deterministic generated inventory for other city pairs", async () => {
    const query = { origin: "JNB", destination: "NBO", passengers: 2, cabin: "eco" as const, departureDate: DATE };
    const first = await travel().searchFlights(query);
    const second = await travel().searchFlights(query);
    assert.ok(first.offers.length > 0);
    assert.deepEqual(first, second, "generated inventory is reproducible");
    for (const offer of first.offers) assert.equal(offer.totalForPaxZar, offer.pricePerSeatZar * 2);
  });

  it("returns curated hotels with stay totals and policy flag", async () => {
    const { offers } = await travel().searchHotels({ city: "CPT", checkIn: DATE, checkOut: "2026-09-24", rooms: 3 });
    assert.deepEqual(offers.map((o) => o.name), ["Radisson Red V&A", "Protea Hotel Sea Point", "The Westin Cape Town"]);
    for (const offer of offers) {
      assert.equal(offer.totalForStayZar, offer.perNightZar * 2 * 3);
      assert.equal(offer.nights, 2, "nights follow from the stay dates");
      assert.equal(offer.rooms, 3);
      assert.equal(offer.withinPolicy, true);
      assert.deepEqual([offer.checkIn, offer.checkOut, offer.timeZone], [DATE, "2026-09-24", "Africa/Johannesburg"]);
      assert.equal(offer.source, "demo");
    }
  });

  it("generates hotels for cities outside the curated catalogue", async () => {
    const { offers } = await travel().searchHotels({ city: "LHR", checkIn: DATE, checkOut: "2026-09-23", rooms: 1 });
    assert.ok(offers.length > 0);
    for (const offer of offers) assert.equal(offer.totalForStayZar, offer.perNightZar);
  });
});

describe("demo ReservationProvider", () => {
  const travel = () => demoReservation.createDemoReservationProvider({ now: () => FIXED_NOW });
  const request = (kind: BookingLeg["kind"], legIndex = 0) => ({
    tripId: "TRIP-1", legIndex, kind, vendor: "Vendor", amountZar: 1000,
    travellerIds: ["USR-test"], idempotencyKey: `k-${legIndex}`,
  });

  it("holds with a stable, kind-prefixed reference and a one-day expiry", async () => {
    const result = await travel().reserve(request("flight"));
    assert.equal(result.status, "held");
    assert.equal(result.reference, demoReference("PNR", "TRIP-1", 0, "Vendor", 1000));
    assert.equal(result.holdExpiresAt, new Date(FIXED_NOW + DAY_MS).toISOString());
    assert.equal(demoReservation.DEMO_HOLD_TTL_MS, DAY_MS);
    assert.equal(travel().holdTtlMs, DAY_MS);
    assert.deepEqual(await travel().reserve(request("flight")), result, "repeating a reservation is reproducible");
  });

  it("uses HTL for hotels and GRD for everything else", async () => {
    assert.match((await travel().reserve(request("hotel"))).reference, /^HTL-[0-9A-F]{12}$/);
    assert.match((await travel().reserve(request("ground"))).reference, /^GRD-[0-9A-F]{12}$/);
    assert.match((await travel().reserve(request("visa"))).reference, /^GRD-[0-9A-F]{12}$/);
  });

  it("gives different legs and trips different references", async () => {
    const a = await travel().reserve(request("flight", 0));
    const b = await travel().reserve(request("flight", 1));
    const c = await travel().reserve({ ...request("flight", 0), tripId: "TRIP-2" });
    assert.notEqual(a.reference, b.reference);
    assert.notEqual(a.reference, c.reference);
  });

  it("cancels by reference", async () => {
    const result = await travel().cancel({ tripId: "TRIP-1", kind: "hotel", reference: "HTL-ABC", idempotencyKey: "c" });
    assert.equal(result.reference, "HTL-ABC");
    assert.equal(result.status, "cancelled");
    assert.ok(result.cancelledAt && !Number.isNaN(Date.parse(result.cancelledAt)));
  });
});

describe("demo PaymentProvider", () => {
  it("settles ZAR charges with a stable reference on the demo card", async () => {
    const payment = demoPayment.createDemoPaymentProvider({ findRecorded: () => undefined });
    const result = await payment.charge({ tripId: "TRIP-1", amount: { amount: 29860, currency: "ZAR" }, idempotencyKey: "p" });
    assert.equal(result.status, "settled");
    assert.equal(result.reference, demoReference("CHG", "TRIP-1", 29860));
    assert.deepEqual(result.amount, { amount: 29860, currency: "ZAR" });
    assert.equal(result.cardLast4, demoPayment.DEMO_CARD_LAST4);
    assert.ok(result.settledAt && !Number.isNaN(Date.parse(result.settledAt)));
  });

  it("rejects non-ZAR charges", async () => {
    const payment = demoPayment.createDemoPaymentProvider({ findRecorded: () => undefined });
    await assert.rejects(payment.charge({ tripId: "T", amount: { amount: 10, currency: "USD" }, idempotencyKey: "p" }), /ZAR only/);
  });

  it("looks up recorded payments and reports unknown references as undefined", async () => {
    const record = { chargedZar: 1840, cardLast4: "4242", settledAt: "2026-09-15T09:00:00.000Z", reference: "CHG-KNOWN" };
    const payment = demoPayment.createDemoPaymentProvider({ findRecorded: (ref) => (ref === record.reference ? record : undefined) });
    assert.deepEqual(await payment.getPayment("CHG-KNOWN"), {
      reference: "CHG-KNOWN", status: "settled", amount: { amount: 1840, currency: "ZAR" },
      settledAt: record.settledAt, cardLast4: "4242",
    });
    assert.equal(await payment.getPayment("CHG-UNKNOWN"), undefined);
  });
});

describe("shared fulfilment path", () => {
  it("reserves only unreserved legs and keeps a planned flight number", async () => {
    const flight = leg("flight", "FlySafair", 2580, { reference: "FA213" });
    const hotel = leg("hotel", "Radisson Red V&A", 5360);
    const held = leg("ground", "Bolt", 400, { status: "held", reference: "GRD-EXISTING", heldUntil: "2026-09-16T09:00:00.000Z" });
    const t = trip([flight, hotel, held]);
    const reserved = await fulfilment.reserveBookings(t);
    assert.deepEqual(reserved, [flight, hotel]);
    assert.equal(flight.reference, demoReference("PNR", t.id, 0, "FlySafair", 2580));
    assert.equal(flight.metadata.flightCode, "FA213");
    assert.equal(flight.status, "held");
    assert.equal(hotel.reference, demoReference("HTL", t.id, 1, "Radisson Red V&A", 5360));
    assert.ok(hotel.heldUntil);
    assert.equal(held.reference, "GRD-EXISTING", "an existing hold is not replaced");
    assert.deepEqual(await fulfilment.reserveBookings(t), [], "a second pass reserves nothing");
  });

  it("passes the leg's offer to the supplier and records its source in the booking audit", async () => {
    const { db } = await import("../lib/db/store");
    const seen: Array<string | undefined> = [];
    const reservation = providers.getReservationProvider();
    const original = reservation.reserve;
    reservation.reserve = async (request) => { seen.push(request.offerId); return original.call(reservation, request); };
    try {
      const quoted = leg("flight", "FlySafair", 2580, {
        offerId: "demo.fl.JNB.CPT.20260922.eco.2.FA213.q20260915T09", source: "demo",
        quotedAt: "2026-09-15T09:00:00.000Z", quoteExpiresAt: "2026-09-16T09:00:00.000Z",
      });
      const legacy = leg("hotel", "Radisson Red V&A", 5360, { metadata: { offerId: "legacy-offer" } });
      const t = trip([quoted, legacy], { id: "TRIP-audit-test" });
      await fulfilment.reserveBookings(t);
      assert.deepEqual(seen, [quoted.offerId, "legacy-offer"]);
      const entry = db.state.auditLog.filter((e) => e.subjectId === t.id && e.action === "booking:reserved").at(-1);
      assert.ok(entry, "reservation is audited");
      assert.deepEqual((entry.payload as { legs: unknown[] }).legs, [
        { legIndex: 0, kind: "flight", reference: quoted.reference, source: "demo", offerId: quoted.offerId, quotedAt: quoted.quotedAt, quoteExpiresAt: quoted.quoteExpiresAt },
        { legIndex: 1, kind: "hotel", reference: legacy.reference, source: null, offerId: "legacy-offer", quotedAt: null, quoteExpiresAt: null },
      ]);
    } finally {
      reservation.reserve = original;
    }
  });

  it("refuses reservation and payment before approval, without changing the trip", async () => {
    const cases: Array<[string, Partial<Trip>]> = [
      ["cancelled", { status: "cancelled", stage: "cancelled" }],
      ["pending reapproval", { dynamicReapprovalDeltaZar: 500 }],
      ["over cap", { approvedCapZar: 1000 }],
      ["missing approval", {
        approvalWorkflow: { kind: "single", round: 1, steps: [{ key: "approve", actorId: "USR-mgr", actorName: "Manager", roleLabel: "Manager" }] },
      }],
    ];
    for (const [label, change] of cases) {
      const t = trip([leg("flight", "SAA", 3000)], change);
      const before = structuredClone(t);
      await assert.rejects(fulfilment.reserveBookings(t), /not allowed/, `reserve: ${label}`);
      await assert.rejects(fulfilment.settleTripPayment(t), /not allowed/, `pay: ${label}`);
      assert.deepEqual(t, before, `${label}: trip unchanged`);
    }
  });

  it("charges the cart total once and confirms every non-cancelled leg", async () => {
    const draft = leg("flight", "SAA", 3000);
    const held = leg("hotel", "Radisson Sandton", 2900, { status: "held", reference: "HTL-X" });
    const cancelled = leg("ground", "Bolt", 100, { status: "cancelled" });
    const t = trip([draft, held, cancelled]);
    const record = await fulfilment.settleTripPayment(t);
    assert.equal(record.chargedZar, 6000);
    assert.equal(record.reference, demoReference("CHG", t.id, 6000));
    assert.equal(record.cardLast4, "4242");
    assert.deepEqual([draft.status, held.status, cancelled.status], ["confirmed", "confirmed", "cancelled"]);
    const again = await fulfilment.settleTripPayment(t);
    assert.equal(again, record, "an existing payment record is returned unchanged");
  });

  it("treats only drafts and unreferenced legs as needing a reservation", () => {
    assert.equal(fulfilment.needsReservation(leg("flight", "A", 1)), true);
    assert.equal(fulfilment.needsReservation(leg("flight", "A", 1, { reference: "FA1" })), true);
    assert.equal(fulfilment.needsReservation(leg("flight", "A", 1, { status: "held", reference: "PNR-1" })), false);
    assert.equal(fulfilment.needsReservation(leg("flight", "A", 1, { status: "confirmed", reference: "PNR-1" })), false);
  });
});
