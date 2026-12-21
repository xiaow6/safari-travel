import {
  approvalRoute, classifyAllBusiness, clickOp, currentStep, expect, fetchTrip, humanPane, openHub, rand, reviewerRow, startDemo, test, tripProgress,
} from "./fixtures";

/**
 * Demo main line, driven only by real clicks in a real browser.
 * Mirrors docs/DEMO.zh-CN.md. Every test starts a fresh trip, so the tests
 * do not depend on each other or on the order they run in.
 */

test.describe("guided demo · 5 travellers to Cape Town", () => {
  test("manager approves, booking and payment run automatically, itinerary shows R 29,860", async ({ page }) => {
    await page.goto("/");
    // The Hub card advertises the same fixture price the trip will carry.
    await expect(page.getByText(rand(29860)).first()).toBeVisible();

    const id = await startDemo(page, "Start guided demo");

    // Stops at the manager decision; nothing booked yet.
    await expect(currentStep(page)).toContainText("Manager");
    await expect(reviewerRow(page, "Manager")).toContainText("Your turn");
    await expect(humanPane(page).getByText(rand(29860)).first()).toBeVisible();
    await expect(humanPane(page).getByText("FA213")).toBeVisible();
    await expect(humanPane(page).getByText("FA216")).toBeVisible();
    expect((await fetchTrip(page, id)).paymentRecord).toBeUndefined();

    await clickOp(page, "Approve");

    // Search → book → pay → distribute run without further clicks.
    await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await expect(reviewerRow(page, "Manager")).toContainText("Approved");
    const pane = humanPane(page);
    await expect(pane.getByText(/Payment reference CHG-/)).toBeVisible();
    await expect(pane.getByText(/PNR-/)).toBeVisible();
    await expect(pane.getByText(rand(29860)).first()).toBeVisible();
    // The approving manager is not one of the travellers (conflict of interest).
    await expect(page.getByTestId("trip-itinerary").getByText("Lerato Tshabalala", { exact: true })).toHaveCount(0);
    for (const traveller of ["Sipho van Rooyen", "Naledi Mthembu", "Palesa Dlamini", "Sandile Adams", "Kgosi Zuma"]) {
      await expect(page.getByTestId("trip-itinerary").getByText(traveller, { exact: true })).toBeVisible();
    }
    await expect(pane.getByRole("link", { name: "Download itinerary" })).toBeVisible();

    await clickOp(page, "Mark as complete");
    await expect(pane.getByText("Booking complete")).toBeVisible();
    await expect(currentStep(page)).toHaveCount(0); // every progress step is ticked

    const trip = await fetchTrip(page, id);
    expect(trip.stage).toBe("done");
    expect(trip.paymentRecord?.chargedZar).toBe(29860);
  });
});

test.describe("self-service · Durban", () => {
  test("policy auto-passes, traveller confirms, trip completes at R 1,840", async ({ page }) => {
    const id = await startDemo(page, "Start self-service demo");

    await expect(reviewerRow(page, "Automatic policy check")).toContainText("Passed");
    await expect(reviewerRow(page, "Traveller")).toContainText("Your turn");
    await expect(humanPane(page).getByText(rand(1840)).first()).toBeVisible();
    expect((await fetchTrip(page, id)).paymentRecord).toBeUndefined();

    await clickOp(page, "Confirm my booking");

    await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await expect(reviewerRow(page, "Traveller")).toContainText("Confirmed");
    await expect(humanPane(page).getByText(/Payment reference CHG-/)).toBeVisible();

    await clickOp(page, "Mark as complete");
    await expect(humanPane(page).getByText("Booking complete")).toBeVisible();

    const trip = await fetchTrip(page, id);
    expect(trip.stage).toBe("done");
    expect(trip.paymentRecord?.chargedZar).toBe(1840);
  });
});

