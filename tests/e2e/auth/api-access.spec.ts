import { clickOp, expectBookingDone, humanPane } from "../fixtures";
import { DURBAN_PROMPT, expect, getTrip, people, planTrip, signIn, startTile, test, type TripView } from "./auth-fixtures";

/**
 * Privilege-escalation attempts at the API, made with Playwright's `request`
 * carrying a real session cookie (obtained through the sign-in page). The
 * session decides who acts; nothing in the request body may change that.
 */

test.describe("employee session at the API", () => {
  test("a forged actorId in the body does not let the employee approve their own trip", async ({ page }) => {
    const { manager, employee } = people();
    await signIn(page, "employee");
    const id = await planTrip(page, DURBAN_PROMPT);

    for (const opKey of ["approve", "decline"]) {
      const response = await page.request.post(`/api/trips/${id}/advance`, {
        data: { opKey, actorId: manager.id, expectedStage: "approve" },
      });
      expect(response.status(), `${opKey} as ${manager.id}`).toBe(403);
    }
    const trip = await getTrip(page, id);
    expect(trip.stage).toBe("approve");
    expect(trip.approvals.filter((decision) => decision.decision !== "auto")).toEqual([]);
    expect(trip.paymentRecord).toBeUndefined();

    // Starting a trip "as" someone else: the session user still owns it.
    const started = await page.request.post("/api/trips/start", { data: { prompt: DURBAN_PROMPT, actorId: people().peer.id } });
    expect(started.status()).toBe(200);
    const startedTrip = (await started.json()).trip as TripView;
    expect(startedTrip.ownerId).toBe(employee.id);
    expect(startedTrip.travellerIds).toEqual([employee.id]);

    // Booking for someone else without an on-behalf grant is refused.
    const onBehalf = await page.request.post("/api/trips/start", { data: { prompt: DURBAN_PROMPT, tripSeed: { ownerId: people().peer.id } } });
    expect(onBehalf.status()).toBe(403);
  });

  test("administration endpoints answer 403 to an employee", async ({ page }) => {
    const { peer } = people();
    await signIn(page, "employee");
    const attempts = [
      page.request.get("/api/admin/users"),
      page.request.get(`/api/admin/users/${peer.id}`),
      page.request.post("/api/admin/users", {
        data: { email: `intruder.${Date.now()}@sb.co.za`, firstName: "In", lastName: "Truder", role: "admin", department: "Operations", costCentreId: "CC-OPS-FACILITIES-2026" },
      }),
      page.request.patch(`/api/admin/users/${people().employee.id}`, { data: { role: "admin" } }),
      page.request.post(`/api/admin/users/${peer.id}/invite`, { data: {} }),
      page.request.post(`/api/admin/users/${peer.id}/deactivate`, { data: {} }),
      page.request.get("/api/admin/approval-policy"),
    ];
    for (const response of await Promise.all(attempts)) {
      expect(response.status(), response.url()).toBe(403);
      expect(JSON.stringify(await response.json())).not.toContain("@sb.co.za");
    }
    // Still an ordinary director afterwards.
    const me = await (await page.request.get("/api/auth/me")).json();
    expect(me.user.role).toBe("director");
  });

  test("someone else's trip answers 404 everywhere and is absent from the list", async ({ page, signInAs }) => {
    const peerPage = await signInAs("peer");
    const peerTrip = await planTrip(peerPage, DURBAN_PROMPT);

    await signIn(page, "employee");
    const read = await page.request.get(`/api/trips/${peerTrip}`);
    expect(read.status()).toBe(404);
    expect(await read.text()).not.toContain(people().peer.id);
    expect((await page.request.get(`/api/trips/${peerTrip}/export?format=itinerary`)).status()).toBe(404);
    expect((await page.request.post(`/api/trips/${peerTrip}/advance`, { data: { opKey: "approve" } })).status()).toBe(404);
    expect((await page.request.post(`/api/trips/${peerTrip}/start-expense`)).status()).toBe(404);

    const list = (await (await page.request.get("/api/trips")).json()).trips as TripView[];
    expect(list.map((trip) => trip.id)).not.toContain(peerTrip);
    expect(list.every((trip) => trip.ownerId === people().employee.id || trip.travellerIds.includes(people().employee.id))).toBe(true);

    // The owner still has it.
    expect((await getTrip(peerPage, peerTrip)).stage).toBe("approve");
  });
});

