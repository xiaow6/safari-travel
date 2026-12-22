/**
 * Round 12: strict city matching (Z1), who travels from counts and names
 * (Z2), "Edit brief" that changes only what the answer names (Z1, Z3), the
 * structured update-brief operation (Z4) and the direct-flight preference
 * (Z5). In-memory store, network blocked, demo mode.
 */
import { strict as assert } from "node:assert";
import { after, before, beforeEach, describe, it } from "node:test";
import type { Trip, User } from "../lib/db/schema";

let store: typeof import("../lib/db/store");
let seed: typeof import("../lib/seed/seed").seed;
let runner: typeof import("../lib/pipeline/runner");
let cities: typeof import("../lib/parser/cities");
let party: typeof import("../lib/parser/party");
let demo: typeof import("../lib/pipeline/demo");

const originalFetch = globalThis.fetch;
let networkCalls = 0;
const OWNER = "USR-sipho";

before(async () => {
  process.env.SAFIRI_AI_MODE = "demo";
  process.env.SAFIRI_DATA_FILE = ":memory:";
  delete process.env.SAFIRI_AUTH_MODE;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Brief and party tests attempted a network request");
  };
  store = await import("../lib/db/store");
  ({ seed } = await import("../lib/seed/seed"));
  runner = await import("../lib/pipeline/runner");
  cities = await import("../lib/parser/cities");
  party = await import("../lib/parser/party");
  demo = await import("../lib/pipeline/demo");
});

after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(networkCalls, 0);
});

const tx = <T>(fn: () => Promise<T> | T) => store.db.tx(fn);

function person(id: string, firstName: string, lastName: string, department = "Operations", extra: Partial<User> = {}): User {
  const owner = store.db.state.users.find((u) => u.id === OWNER)!;
  return { id, orgId: owner.orgId, role: "employee" as User["role"], tier: 3, email: `${id.toLowerCase()}@example.test`, firstName, lastName, department, costCentreId: owner.costCentreId, ...extra };
}

beforeEach(() => {
  seed(42);
  store.db.bootstrapped = true;
  const owner = store.db.state.users.find((u) => u.id === OWNER)!;
  store.db.state.users.push(
    person("USR-ayesha", "Ayesha", "Patel"),
    person("USR-zanele", "Zanelisa", "Mokoena"),
    person("USR-zanele2", "Zanelisa", "Dube", "Sales"),
    person("USR-lindi1", "Lindiwe", "Qwabe", "Operations"),
    person("USR-lindi2", "Lindiwe", "Qwabe", "Sales"),
    person("USR-gone", "Bongani", "Zulu", "Operations", { deactivatedAt: "2026-01-01T00:00:00.000Z" }),
    { ...person("USR-other-org", "Riaan", "Pretorius"), orgId: `${owner.orgId}-elsewhere` },
  );
});

const start = (prompt: string) => tx(() => runner.startTrip(prompt, { initiatorId: OWNER })) as Promise<Trip>;
const flights = (trip: Trip) => trip.bookings.filter((b) => b.kind === "flight");
const LAGOS = "Book a trip from Johannesburg to Lagos from 2030-01-12 to 2030-01-15 to visit the depot.";

describe("city matching (Z1)", () => {
  const table: Array<[string, string[]]> = [
    ["add Ayesha Patel, two travellers", []],
    ["Add Ayesha Patel, two travellers", []],
    ["and then we come back", []],
    ["can we leave a day later", []],
    ["per person please", []],
    ["los dos colleagues", []],
    ["to the depot and back", []],
    ["Addis is not a code", []],
    ["CAN WE ADD AYESHA", []],
    ["JNB-LOS on 3 May", ["JNB", "LOS"]],
    ["Fly LOS to JNB", ["LOS", "JNB"]],
    ["From Johannesburg to Lagos", ["JNB", "LOS"]],
    ["from joburg to cape town", ["JNB", "CPT"]],
    ["Addis Ababa next week", ["ADD"]],
  ];
  for (const [text, codes] of table) {
    it(`"${text}" → ${codes.join(",") || "no city"}`, () => {
      assert.deepEqual(cities.cityMentions(text).map((m) => m.city.iata), codes);
    });
  }
});