test.describe("two-step approval · Lagos policy exception", () => {
  test("department head approval stops at CFO; booking only after CFO approves", async ({ page }) => {
    const id = await startDemo(page, "Start two-step approval");

    await expect(approvalRoute(page)).toContainText("Lerato Tshabalala");
    await expect(approvalRoute(page)).toContainText("Mandla Pieterse");
    await expect(reviewerRow(page, "Department head")).toContainText("Your turn");
    await expect(reviewerRow(page, "CFO")).toContainText("Waiting");
    await expect(humanPane(page).getByText(rand(41240)).first()).toBeVisible();

    await clickOp(page, "Approve as department head");

    // Waits for the CFO: department approved, still no reservation or payment.
    await expect(reviewerRow(page, "CFO")).toContainText("Your turn");
    await expect(reviewerRow(page, "Department head")).toContainText("Approved");
    await expect(currentStep(page)).toContainText(/Finance|CFO/);
    await expect(page.getByText("Your trip is ready.")).toHaveCount(0);
    let trip = await fetchTrip(page, id);
    expect(trip.stage).toBe("finance-approve");
    expect(trip.paymentRecord).toBeUndefined();
    expect(trip.bookings.every((leg) => !leg.reference)).toBe(true);

    await clickOp(page, "Approve as CFO");

    await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await expect(reviewerRow(page, "CFO")).toContainText("Approved");
    trip = await fetchTrip(page, id);
    expect(trip.paymentRecord?.chargedZar).toBe(41240);
  });
});

test.describe("decline", () => {
  test("manager declines: trip is cancelled and nothing is paid", async ({ page }) => {
    const id = await startDemo(page, "Start guided demo");
    await expect(reviewerRow(page, "Manager")).toContainText("Your turn");

    await humanPane(page).getByLabel("Decision note").fill("Budget for this quarter is already committed.");
    await clickOp(page, "Decline");

    await expect(humanPane(page).getByText("Trip cancelled")).toBeVisible();
    await expect(reviewerRow(page, "Manager")).toContainText("Declined");
    await expect(page.getByText("Your trip is ready.")).toHaveCount(0);
    await expect(humanPane(page).getByText(/Payment reference CHG-/)).toHaveCount(0);
    await expect(humanPane(page).getByRole("button", { name: "Reconcile expenses" })).toHaveCount(0);

    const trip = await fetchTrip(page, id);
    expect(trip.stage).toBe("cancelled");
    expect(trip.paymentRecord).toBeUndefined();
    expect(trip.bookings.every((leg) => !leg.reference)).toBe(true);
  });
});

