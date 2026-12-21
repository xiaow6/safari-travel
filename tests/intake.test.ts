/**
 * Round 9 (pilot polish) of the pipeline: the local brief parser reads
 * ordinary dates (P1), the base city stands in for an unstated departure
 * (P2), a brief still being asked about shows only what is known (P3), the
 * prepared cart is in policy when it can be (P4), a waiting-for-reason hold
 * follows the cart (P5), purpose and narratives read as plain words (P6,
 * P7), flight offers carry stops, baggage and fare rules (P8), the calendar
 * choice (P9) and the delivered-booking check (P10). In-memory store,
 * network blocked, scripted assistant only.
 */
import { strict as assert } from "node:assert";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let runner: typeof import("../lib/pipeline/runner");
let demo: typeof import("../lib/pipeline/demo");
let clock: typeof import("../lib/pipeline/clock");
let calendar: typeof import("../lib/pipeline/calendar");
let intake: typeof import("../lib/parser/intake");
let tools: typeof import("../lib/agents/tools");
let inventory: typeof import("../lib/agents/inventory-gen");
let providers: typeof import("../lib/providers");
let ECONOMY: number;

const originalFetch = globalThis.fetch;
let networkCalls = 0;
// The demo calendar: Tuesday 15 September 2026.
const TODAY = "2026-09-15";
const NOW = new Date(`${TODAY}T09:00:00.000Z`);

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_CALENDAR;
  delete process.env.SAFIRI_DEMO_DATE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Round 9 tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  runner = await import("../lib/pipeline/runner");
  demo = await import("../lib/pipeline/demo");
  clock = await import("../lib/pipeline/clock");
  calendar = await import("../lib/pipeline/calendar");
  intake = await import("../lib/parser/intake");
  tools = await import("../lib/agents/tools");
  inventory = await import("../lib/agents/inventory-gen");
  providers = await import("../lib/providers");
  ({ ECONOMY_NIGHTLY_ZAR: ECONOMY } = await import("../lib/providers/demo/inventory"));
});

beforeEach(() => {
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_CALENDAR;
  clock.setBusinessClock();
  seed(42);
  store.db.bootstrapped = true;
});

afterEach(() => {
  clock.setBusinessClock();
  delete process.env.SAFIRI_AUTH_MODE;
  delete process.env.SAFIRI_CALENDAR;
});

after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(networkCalls, 0, "no network request was made");
});

const tx = <T>(fn: () => Promise<T> | T) => store.db.tx(fn);
const tripOf = (id: string) => store.db.state.trips.find((t) => t.id === id)!;
const userOf = (id: string) => store.db.state.users.find((u) => u.id === id)! as User & { baseCity?: string };
const orgOf = (id = "USR-sipho") => store.db.state.organizations.find((o) => o.id === userOf(id).orgId)! as (typeof store.db.state.organizations)[number] & { defaultBaseCity?: string };
const user = (content: string) => ({ role: "user" as const, content });
const asked = (content: string) => ({ role: "assistant" as const, content });
const parse = (turns: Parameters<typeof demo.parseDemoBrief>[0], ctx: Parameters<typeof demo.parseDemoBrief>[2] = {}) => demo.parseDemoBrief(turns, NOW, ctx);
const day = (value: string | undefined) => value?.slice(0, 10);
const ISO = /\b20\d{2}-\d{2}-\d{2}\b/;
const FIELD_NAMES = /\b(startDate|endDate|origin|destination|paxCount)\b|\(s\)/;