test.describe("formerly known authorisation gaps (fixed, kept as regressions)", () => {
  test("an employee cannot attach an expense claim to someone else's trip", async ({ page, signInAs, allowResourceError }) => {
    // Fixed: sourceTripId must be a trip the caller can operate, and
    // start-expense only reuses a claim owned by the source trip's owner.
    // Original repro (SAFIRI_AUTH_MODE=required):
    //  1. Palesa (peer) completes a self-service trip, TRIP-A.
    //  2. Sipho (another employee, no access to TRIP-A) sends
    //     POST /api/trips/start {"prompt":"x","pipeline":"expense",
    //       "tripSeed":{"sourceTripId":"TRIP-A","seedReceipts":true}} → 200.
    //     startTrip() accepts `sourceTripId` from the client without checking
    //     that the caller can see that trip.
    //  3. Palesa clicks "Reconcile expenses" on TRIP-A. start-expense finds
    //     the existing claim by sourceTripId and returns Sipho's claim (its full
    //     JSON) instead of creating hers; the page shows "This trip doesn't
    //     exist, or it isn't shared with you." Her reconciliation is blocked,
    //     and finance sees a claim for TRIP-A owned by someone else.
    allowResourceError(/^\/api\/trips\/TRIP-\d+$/, 404);
    const { peer } = people();
    const peerPage = await signInAs("peer");
    const peerTrip = await startTile(peerPage, "Start self-service demo");
    await clickOp(peerPage, "Confirm my booking");
    await expect(peerPage.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await expectBookingDone(peerPage);
    await expect(humanPane(peerPage).getByText("Booking complete")).toBeVisible();

    await signIn(page, "employee");
    const hijack = await page.request.post("/api/trips/start", {
      data: { prompt: "Reconcile", pipeline: "expense", tripSeed: { sourceTripId: peerTrip, seedReceipts: true } },
    });

    // The peer's own reconciliation must open a claim they own.
    await clickOp(peerPage, "Reconcile expenses");
    await expect(peerPage.getByText("Expense reconciliation").first()).toBeVisible();
    const claimId = decodeURIComponent(new URL(peerPage.url()).hash.replace(/^#trip\//, ""));
    expect((await getTrip(peerPage, claimId)).ownerId).toBe(peer.id);
    // And the forged link must have been refused or ignored.
    const linked = hijack.ok() && ((await hijack.json()).trip as TripView).sourceTripId === peerTrip;
    expect(linked, "employee linked an expense claim to another person's trip").toBe(false);
  });

  test("an employee cannot charge a trip to another department's cost centre", async ({ page }) => {
    // Fixed: required mode only accepts the trip owner's cost centre.
    // Original repro (SAFIRI_AUTH_MODE=required): signed in as Sipho (Risk &
    // Compliance, cost centre CC-RISK-OPS-2026), POST /api/trips/start
    // {"prompt":"…Durban…","tripSeed":{"costCentreId":"CC-IB-DEALS-2026"}}
    // → 200 and the trip is billed to Investment Bank's cost centre. The
    // approval still goes to Sipho's own manager, not that cost centre's owner;
    // the client-supplied costCentreId is not checked against the traveller.
    const { employee } = people();
    await signIn(page, "employee");
    const response = await page.request.post("/api/trips/start", {
      data: { prompt: DURBAN_PROMPT, tripSeed: { costCentreId: "CC-IB-DEALS-2026" } },
    });
    const charged = response.ok() ? ((await response.json()).trip as TripView).costCentreId : undefined;
    expect(charged === undefined || charged !== "CC-IB-DEALS-2026",
      `trip for ${employee.id} was charged to CC-IB-DEALS-2026`).toBe(true);
  });
});