test.describe("expenses", () => {
  test("from a completed booking through flags, VAT and journal to reconciled", async ({ page }) => {
    const bookingId = await startDemo(page, "Start guided demo");
    await clickOp(page, "Approve");
    await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await clickOp(page, "Mark as complete");

    await clickOp(page, "Reconcile expenses");
    await expect(page).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
    await expect(page.getByText("Expense reconciliation").first()).toBeVisible();
    const pane = humanPane(page);
    await expect(pane.getByText("13 receipts")).toBeVisible();
    await expect(pane.getByText(rand(7730)).first()).toBeVisible();

    await clickOp(page, "Review flags");
    await expect(pane.getByText("Truth Coffee")).toBeVisible();
    await classifyAllBusiness(page);
    await clickOp(page, "Continue to VAT summary");

    await expect(pane.getByText(rand(900)).first()).toBeVisible();
    await clickOp(page, "Review simulated journal");

    await expect(pane.getByText(/JE-[0-9A-F]+/)).toBeVisible();
    await clickOp(page, "Finish reconciliation");

    await expect(pane.getByText("Expenses reconciled")).toBeVisible();
    await expect(currentStep(page)).toHaveCount(0);
    const expenseId = decodeURIComponent(new URL(page.url()).hash.replace(/^#trip\//, ""));
    expect((await fetchTrip(page, expenseId)).stage).toBe("done");
  });
});

test.describe("refresh recovery", () => {
  test("reloading mid-flow returns to the same trip at the same stage", async ({ page }) => {
    const id = await startDemo(page, "Start two-step approval");
    await clickOp(page, "Approve as department head");
    await expect(reviewerRow(page, "CFO")).toContainText("Your turn");
    const stepBefore = await currentStep(page).innerText();

    await page.reload();

    await expect(page).toHaveURL(new RegExp(`#trip/${id}$`));
    await expect(tripProgress(page)).toBeVisible();
    await expect(page.getByText(id).first()).toBeVisible();
    await expect(currentStep(page)).toHaveText(stepBefore);
    await expect(reviewerRow(page, "Department head")).toContainText("Approved");
    await expect(reviewerRow(page, "CFO")).toContainText("Your turn");

    // The pending CFO decision still works after the reload.
    await clickOp(page, "Approve as CFO");
    await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
  });
});

test.describe("approvals queue", () => {
  test("a trip waiting for the CFO can be reopened from Approvals and still waits for the CFO", async ({ page }) => {
    const id = await startDemo(page, "Start two-step approval");
    await clickOp(page, "Approve as department head");
    await expect(reviewerRow(page, "CFO")).toContainText("Your turn");

    await page.getByRole("button", { name: "Approvals", exact: true }).click();
    const row = page.getByRole("button", { name: `Review Lagos ${id}` });
    await expect(row).toContainText("Mandla Pieterse");
    await row.click();

    await expect(page).toHaveURL(new RegExp(`#trip/${id}$`));
    await expect(reviewerRow(page, "Department head")).toContainText("Approved");
    await expect(reviewerRow(page, "CFO")).toContainText("Your turn");
    expect((await fetchTrip(page, id)).paymentRecord).toBeUndefined();
  });
});

test.describe("expense reuse", () => {
  test("starting reconciliation twice for the same booking reopens the same expense flow", async ({ page }) => {
    const bookingId = await startDemo(page, "Start guided demo");
    await clickOp(page, "Approve");
    await expect(page.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
    await clickOp(page, "Mark as complete");
    await clickOp(page, "Reconcile expenses");
    await expect(page).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
    const firstExpense = page.url();

    await page.goto(`/#trip/${bookingId}`);
    await clickOp(page, "Reconcile expenses");
    await expect(page).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
    expect(page.url()).toBe(firstExpense);
  });
});

test.describe("documented branches", () => {
  test("Use example → Plan my trip produces the same Cape Town plan at R 29,860", async ({ page }) => {
    await openHub(page);
    await page.getByRole("button", { name: "Use example" }).click();
    await expect(page.getByLabel("Describe your business trip")).toHaveValue(/Cape Town/);
    await page.getByRole("button", { name: "Plan my trip" }).click();

    await expect(page).toHaveURL(/#trip\/TRIP-\d+/);
    await expect(reviewerRow(page, "Manager")).toContainText("Your turn");
    await expect(humanPane(page).getByText(rand(29860)).first()).toBeVisible();
  });

  test("self-service Cancel request ends the request without payment", async ({ page }) => {
    const id = await startDemo(page, "Start self-service demo");
    await clickOp(page, "Cancel request");

    await expect(humanPane(page).getByText("Trip cancelled")).toBeVisible();
    const trip = await fetchTrip(page, id);
    expect(trip.stage).toBe("cancelled");
    expect(trip.paymentRecord).toBeUndefined();
  });

  test("CFO decline after department approval cancels without booking", async ({ page }) => {
    const id = await startDemo(page, "Start two-step approval");
    await clickOp(page, "Approve as department head");
    await expect(reviewerRow(page, "CFO")).toContainText("Your turn");
    await humanPane(page).getByLabel("Decision note").fill("Budget for this quarter is already committed.");
    await clickOp(page, "Decline as CFO");

    await expect(humanPane(page).getByText("Trip cancelled")).toBeVisible();
    await expect(reviewerRow(page, "Department head")).toContainText("Approved");
    await expect(reviewerRow(page, "CFO")).toContainText("Declined");
    const trip = await fetchTrip(page, id);
    expect(trip.stage).toBe("cancelled");
    expect(trip.paymentRecord).toBeUndefined();
    expect(trip.bookings.every((leg) => !leg.reference)).toBe(true);
  });

  test("browser Back from a trip returns to the Hub", async ({ page }) => {
    await startDemo(page, "Start guided demo");
    await page.goBack();
    await expect(page.getByRole("button", { name: "Start guided demo" })).toBeVisible();
    await expect(tripProgress(page)).toHaveCount(0);
  });
});