describe("counts and names (Z2)", () => {
  const people = [
    { id: "A", firstName: "Ayesha", lastName: "Patel", department: "Operations" },
    { id: "A2", firstName: "Ayesha", lastName: "Naidoo", department: "Finance" },
    { id: "R", firstName: "Riaan", lastName: "Pretorius", department: "Sales" },
  ];
  const self = { id: "T", firstName: "Thabo", lastName: "Molefe" };
  const read = (text: string, list = people) => party.partyFromTurns([{ role: "user", content: text }], list, self);

  it("reads counts", () => {
    for (const [text, n] of [["two of us", 2], ["3 people", 3], ["both of us", 2], ["a team of 4", 4], ["just me", 1], ["三人", 3]] as const) {
      assert.equal(party.readCount(text), n, text);
    }
    assert.equal(party.readCount("for 2 nights"), undefined);
  });
  it("names by full name, and asks when a first name is several people", () => {
    assert.deepEqual(read("with Ayesha Patel and Riaan").namedIds, ["A", "R"]);
    const unclear = read("Two of us, me and Ayesha");
    assert.deepEqual(unclear.unresolved.map((u) => u.name), ["Ayesha"]);
    assert.match(party.partyQuestion(unclear)!, /^Which Ayesha: Ayesha Patel \(Operations\) or Ayesha Naidoo \(Finance\)\?/);
  });
  it("asks about a name nobody has", () => {
    const missing = read("with Ayesha Patel and Riaan", people.filter((p) => p.id !== "R"));
    assert.match(party.partyQuestion(missing)!, /^I could not find Riaan in your organisation/);
  });
  it("does not read a company or a place as a person", () => {
    const p = read("meeting with Standard Bank in Cape Town on 3 May");
    assert.equal(p.total, 1);
    assert.equal(party.partyQuestion(p), null);
  });
});

describe("typed requests (Z2)", () => {
  it("the reported request: two of us, me and Ayesha", async () => {
    // Exactly as typed. This requester has no base city, so Safiri asks where from.
    const from = async (prompt: string) => {
      const trip = await start(prompt);
      assert.equal(trip.destination, "Lagos");
      assert.deepEqual(trip.brief?.missing, ["origin"]);
      return tx(() => runner.clarifyTrip(trip.id, "Johannesburg")) as Promise<Trip>;
    };
    const trip = await from("Two of us need to be in Lagos from 12 to 15 January to visit the depot, me and Ayesha Patel");
    assert.equal(trip.destination, "Lagos");
    assert.equal(trip.origin, "Johannesburg");
    assert.deepEqual(trip.travellerIds, [OWNER, "USR-ayesha"]);
    assert.equal(trip.unnamedTravellers, undefined);
    const alone = await from("I need to be in Lagos from 12 to 15 January to visit the depot");
    assert.ok(trip.totalZar > alone.totalZar * 1.5, "the cart is priced for two");
    // In another order, with a departure city: still Lagos.
    const reordered = await start("Two of us need to be in Lagos from 12 to 15 January, me and Ayesha Patel, from Durban");
    assert.equal(reordered.destination, "Lagos");
    assert.equal(reordered.origin, "Durban");
  });
  it("asks which Zanelisa, then adds the one named", async () => {
    let trip = await start(`${LAGOS} With Zanelisa.`);
    assert.equal(trip.brief?.status, "needs-clarification");
    assert.match(trip.brief!.pendingQuestion!, /^Which Zanelisa: Zanelisa Mokoena \(Operations\) or Zanelisa Dube \(Sales\)\?/);
    assert.deepEqual(trip.brief?.missing, ["travellers"]);
    trip = await tx(() => runner.clarifyTrip(trip.id, "Zanelisa Mokoena"));
    assert.equal(trip.brief?.status, "complete");
    assert.deepEqual(trip.travellerIds, [OWNER, "USR-zanele"]);
  });
  it("two people with one full name: asks the department, never adds both", async () => {
    let trip = await start(`${LAGOS} With Lindiwe Qwabe.`);
    assert.match(trip.brief!.pendingQuestion!, /^Which Lindiwe Qwabe\? There are 2: Operations or Sales/);
    assert.deepEqual(trip.travellerIds, [OWNER]);
    trip = await tx(() => runner.clarifyTrip(trip.id, "the one in Sales"));
    assert.equal(trip.brief?.status, "complete");
    assert.deepEqual(trip.travellerIds, [OWNER, "USR-lindi2"]);
  });
  it("a first name many people share asks for the full name without listing them all", async () => {
    const trip = await start(`${LAGOS} With Zanele.`);
    assert.match(trip.brief!.pendingQuestion!, /^Which Zanele\? \d+ people in your organisation have that name/);
    assert.ok(trip.brief!.pendingQuestion!.length < 300);
  });
  it("never adds a deactivated person or someone in another organisation", async () => {
    const trip = await start(`${LAGOS} Me and Riaan Pretorius.`);
    assert.match(trip.brief!.pendingQuestion!, /^I could not find Riaan Pretorius/);
    assert.deepEqual(trip.travellerIds, [OWNER]);
    const gone = await start(`${LAGOS} Add Bongani Zulu.`);
    assert.match(gone.brief!.pendingQuestion!, /could not find Bongani Zulu/);
  });
  it("a count without names prices the party and refuses submission until everyone is named", async () => {
    const trip = await start(`${LAGOS} 3 people.`);
    assert.deepEqual(trip.travellerIds, [OWNER]);
    assert.equal(trip.unnamedTravellers, 2);
    const one = await start(LAGOS);
    assert.ok(trip.totalZar > one.totalZar * 2, "priced for three");
    await assert.rejects(() => tx(() => runner.advanceTrip(trip.id, "confirm-plan", { actorId: OWNER })), (e: Error & { code?: string }) => e.code === "travellers_unnamed");
    assert.equal(store.db.state.trips.find((t) => t.id === trip.id)!.stage, "plan");
  });
});