describe("P1 dates the local parser reads", () => {
  const phrases: Array<[string, string]> = [
    ["3 November", "2026-11-03"],
    ["3 Nov", "2026-11-03"],
    ["Nov 3", "2026-11-03"],
    ["3/11", "2026-11-03"],
    ["3rd of November 2026", "2026-11-03"],
    ["next Tuesday", "2026-09-22"],
    ["tomorrow", "2026-09-16"],
    ["Friday", "2026-09-18"],
    ["2026-11-03", "2026-11-03"],
  ];
  for (const [phrase, date] of phrases) {
    it(`"${phrase}" is ${date}`, () => {
      const mentions = intake.findDates(`Fly on ${phrase}`, TODAY).filter((m) => m.date);
      assert.equal(mentions.length, 1, JSON.stringify(mentions));
      assert.equal(mentions[0].date, date);
    });
  }

  it("a day and month already past this year is next year's", () => {
    assert.equal(intake.findDates("on 3 March", TODAY)[0].date, "2027-03-03");
  });

  it("\"from 3 to 5 November\" and \"Nov 3-5\" are a departure and a return", () => {
    for (const text of ["from 3 to 5 November", "Nov 3-5"]) {
      const [start, end] = intake.findDates(text, TODAY);
      assert.deepEqual([start.date, start.role, end.date, end.role], ["2026-11-03", "start", "2026-11-05", "end"], text);
    }
  });

  it("\"the 5th\" counts from the departure date", () => {
    assert.equal(intake.resolveDayOfMonth("2026-11-03", 5), "2026-11-05");
    assert.equal(intake.resolveDayOfMonth("2026-11-28", 5), "2026-12-05");
    const [bare] = intake.findDates("coming back on the 5th", TODAY);
    assert.deepEqual([bare.day, bare.role], [5, "end"]);
  });

  it("\"for two nights\" and its forms", () => {
    for (const [text, n] of [["for two nights", 2], ["3 nights", 3], ["a night", 1], ["overnight", 1], ["住两晚", 2]] as const) {
      assert.equal(intake.findNights(text), n, text);
    }
  });

  it("the walkthrough sentence is understood in one turn", () => {
    const r = parse([user("I need to go to Nairobi on 3 November for two nights to meet a supplier, coming back on the 5th")], { baseCity: "Johannesburg" });
    assert.equal(r.status, "complete");
    assert.deepEqual([r.brief.origin, r.brief.destination, day(r.brief.startDate), day(r.brief.endDate)], ["Johannesburg", "Nairobi", "2026-11-03", "2026-11-05"]);
  });

  it("answers \"3 November\" and then \"the 5th\" are accepted, and each reply says the date it understood", () => {
    const first = parse([user("I need to go to Nairobi to meet a supplier")], { baseCity: "Johannesburg" });
    assert.equal(first.status, "needs-clarification");
    const second = parse([user("I need to go to Nairobi to meet a supplier"), asked(first.status === "needs-clarification" ? first.question : ""), user("3 November")], { baseCity: "Johannesburg" });
    assert.equal(second.status, "needs-clarification");
    if (second.status !== "needs-clarification") return;
    assert.deepEqual(second.missing, ["endDate"]);
    assert.match(second.question, /departing Tuesday 3 November 2026/);
    const third = parse([user("I need to go to Nairobi to meet a supplier"), asked(first.status === "needs-clarification" ? first.question : ""), user("3 November"), asked(second.question), user("the 5th")], { baseCity: "Johannesburg" });
    assert.equal(third.status, "complete");
    assert.deepEqual([day(third.brief.startDate), day(third.brief.endDate)], ["2026-11-03", "2026-11-05"]);
  });

  it("relative words resolve against the business clock, not the computer's clock", () => {
    clock.setBusinessClock(() => Date.parse("2027-01-10T09:00:00.000Z"));
    const r = demo.parseDemoBrief([user("From Johannesburg to Cape Town tomorrow for two nights")]);
    assert.deepEqual([day(r.brief.startDate), day(r.brief.endDate)], ["2027-01-11", "2027-01-13"]);
  });

  it("a number of nights is not a number of travellers", () => {
    const r = parse([user("From Johannesburg to Durban on 3 November for 2 nights")]);
    assert.equal(r.brief.paxCount, 1);
    assert.equal(day(r.brief.endDate), "2026-11-05");
  });
});

