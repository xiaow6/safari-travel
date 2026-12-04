import { expect, people, signIn, test } from "./auth-fixtures";

/**
 * A fellow traveller (listed on someone else's trip, not its owner, approver,
 * finance or admin) signs in and gets the itinerary without any money: not in
 * the API answers their browser receives, not in the exported files.
 */

const MONEY_KEY = /zar|amount|price|cost|total|vat|charge|payment|budget|fare|approv|polic|card|note|prompt|stageOutputs/i;

function keysOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => keysOf(item, out));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { out.push(key); keysOf(item, out); }
  return out;
}

test("a fellow traveller signs in and sees the itinerary without amounts", async ({ page, signInAs }) => {
  const { employee, peer } = people();
  await signIn(page, "employee");
  const started = await page.request.post("/api/trips/start", {
    data: {
      prompt: "Client workshop in Cape Town",
      tripSeed: {
        travellerIds: [employee.id, peer.id],
        origin: "JNB", destination: "Cape Town", startDate: "2026-10-13", endDate: "2026-10-15",
        bookings: [
          { kind: "flight", vendor: "FlySafair", amountZar: 4321, vatZar: 564, metadata: { from: "JNB", to: "CPT", date: "2026-10-13" } },
          { kind: "hotel", vendor: "Harbour Hotel", amountZar: 8765, vatZar: 1143, metadata: { nights: 2 } },
        ],
      },
    },
  });
  expect(started.status()).toBe(200);
  const tripId = (await started.json()).trip.id as string;

  const peerPage = await signInAs("peer");
  const detail = await peerPage.request.get(`/api/trips/${tripId}`);
  expect(detail.status()).toBe(200);
  const body = await detail.json();
  expect(body.trip.view).toBe("traveller");
  expect(body.trip.bookings.map((leg: { vendor: string }) => leg.vendor)).toEqual(["FlySafair", "Harbour Hotel"]);
  expect(keysOf(body).filter((key) => MONEY_KEY.test(key))).toEqual([]);
  // In the list too (other trips there may be the peer's own, shown in full).
  const list = await (await peerPage.request.get("/api/trips")).json() as { trips: Array<{ id: string }> };
  const listed = list.trips.find((trip) => trip.id === tripId);
  expect(listed).toBeTruthy();
  expect(keysOf(listed).filter((key) => MONEY_KEY.test(key))).toEqual([]);

  for (const response of [detail,
    await peerPage.request.get(`/api/trips/${tripId}/export?format=itinerary`),
    await peerPage.request.get(`/api/trips/${tripId}/export?format=calendar`)]) {
    expect(response.status()).toBe(200);
    const text = await response.text();
    for (const amount of ["4321", "4,321", "4 321", "8765", "8,765", "8 765", "13086", "13 086", "13,086"]) {
      expect(text, `${response.url()} must not contain ${amount}`).not.toContain(amount);
    }
    expect(text).not.toMatch(/ZAR/);
  }
  const itinerary = await (await peerPage.request.get(`/api/trips/${tripId}/export?format=itinerary`)).text();
  expect(itinerary).toContain("Harbour Hotel");
  expect(itinerary).toContain("Cape Town");

  // In the workspace itself the trip opens without a single rand amount.
  await peerPage.goto(`/#trip/${tripId}`);
  await expect(peerPage.getByText("Cape Town").first()).toBeVisible();
  const pageText = await peerPage.locator("body").innerText();
  expect(pageText).not.toMatch(/doesn't exist|isn't shared with you/i);
  expect(pageText).not.toMatch(/R\s?\d[\d\s,\u00a0\u202f]*\d{3}(?!\d)|ZAR/);

  // The owner still sees the amounts.
  const owner = await (await page.request.get(`/api/trips/${tripId}`)).json();
  expect(owner.trip.totalZar).toBe(13086);
});