describe("Edit brief (Z1, Z3)", () => {
  async function editing(prompt = LAGOS): Promise<Trip> {
    const trip = await start(prompt);
    assert.equal(trip.brief?.status, "complete");
    return tx(() => runner.openBriefEdit(trip.id)) as Promise<Trip>;
  }

  it("the reported answer adds Ayesha and keeps Lagos", async () => {
    const before = await editing();
    const cart = before.bookings.length;
    assert.ok(cart > 0, "the cart stays while the question is open");
    assert.equal(before.brief?.understood?.destination, "Lagos", "the brief shows the current values");
    assert.equal(before.brief?.understood?.origin, "Johannesburg");
    const trip = await tx(() => runner.clarifyTrip(before.id, "Add Ayesha Patel, two travellers")) as Trip;
    assert.equal(trip.destination, "Lagos");
    assert.equal(trip.origin, "Johannesburg");
    assert.equal(trip.startDate.slice(0, 10), "2030-01-12");
    assert.equal(trip.endDate.slice(0, 10), "2030-01-15");
    assert.deepEqual(trip.travellerIds, [OWNER, "USR-ayesha"]);
    assert.equal(trip.brief?.status, "complete");
    assert.equal(trip.brief?.editing, undefined);
    assert.ok(trip.bookings.length > 0);
  });

  const unchanged: string[] = ["and can we go per person", "los", "to be honest I am not sure", "add"];
  for (const answer of unchanged) {
    it(`"${answer}" changes nothing and is asked back`, async () => {
      const before = await editing();
      const snapshot = { destination: before.destination, origin: before.origin, startDate: before.startDate, endDate: before.endDate, travellerIds: [...before.travellerIds], total: before.totalZar };
      const trip = await tx(() => runner.clarifyTrip(before.id, answer)) as Trip;
      assert.deepEqual({ destination: trip.destination, origin: trip.origin, startDate: trip.startDate, endDate: trip.endDate, travellerIds: trip.travellerIds, total: trip.totalZar }, snapshot);
      assert.equal(trip.brief?.status, "needs-clarification");
      assert.match(trip.brief!.pendingQuestion!, /I did not catch what to change|could not find/);
    });
  }

  it("changes only the named field", async () => {
    const before = await editing();
    const back = await tx(() => runner.clarifyTrip(before.id, "return on 16 January 2030")) as Trip;
    assert.equal(back.endDate.slice(0, 10), "2030-01-16");
    assert.equal(back.startDate.slice(0, 10), "2030-01-12");
    assert.equal(back.destination, "Lagos");
    const again = await tx(() => runner.openBriefEdit(back.id)) as Trip;
    const moved = await tx(() => runner.clarifyTrip(again.id, "fly from Durban instead")) as Trip;
    assert.equal(moved.origin, "Durban");
    assert.equal(moved.destination, "Lagos");
    const third = await tx(() => runner.openBriefEdit(moved.id)) as Trip;
    const code = await tx(() => runner.clarifyTrip(third.id, "Make it NBO")) as Trip;
    assert.equal(code.destination, "Nairobi");
  });

  it("asks which date a lone date is, and removes a named traveller", async () => {
    const before = await editing(`${LAGOS} With Ayesha Patel.`);
    assert.deepEqual(before.travellerIds, [OWNER, "USR-ayesha"]);
    const asked = await tx(() => runner.clarifyTrip(before.id, "20 January 2030")) as Trip;
    assert.match(asked.brief!.pendingQuestion!, /departure date or the return date/);
    assert.equal(asked.endDate.slice(0, 10), "2030-01-15");
    const removed = await tx(() => runner.clarifyTrip(asked.id, "remove Ayesha")) as Trip;
    assert.deepEqual(removed.travellerIds, [OWNER]);
  });

  it("\"Keep it as it is\" closes the question and keeps the trip", async () => {
    const before = await editing();
    const total = before.totalZar;
    const kept = await tx(() => runner.advanceTrip(before.id, "keep-brief", { actorId: OWNER })) as Trip;
    assert.equal(kept.brief?.status, "complete");
    assert.equal(kept.brief?.editing, undefined);
    assert.equal(kept.brief?.pendingQuestion, undefined);
    assert.equal(kept.totalZar, total);
    assert.equal(kept.stage, "plan");
    assert.ok(store.db.state.auditLog.some((e) => e.subjectId === kept.id && e.action === runner.BRIEF_EDIT_KEPT));
    // Typed, too.
    const typed = await tx(() => runner.openBriefEdit(kept.id)) as Trip;
    const again = await tx(() => runner.clarifyTrip(typed.id, "Keep it as it is")) as Trip;
    assert.equal(again.brief?.status, "complete");
    assert.equal(again.totalZar, total);
  });
});