describe("P2 base city", () => {
  it("reads User.baseCity, then Organization.defaultBaseCity, and ignores what it cannot place", () => {
    assert.equal(demo.baseCityFor("USR-sipho"), undefined, "no base city on file");
    orgOf().defaultBaseCity = "Durban";
    assert.equal(demo.baseCityFor("USR-sipho"), "Durban");
    userOf("USR-sipho").baseCity = "JNB";
    assert.equal(demo.baseCityFor("USR-sipho"), "Johannesburg");
    userOf("USR-sipho").baseCity = "Atlantis";
    assert.equal(demo.baseCityFor("USR-sipho"), "Durban", "an unknown value falls back to the organisation's");
  });

  it("the trip leaves from the base city, says so, and a named city still wins", async () => {
    userOf("USR-sipho").baseCity = "Johannesburg";
    const trip = await tx(() => runner.startTrip("I need to go to Cape Town on 3 November for two nights to meet a supplier", { initiatorId: "USR-sipho" }));
    assert.equal(trip.origin, "Johannesburg");
    assert.equal(trip.brief?.originFromBase, true);
    const plan = trip.stageOutputs!.find((o) => o.stage === "plan")!;
    assert.match(plan.dsl, /Leaving from Johannesburg, your base city/);
    const named = await tx(() => runner.startTrip("From Durban to Cape Town on 3 November for two nights", { initiatorId: "USR-sipho" }));
    assert.equal(named.origin, "Durban");
    assert.equal(named.brief?.originFromBase, undefined);
  });

  it("the person can change the assumed city by answering", () => {
    const first = parse([user("I need to go to Nairobi to meet a supplier")], { baseCity: "Johannesburg" });
    assert.equal(first.brief.origin, "Johannesburg");
    const changed = parse([user("I need to go to Nairobi to meet a supplier"), asked(first.status === "needs-clarification" ? first.question : ""), user("Actually from Cape Town, on 3 Nov for two nights")], { baseCity: "Johannesburg" });
    assert.equal(changed.status, "complete");
    assert.equal(changed.brief.origin, "Cape Town");
    assert.equal(changed.brief.originFromBase, undefined);
  });
});

describe("P3 a brief still being asked about", () => {
  it("shows only what is understood, in words, with no invented dates or field names", async () => {
    const trip = await tx(() => runner.startTrip("I need to go to Nairobi to meet a supplier", { initiatorId: "USR-sipho" }));
    assert.equal(trip.brief?.status, "needs-clarification");
    assert.deepEqual(trip.brief?.understood, { origin: undefined, destination: "Nairobi", startDate: undefined, endDate: undefined, paxCount: 1, originFromBase: undefined });
    assert.deepEqual(trip.brief?.missingLabels, ["departure city", "departure date", "return date"]);
    assert.doesNotMatch(trip.brief?.pendingQuestion ?? "", FIELD_NAMES);
    assert.doesNotMatch(trip.brief?.pendingQuestion ?? "", ISO);
    const answered = await tx(() => runner.clarifyTrip(trip.id, "From Johannesburg on 3 November"));
    assert.equal(answered.brief?.status, "needs-clarification");
    assert.equal(day(answered.brief?.understood?.startDate), "2026-11-03");
    assert.equal(answered.brief?.understood?.endDate, undefined);
    assert.deepEqual(answered.brief?.missingLabels, ["return date"]);
    assert.equal(answered.origin, "Johannesburg");
    const done = await tx(() => runner.clarifyTrip(trip.id, "the 5th"));
    assert.equal(done.brief?.status, "complete");
    assert.equal(done.brief?.understood, undefined);
    assert.deepEqual([day(done.startDate), day(done.endDate)], ["2026-11-03", "2026-11-05"]);
  });
});

