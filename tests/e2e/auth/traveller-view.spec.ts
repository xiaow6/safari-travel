import { expect, fillLogin, people, signIn, test, expectBookedAsApprover } from "./auth-fixtures";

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
      },
    },
  });
  expect(started.status()).toBe(200);
  const tripId = (await started.json()).trip.id as string;
  // With sign-in required the server chooses the cart, so what the owner sees
  // is the reference for what the fellow traveller must and must not receive.
  const owned = (await (await page.request.get(`/api/trips/${tripId}`)).json()).trip as {
    bookings: Array<{ vendor: string; amountZar: number }>;
  };
  expect(owned.bookings.length).toBeGreaterThan(0);
  const vendors = owned.bookings.map((leg) => leg.vendor);
  const figures = [...owned.bookings.map((leg) => leg.amountZar), owned.bookings.reduce((sum, leg) => sum + leg.amountZar, 0)]
    .filter((value) => value >= 1000)
    .flatMap((value) => {
      const plain = String(Math.round(value));
      const grouped = plain.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
      return [plain, grouped, grouped.replace(/,/g, " ")];
    });
  expect(figures.length).toBeGreaterThan(0);

  const peerPage = await signInAs("peer");
  const detail = await peerPage.request.get(`/api/trips/${tripId}`);
  expect(detail.status()).toBe(200);
  const body = await detail.json();
  expect(body.trip.view).toBe("traveller");
  expect(body.trip.bookings.map((leg: { vendor: string }) => leg.vendor)).toEqual(vendors);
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
    for (const amount of figures) {
      expect(text, `${response.url()} must not contain ${amount}`).not.toContain(amount);
    }
    expect(text).not.toMatch(/ZAR/);
  }
  const itinerary = await (await peerPage.request.get(`/api/trips/${tripId}/export?format=itinerary`)).text();
  expect(itinerary).toContain(vendors[vendors.length - 1]);
  expect(itinerary).toContain("Cape Town");

  // In the workspace itself the trip opens without a single rand amount.
  await peerPage.goto(`/#trip/${tripId}`);
  await expect(peerPage.getByText("Cape Town").first()).toBeVisible();
  const pageText = await peerPage.locator("body").innerText();
  expect(pageText).not.toMatch(/doesn't exist|isn't shared with you/i);
  expect(pageText).not.toMatch(/R\s?\d[\d\s,\u00a0\u202f]*\d{3}(?!\d)|ZAR/);

  // The owner still sees the amounts.
  const owner = await (await page.request.get(`/api/trips/${tripId}`)).json();
  expect(owner.trip.totalZar).toBe(owned.bookings.reduce((sum, leg) => sum + leg.amountZar, 0));
});

const RAND = /R\s?\d[\d\s,  ]*\d{3}(?!\d)|ZAR|\bR\s?\d+\b/;

test("a fellow traveller's Home, My Trips and trip page show no rand amount, even once it is booked and paid", async ({ page, signInAs, newVisitor }) => {
  // A brand-new colleague with no trips of their own, so any amount on their
  // pages could only come from the trip they travel on.
  const { employee } = people();
  await signIn(page, "admin");
  const stamp = `${Date.now()}`;
  const created = await page.request.post("/api/admin/users", {
    data: { email: `e2e.fellow.${stamp}@sb.co.za`, firstName: "Ayanda", lastName: `Fellow${stamp.slice(-5)}`, role: "employee", department: "Operations", costCentreId: "CC-OPS-FACILITIES-2026" },
  });
  expect(created.status()).toBe(201);
  const fellow = (await created.json()).user as { id: string; email: string; firstName: string; lastName: string };
  const invite = await page.request.post(`/api/admin/users/${fellow.id}/invite`, { data: {} });
  const token = (await invite.json()).path.split("#token=")[1] as string;
  const password = `Fellow-${stamp}-${Math.random().toString(36).slice(2)}`;
  const visitor = await newVisitor();
  expect((await visitor.request.post("/api/auth/set-password", { data: { token, password } })).status()).toBe(200);

  // The employee's trip lists the colleague as a traveller (the Hub cannot pick
  // travellers yet, so this one step uses the API); the manager approves by click.
  const owner = await signInAs("employee");
  const started = await owner.request.post("/api/trips/start", {
    data: {
      prompt: "Client workshop in Cape Town",
      tripSeed: { travellerIds: [employee.id, fellow.id], origin: "JNB", destination: "Cape Town", startDate: "2026-10-13", endDate: "2026-10-15" },
    },
  });
  expect(started.status()).toBe(200);
  const tripId = (await started.json()).trip.id as string;
  // Since round 10 (R1) a request without a fixture cart waits for its owner's review.
  await owner.goto(`/#trip/${tripId}`);
  await owner.getByRole("main").getByRole("button", { name: "Submit for approval", exact: true }).click();
  await expect(owner.getByRole("heading", { name: "Your request · waiting for approval" })).toBeVisible({ timeout: 30_000 });
  const manager = await signInAs("manager");
  await manager.goto(`/#trip/${tripId}`);
  await manager.getByTestId("approval-sheet").getByRole("button", { name: "Approve", exact: true }).click();
  await expectBookedAsApprover(manager);
  expect((await (await owner.request.get(`/api/trips/${tripId}`)).json()).trip.paymentRecord?.chargedZar).toBeGreaterThan(0);

  // The fellow traveller signs in through the login page.
  await fillLogin(visitor, fellow.email, password);
  await expect(visitor.getByTestId("signed-in-user")).toContainText(`${fellow.firstName} ${fellow.lastName}`);

  const main = visitor.getByRole("main");
  // Home: their next trip is this one, itinerary only.
  await expect(visitor.getByTestId("home-next-trip")).toContainText("Cape Town");
  expect(await visitor.locator("body").innerText()).not.toMatch(RAND);

  await visitor.getByRole("button", { name: "My Trips", exact: true }).click();
  await expect(main.getByRole("button", { name: `Open Cape Town ${tripId}` })).toBeVisible();
  expect(await visitor.locator("body").innerText()).not.toMatch(RAND);

  await main.getByRole("button", { name: `Open Cape Town ${tripId}` }).click();
  await expect(visitor).toHaveURL(new RegExp(`#trip/${tripId}$`));
  await expect(visitor.getByText("Cape Town").first()).toBeVisible();
  expect(await visitor.locator("body").innerText()).not.toMatch(RAND);

  for (const item of ["Approvals", "Expenses"]) {
    await visitor.getByRole("button", { name: item, exact: true }).click();
    await expect(visitor.getByRole("heading", { level: 1 }).first()).toBeVisible();
    expect(await visitor.locator("body").innerText(), item).not.toMatch(/R\s?\d[\d\s,  ]*\d{3}(?!\d)/);
  }
});