describe("update-brief (Z4)", () => {
  const update = (trip: Trip, args: Record<string, unknown>) => tx(() => runner.advanceTrip(trip.id, "update-brief", { actorId: OWNER, args })) as Promise<Trip>;

  it("applies explicit fields and re-plans at PLAN", async () => {
    const trip = await start(LAGOS);
    const updated = await update(trip, { destination: "Nairobi", endDate: "2030-01-16", travellerIds: [OWNER, "USR-ayesha"], purpose: "Depot audit" });
    assert.equal(updated.stage, "plan");
    assert.equal(updated.destination, "Nairobi");
    assert.equal(updated.origin, "Johannesburg");
    assert.equal(updated.endDate.slice(0, 10), "2030-01-16");
    assert.deepEqual(updated.travellerIds, [OWNER, "USR-ayesha"]);
    assert.equal(updated.brief?.purpose, "Depot audit");
    assert.ok(updated.bookings.length > 0);
    assert.ok(flights(updated).some((leg) => /NBO/.test(JSON.stringify(leg.metadata))));
    const audit = store.db.state.auditLog.find((e) => e.subjectId === trip.id && e.action === runner.BRIEF_EDIT_APPLIED)!;
    assert.equal((audit.payload as { via: string }).via, "form");
  });
  it("refuses bad fields without changing the trip", async () => {
    const trip = await start(LAGOS);
    const total = trip.totalZar;
    for (const [args, field] of [
      [{ destination: "Atlantis" }, "destination"],
      [{ endDate: "2030-01-01" }, "endDate"],
      [{ startDate: "2030-02-30" }, "startDate"],
      [{ travellerIds: ["USR-gone"] }, "travellerIds"],
      [{ travellerIds: ["USR-other-org"] }, "travellerIds"],
      [{ costCentreId: "CC-NOPE" }, "costCentreId"],
      [{ colour: "blue" }, "colour"],
      [{}, "args"],
    ] as Array<[Record<string, unknown>, string]>) {
      await assert.rejects(() => update(trip, args), (e: Error & { field?: string; code?: string }) => e.code === "invalid_brief" && e.field === field, JSON.stringify(args));
    }
    assert.equal(store.db.state.trips.find((t) => t.id === trip.id)!.totalZar, total);
  });
  it("is refused after submission", async () => {
    const trip = await start(LAGOS);
    await tx(() => runner.advanceTrip(trip.id, "confirm-plan", { actorId: OWNER, justification: "Depot visit cannot be moved." }));
    await assert.rejects(() => update(trip, { endDate: "2030-01-16" }), /not allowed|only be changed/);
  });
});

describe("direct flights (Z5)", () => {
  it("Johannesburg–Lagos picks the direct flight within the margin", async () => {
    const trip = await start(LAGOS);
    const out = flights(trip)[0];
    assert.equal(Number(out.metadata.stops ?? 0), 0, JSON.stringify(out.metadata));
  });
  it("keeps the cheaper fare with stops when the direct one costs more than the margin", () => {
    const via = { totalForPaxZar: 3000, stops: 1 };
    const near = { totalForPaxZar: 3450, stops: 0 };
    const far = { totalForPaxZar: 3600, stops: 0 };
    assert.equal(demo.preferDirect(via, [via, near], 1), near, "R 450 more is within R 500");
    assert.equal(demo.preferDirect(via, [via, far], 1), via, "R 600 (20%) is beyond both");
    const big = { totalForPaxZar: 20000, stops: 1 };
    const bigDirect = { totalForPaxZar: 22900, stops: 0 };
    assert.equal(demo.preferDirect(big, [big, bigDirect], 2), bigDirect, "14.5% is within 15%, per traveller");
    assert.deepEqual(demo.DIRECT_FLIGHT_MARGIN, { share: 0.15, zar: 500 });
  });
});