describe("P4 an in-policy cart by default", () => {
  it("every city has a hotel at or under the economy rate (inside the usual R 2 400 default cap)", async () => {
    for (const city of inventory.CITIES) {
      const { offers } = await providers.getInventoryProvider().searchHotels({ city: city.iata, checkIn: "2026-11-03", checkOut: "2026-11-05", rooms: 1 });
      assert.ok(offers.some((o) => o.perNightZar <= ECONOMY), `${city.iata}: ${offers.map((o) => o.perNightZar).join(", ")}`);
      assert.ok(ECONOMY < 2_400);
    }
  });

  it("with the default cap of R 2 400, Nairobi's prepared cart is in policy and cheapest of the in-policy hotels", async () => {
    orgOf().hotelCaps = { defaultNightlyCapZar: 2_400, seasons: [], cities: [], updatedAt: new Date().toISOString(), updatedBy: "USR-sipho" };
    const trip = await tx(() => runner.startTrip("From Johannesburg to Nairobi on 3 November for two nights to meet a supplier", { initiatorId: "USR-sipho" }));
    const hotel = trip.bookings.find((b) => b.kind === "hotel")!;
    assert.equal(hotel.vendor, "ibis Styles Nairobi");
    assert.ok(trip.policy!.results.filter((r) => r.ruleId === "R06-hotel-band").every((r) => r.outcome === "within"));
    assert.equal(trip.submissionHold, undefined, "nothing to explain");
    assert.notEqual(trip.stage, "plan", "an in-policy plan is submitted without a reason");
  });

  it("a hotel the traveller names is used even when it is over the cap", async () => {
    orgOf().hotelCaps = { defaultNightlyCapZar: 2_400, seasons: [], cities: [], updatedAt: new Date().toISOString(), updatedBy: "USR-sipho" };
    const trip = await tx(() => runner.startTrip("From Johannesburg to Nairobi on 3 November for two nights, staying at the Marriott Nairobi", { initiatorId: "USR-sipho" }));
    assert.equal(trip.bookings.find((b) => b.kind === "hotel")!.vendor, "Marriott Nairobi");
    assert.equal(trip.stage, "plan");
    assert.equal(trip.submissionHold?.code, "policy_justification_required");
  });
});

describe("P5 the reason box follows the cart", () => {
  it("swapping to an in-policy hotel lifts the hold; a dearer one re-states it", async () => {
    orgOf().hotelCaps = { defaultNightlyCapZar: 2_400, seasons: [], cities: [], updatedAt: new Date().toISOString(), updatedBy: "USR-sipho" };
    const trip = await tx(() => runner.startTrip("From Johannesburg to Nairobi on 3 November for two nights, staying at the Marriott Nairobi", { initiatorId: "USR-sipho" }));
    const before = tripOf(trip.id).submissionHold!;
    assert.ok(before.results.some((r) => r.ruleId === "R06-hotel-band" && r.outcome === "over" && /Marriott Nairobi/.test(r.message)));
    const flights = tripOf(trip.id).bookings.filter((b) => b.kind === "flight").map((b) => ({ offerId: b.offerId }));
    const search = await tx(() => tools.callTool("search_hotels", { city: "NBO", checkIn: "2026-11-03", checkOut: "2026-11-05", rooms: 1, tripId: trip.id }, { actorId: "USR-sipho", tripId: trip.id }));
    const hotels = (search.result as { hotels: Array<{ name: string; offerId: string }> }).hotels;
    const pick = (name: string) => hotels.find((h) => h.name === name)!.offerId;

    await tx(() => tools.callTool("propose_cart", { tripId: trip.id, flights, hotel: { offerId: pick("Holiday Inn Nairobi") } }, { actorId: "USR-sipho", tripId: trip.id }));
    const smaller = tripOf(trip.id).submissionHold!;
    const r06 = smaller.results.find((r) => r.ruleId === "R06-hotel-band")!;
    assert.match(r06.message, /Holiday Inn Nairobi/, "the hold names the hotel now in the cart");
    assert.doesNotMatch(JSON.stringify(smaller.results), /Marriott/);
    assert.ok(r06.overByZar! < before.results.find((r) => r.ruleId === "R06-hotel-band")!.overByZar!);

    await tx(() => tools.callTool("propose_cart", { tripId: trip.id, flights, hotel: { offerId: pick("ibis Styles Nairobi") } }, { actorId: "USR-sipho", tripId: trip.id }));
    assert.equal(tripOf(trip.id).submissionHold, undefined, "nothing left to explain");
  });
});

describe("P6 purpose", () => {
  for (const [text, purpose] of [
    ["I need to go to Nairobi on 3 November for two nights to meet a supplier, coming back on the 5th", "Meet a supplier"],
    ["Fly from Johannesburg to Cape Town tomorrow, return Friday for the quarterly review", "Quarterly review"],
    ["Durban on Nov 3 to attend the FSCA workshop and back the same day", "Attend the FSCA workshop"],
    ["2030-09-17从约翰内斯堡去开普敦，下午五点前到，参加会议。", "参加会议"],
  ] as const) {
    it(`"${purpose}"`, () => assert.equal(intake.extractPurpose(text), purpose));
  }
  it("no reason found: nothing invented from the dates", () => {
    assert.equal(intake.extractPurpose("Nairobi on 3 November for two nights"), undefined);
  });
});

