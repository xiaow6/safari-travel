import { type Page } from "@playwright/test";
import { approvalSheet } from "../fixtures";
import { DURBAN_PROMPT, approvalsRow, expect, expectBookedAsApprover, getTrip, people, planTrip, test } from "./auth-fixtures";
import { PDF } from "./receipt-helpers";

/*
 * Round 10 (G1): the travel desk records what it actually issued for each
 * booked leg. There is no travel desk page yet, so after the booking (by
 * clicks) the desk's steps run through its API, in the style of
 * api-access.spec.ts: an administrator grants the permission, the desk
 * records reference + price + e-ticket, a price above the tolerance goes to
 * the approver, and the traveller then sees the trip as issued.
 */

type Item = {
  legKey: string; kind: string; approvedZar: number | null; status: "open" | "issued"; canIssue: boolean;
  overTolerance: boolean; priceReview: { state: string; approverId: string } | null; updatedAt: string | null; missing: string[];
};
type Fulfilment = { tripId: string; state: string; items: Item[]; issuedCount: number; itemCount: number };

async function fulfilment(page: Page, id: string): Promise<Fulfilment> {
  const response = await page.request.get(`/api/travel-desk/trips/${id}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).fulfilment as Fulfilment;
}

async function record(desk: Page, id: string, item: Item, paidAmount: number, withTicket: boolean) {
  const data = JSON.stringify({
    supplier: item.kind === "hotel" ? "City Lodge Hotels" : "FlySafair",
    supplierReference: `E2E-${item.kind.toUpperCase()}-${item.legKey.replace(/\W+/g, "").slice(-12)}`,
    paidAmount, paidCurrency: "ZAR", paidOn: "2026-09-15", updatedAt: item.updatedAt,
  });
  const response = await desk.request.patch(`/api/travel-desk/trips/${id}/items/${encodeURIComponent(item.legKey)}`, {
    multipart: { data, ...(withTicket ? { file: { name: "e-ticket.pdf", mimeType: "application/pdf", buffer: PDF } } : {}) },
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()).item as Item;
}

const issue = (desk: Page, id: string, item: Item) =>
  desk.request.post(`/api/travel-desk/trips/${id}/items/${encodeURIComponent(item.legKey)}/issue`, { data: {} });

test("the travel desk issues a booked trip; a price above tolerance waits for the approver", async ({ signInAs }) => {
  test.setTimeout(90_000);
  const { peer } = people();
  const admin = await signInAs("admin");
  const desk = await signInAs("peer");
  expect((await desk.request.get("/api/travel-desk/trips")).status(), "no desk access before the grant").toBe(403);

  const granted = await admin.request.patch(`/api/admin/users/${peer.id}`, { data: { travelDesk: true } });
  expect(granted.status(), await granted.text()).toBe(200);
  try {
    // Booked by clicks: Sipho submits, Lerato approves.
    const owner = await signInAs("employee");
    const id = await planTrip(owner, DURBAN_PROMPT);
    const manager = await signInAs("manager");
    await (await approvalsRow(manager, "Durban", id)).click();
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expectBookedAsApprover(manager);
    await expect.poll(async () => (await getTrip(owner, id)).stage, { timeout: 30_000 }).toBe("done");

    // The desk finds it to issue.
    const list = await desk.request.get("/api/travel-desk/trips?state=to-issue");
    expect(list.status()).toBe(200);
    expect(((await list.json()).trips as Fulfilment[]).map((trip) => trip.tripId)).toContain(id);
    const before = await fulfilment(desk, id);
    expect(before.state).toBe("to-issue");
    const flights = before.items.filter((item) => item.kind === "flight");
    const hotel = before.items.find((item) => item.kind === "hotel")!;
    expect(flights.length).toBeGreaterThan(0);
    expect(hotel).toBeTruthy();

    // A flight needs its e-ticket before it can be issued.
    const noTicket = await record(desk, id, flights[0], flights[0].approvedZar!, false);
    expect(noTicket.canIssue).toBe(false);
    expect((await issue(desk, id, noTicket)).status()).toBe(409);
    for (const flight of flights) {
      const current = (await fulfilment(desk, id)).items.find((item) => item.legKey === flight.legKey)!;
      const recorded = await record(desk, id, current, flight.approvedZar!, true);
      expect(recorded.canIssue, recorded.missing.join("; ")).toBe(true);
      expect((await issue(desk, id, recorded)).status()).toBe(200);
    }

    // R 600 above the approved hotel price is over the default tolerance (5 % or R 500).
    const pricier = await record(desk, id, hotel, hotel.approvedZar! + 600, true);
    expect(pricier.overTolerance).toBe(true);
    expect(pricier.priceReview?.state).toBe("pending");
    const held = await issue(desk, id, pricier);
    expect(held.status()).toBe(409);
    expect((await held.json()).code).toBe("price_review_pending");
    expect((await fulfilment(desk, id)).state).toBe("waiting-on-approver");

    // The desk cannot decide its own price; the approver can.
    const decision = `/api/travel-desk/trips/${id}/items/${encodeURIComponent(hotel.legKey)}/price-decision`;
    expect((await desk.request.post(decision, { data: { decision: "approve", note: "self" } })).status()).toBeGreaterThanOrEqual(400);
    const reviews = await manager.request.get("/api/travel-desk/price-reviews");
    expect(reviews.status()).toBe(200);
    expect(((await reviews.json()).reviews as Array<{ tripId: string }>).map((review) => review.tripId)).toContain(id);
    const approved = await manager.request.post(decision, { data: { decision: "approve", note: "Rate went up after the quote; accepted." } });
    expect(approved.status(), await approved.text()).toBe(200);

    const last = (await fulfilment(desk, id)).items.find((item) => item.legKey === hotel.legKey)!;
    const done = await issue(desk, id, last);
    expect(done.status(), await done.text()).toBe(200);
    expect((await done.json()).completed).toBe(true);

    // The traveller sees it issued.
    const seen = await fulfilment(owner, id);
    expect(seen.state).toBe("issued");
    expect(seen.issuedCount).toBe(seen.itemCount);
  } finally {
    await admin.request.patch(`/api/admin/users/${peer.id}`, { data: { travelDesk: false } });
  }
  expect((await desk.request.get("/api/travel-desk/trips")).status(), "no desk access after the grant is withdrawn").toBe(403);
});