describe("P7 narratives in plain words", () => {
  it("plan and approval read without rule ids, \"(s)\" or ISO dates, and name who decides", async () => {
    orgOf().hotelCaps = { defaultNightlyCapZar: 2_400, seasons: [], cities: [], updatedAt: new Date().toISOString(), updatedBy: "USR-sipho" };
    const trip = await tx(() => runner.startTrip("From Johannesburg to Nairobi on 3 November for two nights, staying at the Marriott Nairobi", { initiatorId: "USR-sipho" }));
    const plan = tripOf(trip.id).stageOutputs!.find((o) => o.stage === "plan")!.dsl;
    assert.match(plan, /I prepared a trip for 1 traveller to .*, 3 – 5 November 2026\./);
    const submitted = await tx(() => runner.advanceTrip(trip.id, "confirm-plan", { actorId: "USR-sipho", justification: "The supplier's plant is next to this hotel." }));
    const approve = submitted.stageOutputs!.filter((o) => o.stage === "approve").at(-1)!.dsl;
    for (const text of [plan, approve]) {
      assert.doesNotMatch(text, /R0\d-|\(s\)|room-night\(s\)/, text);
      assert.doesNotMatch(text.replace(/<safiri:[^>]+>/g, ""), ISO, text);
    }
    assert.match(approve, /Hotel rate: Marriott Nairobi: R [\d\s\u00a0\u202f,]+ for 2 room-nights is over the Nairobi hotel limit of R 4[\s\u00a0\u202f,]800 \(R 2[\s\u00a0\u202f,]400 a night\) \(over by R/);
    const approver = submitted.approvalWorkflow!.steps.find((s) => s.key === "approve")!.actorName;
    assert.match(approve, new RegExp(`Waiting for ${approver} to approve`));
    assert.doesNotMatch(approve, /Your approval is required/);
  });

  it("the plural helper and the date ranges", () => {
    assert.equal(intake.plural(1, "traveller"), "1 traveller");
    assert.equal(intake.plural(5, "traveller"), "5 travellers");
    assert.equal(intake.humanDateRange("2026-11-30", "2026-12-02"), "30 November – 2 December 2026");
    assert.equal(intake.humanDate("2026-11-03T09:00:00.000Z"), "Tuesday 3 November 2026");
  });
});

describe("P8 flight offers", () => {
  it("each offer carries baggage and change/refund rules; long-haul has a one-stop option; durations vary", async () => {
    const inv = providers.getInventoryProvider();
    const { offers: london } = await inv.searchFlights({ origin: "JNB", destination: "LHR", passengers: 1, cabin: "eco", departureDate: "2026-11-03" });
    for (const o of london) {
      assert.ok(o.baggage && o.fareRules?.summary, o.flightCode);
      assert.equal(typeof o.stops, "number");
    }
    const oneStop = london.filter((o) => o.stops === 1);
    assert.ok(oneStop.length >= 1, london.map((o) => `${o.carrier}:${o.stops}`).join(", "));
    for (const o of oneStop) {
      assert.ok(o.via && !["JNB", "LHR"].includes(o.via));
      assert.ok(o.durationMinutes > Math.min(...london.filter((d) => d.stops === 0).map((d) => d.durationMinutes)), "a connection takes longer than a direct flight");
    }
    const { offers: nairobi } = await inv.searchFlights({ origin: "JNB", destination: "NBO", passengers: 1, cabin: "eco", departureDate: "2026-11-03" });
    const direct = nairobi.filter((o) => o.stops === 0).map((o) => o.durationMinutes);
    assert.ok(new Set(direct).size > 1 || nairobi.some((o) => o.stops === 1), `durations ${nairobi.map((o) => o.durationMinutes).join(", ")}`);
    const lcc = (await inv.searchFlights({ origin: "JNB", destination: "CPT", passengers: 1, cabin: "eco", departureDate: "2026-11-03" })).offers.find((o) => o.carrier === "FlySafair")!;
    assert.deepEqual([lcc.baggage!.checkedBags, lcc.fareRules!.refundable, lcc.fareRules!.summary], [0, false, "Changes R 650 · no refund"]);
  });

  it("the booked leg keeps them for the screens, and fixture fares keep their schedules", async () => {
    const trip = await tx(() => runner.startTrip("From Johannesburg to Cape Town on 3 November for two nights to meet a supplier", { initiatorId: "USR-sipho" }));
    const flight = trip.bookings.find((b) => b.kind === "flight")!;
    assert.ok(flight.metadata.baggage && flight.metadata.fareRules);
    assert.equal(flight.metadata.stops, 0);
    const { offers } = await providers.getInventoryProvider().searchFlights({ origin: "JNB", destination: "CPT", passengers: 1, cabin: "eco", departureDate: "2026-11-03" });
    assert.equal(offers.find((o) => o.flightCode === "FA213")!.durationMinutes, 130);
  });
});

describe("P9 which calendar", () => {
  it("demo sign-in: the fixed demo calendar; required sign-in: the real one; explicit setting and live mode", () => {
    assert.equal(calendar.businessCalendar(), "demo");
    assert.equal(new Date(clock.businessNowMs()).toISOString().slice(0, 10), TODAY);
    process.env.SAFIRI_AUTH_MODE = "required";
    assert.equal(calendar.businessCalendar(), "real");
    assert.ok(Math.abs(clock.businessNowMs() - Date.now()) < 5_000, "a pilot's business clock is the real clock");
    process.env.SAFIRI_CALENDAR = "demo";
    assert.equal(calendar.businessCalendar(), "demo", "an explicit demo calendar for rehearsals with sign-in");
    process.env.SAFIRI_CALENDAR = "sometimes";
    assert.throws(() => calendar.businessCalendar(), /SAFIRI_CALENDAR/);
    delete process.env.SAFIRI_AUTH_MODE;
    process.env.SAFIRI_CALENDAR = "real";
    assert.equal(calendar.businessCalendar(), "real");
    process.env.SAFIRI_AI_MODE = "live";
    try {
      process.env.SAFIRI_CALENDAR = "demo";
      assert.equal(calendar.businessCalendar(), "real", "live model mode always uses the real calendar");
    } finally {
      process.env.SAFIRI_AI_MODE = "demo";
    }
  });

  it("in a pilot \"tomorrow\" and quotes come from the real day", async () => {
    process.env.SAFIRI_AUTH_MODE = "required";
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const r = demo.parseDemoBrief([user("From Johannesburg to Durban tomorrow, back the same day")]);
    assert.equal(day(r.brief.startDate), tomorrow);
    const { offers } = await providers.getInventoryProvider().searchHotels({ city: "CPT", checkIn: tomorrow, checkOut: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10), rooms: 1 });
    assert.equal(offers[0].quotedAt.slice(0, 10), today);
  });
});

describe("P10 delivered bookings", () => {
  it("a delivered booking has nothing waiting on a person; an open change request does", async () => {
    let trip = await tx(() => runner.startTrip("From Johannesburg to Durban on 3 November, back the same day", { initiatorId: "USR-sipho" })) as Trip;
    for (let i = 0; i < 3 && trip.stage !== "distribute"; i++) {
      const stage = trip.stage!;
      const actorId = stage === "approve" ? trip.approvalWorkflow!.steps.find((s) => s.key === "approve")!.actorId : trip.ownerId;
      trip = await tx(() => runner.advanceTrip(trip.id, stage === "self-confirm" ? "confirm-booking" : "approve", { actorId }));
    }
    assert.equal(trip.stage, "distribute");
    assert.equal(runner.distributeNeedsPerson(trip), null);
    assert.equal(runner.distributeNeedsPerson({ ...trip, changeRequests: [{ status: "pending" } as never] }), "change-pending");
    assert.equal(runner.distributeNeedsPerson({ ...trip, stageOutputs: [] }), "not-delivered");
    assert.equal(runner.AUTO_CLOSE_DELIVERED, false, "switched on together with the tests and screens that stop at distribute");
  });
});
