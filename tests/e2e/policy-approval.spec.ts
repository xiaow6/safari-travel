import {
  approvalSheet, clickOp, currentStep, expect, expectInFirstScreen, fetchTrip, humanPane, openHub, planOverPolicyTrip,
  rand, reviewerRow, startDemo, test,
} from "./fixtures";

/**
 * Over-policy reason and the one-screen approval page, in the scripted demo.
 * The demo acts each role in turn on the same page, so the "approver's page"
 * is the same trip page once it reaches the decision.
 */

const REASON = "Quarterly FSCA review needs the whole risk team on site.";

test.describe("over-policy request", () => {
  test("the hold shows on open: the reason box before any submit, and 'Needs a policy reason' in My Trips", async ({ page }) => {
    // Was a round 6 defect (the box appeared only after a refused submit).
    await openHub(page);
    const id = await planOverPolicyTrip(page, "");
    await expect(humanPane(page).getByLabel("Reason for going outside travel policy")).toBeVisible({ timeout: 3_000 });
    await page.getByRole("button", { name: "My Trips", exact: true }).click();
    await expect(page.getByRole("button", { name: `Open Cape Town ${id}` })).toContainText("Needs a policy reason");
    // Reopened from the list, the box is there at once.
    await page.getByRole("button", { name: `Open Cape Town ${id}` }).click();
    await expect(humanPane(page).getByLabel("Reason for going outside travel policy")).toBeVisible({ timeout: 3_000 });
  });

  test("stops at plan, refuses a short reason, and shows a proper reason to the approver", async ({ page, allowResourceError }) => {
    // The server answers the first submit with 422 (reason required); the
    // page then shows the reason box. See known-defects.spec.ts.
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 422);
    await openHub(page);
    const id = await planOverPolicyTrip(page, "");

    // Held at plan: nothing submitted, nobody asked to decide.
    let trip = await fetchTrip(page, id) as Awaited<ReturnType<typeof fetchTrip>> & { submissionHold?: { ruleIds: string[] } };
    expect(trip.stage).toBe("plan");
    expect(trip.submissionHold?.ruleIds).toContain("R02-tier-cap");
    await expect(currentStep(page)).toContainText("Trip brief");
    await expect(humanPane(page).getByText(rand(40750)).first()).toBeVisible();

    const pane = humanPane(page);
    const submit = pane.getByRole("button", { name: "Confirm and submit for approval" });
    await submit.click();
    const reason = pane.getByLabel("Reason for going outside travel policy");
    await expect(reason).toBeVisible();
    await expect(reason).toBeFocused();
    await expect(pane.getByText("This trip is outside travel policy, so it can only be submitted with a reason.")).toBeVisible();
    expect((await fetchTrip(page, id)).stage).toBe("plan");

    // Too short: refused on the page, still at plan.
    await reason.fill("Too short");
    await submit.click();
    await expect(pane.getByRole("alert").filter({ hasText: "at least 10 characters" })).toBeVisible();
    expect((await fetchTrip(page, id)).stage).toBe("plan");

    // A proper reason submits it; the approver's sheet shows the reason with the exception.
    await reason.fill(REASON);
    await submit.click();
    await expect(currentStep(page)).toContainText("Manager");
    const sheet = approvalSheet(page);
    await expect(sheet.getByTestId("policy-justification")).toContainText(REASON);
    await expect(sheet).toContainText(/R\s?5[\s,  ]?750 over/);
    await expect(sheet.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
    trip = await fetchTrip(page, id);
    expect(trip.stage).toBe("approve");
    expect((trip as unknown as { policyJustification?: { text: string } }).policyJustification?.text).toBe(REASON);
    expect(trip.paymentRecord).toBeUndefined();
  });
});

test.describe("one-screen approval page at 1440×900", () => {
  test("single route: amount, decision note and both buttons fit the first screen", async ({ page }) => {
    await startDemo(page, "Start guided demo");
    const sheet = approvalSheet(page);
    await expectInFirstScreen(page, {
      amount: sheet.getByTestId("decision-explanation"),
      note: sheet.getByLabel("Decision note"),
      approve: sheet.getByRole("button", { name: "Approve", exact: true }),
      decline: sheet.getByRole("button", { name: "Decline", exact: true }),
    });
    await expect(sheet.getByTestId("decision-explanation")).toContainText(rand(29860));
  });

  test("single route with a traveller's reason: the reason fits too", async ({ page, allowResourceError }) => {
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 422);
    await openHub(page);
    await planOverPolicyTrip(page, "");
    const pane = humanPane(page);
    await pane.getByRole("button", { name: "Confirm and submit for approval" }).click();
    await pane.getByLabel("Reason for going outside travel policy").fill(REASON);
    await pane.getByRole("button", { name: "Confirm and submit for approval" }).click();
    await expect(currentStep(page)).toContainText("Manager");
    // Measure the decision page as the approver first opens it.
    await page.reload();
    const sheet = approvalSheet(page);
    await expectInFirstScreen(page, {
      amount: sheet.getByTestId("decision-explanation"),
      reason: sheet.getByTestId("policy-justification"),
      approve: sheet.getByRole("button", { name: "Approve", exact: true }),
      decline: sheet.getByRole("button", { name: "Decline", exact: true }),
    });
  });

  test("dual route: the department head's and the CFO's sheets both fit", async ({ page }) => {
    await startDemo(page, "Start two-step approval");
    const sheet = approvalSheet(page);
    const parts = (approve: string, decline: string) => ({
      amount: sheet.getByTestId("decision-explanation"),
      reason: sheet.getByTestId("policy-justification"),
      approve: sheet.getByRole("button", { name: approve, exact: true }),
      decline: sheet.getByRole("button", { name: decline, exact: true }),
    });
    await expectInFirstScreen(page, parts("Approve as department head", "Decline as department head"));
    await expect(sheet.getByTestId("decision-explanation")).toContainText(rand(41240));

    await clickOp(page, "Approve as department head");
    await expect(reviewerRow(page, "CFO")).toContainText(/Your turn|Awaiting decision/);
    await page.reload();
    await expectInFirstScreen(page, parts("Approve as CFO", "Decline as CFO"));
  });
});

test.describe("decline needs a reason", () => {
  for (const route of [
    { tile: "Start guided demo", decline: "Decline", role: "Manager" },
    { tile: "Start two-step approval", decline: "Decline as department head", role: "Department head" },
  ] as const) {
    test(`${route.role}: Decline without a note is blocked; with a note it cancels and nothing is paid`, async ({ page }) => {
      const id = await startDemo(page, route.tile);
      const sheet = approvalSheet(page);
      const advances: string[] = [];
      page.on("request", (request) => { if (request.url().endsWith("/advance")) advances.push(request.postData() ?? ""); });

      await sheet.getByRole("button", { name: route.decline, exact: true }).click();
      await expect(page.getByText("Add a reason before declining.", { exact: false })).toBeVisible();
      await expect(sheet.getByLabel("Decision note")).toBeFocused();
      expect(advances, "nothing is sent without a reason").toEqual([]);
      expect((await fetchTrip(page, id)).stage).not.toBe("cancelled");

      await sheet.getByLabel("Decision note").fill("Not this quarter: the budget is committed.");
      await sheet.getByRole("button", { name: route.decline, exact: true }).click();
      await expect(humanPane(page).getByText("Trip cancelled")).toBeVisible();
      await expect(reviewerRow(page, route.role)).toContainText("Declined");
      const trip = await fetchTrip(page, id);
      expect(trip.stage).toBe("cancelled");
      expect(trip.paymentRecord).toBeUndefined();
      expect(trip.bookings.every((leg) => !leg.reference || leg.status === "draft")).toBe(true);
    });
  }

  test("CFO: Decline as CFO without a note is blocked as well", async ({ page }) => {
    const id = await startDemo(page, "Start two-step approval");
    await clickOp(page, "Approve as department head");
    await expect(reviewerRow(page, "CFO")).toContainText(/Your turn|Awaiting decision/);
    await approvalSheet(page).getByRole("button", { name: "Decline as CFO", exact: true }).click();
    await expect(page.getByText("Add a reason before declining.", { exact: false })).toBeVisible();
    expect((await fetchTrip(page, id)).stage).toBe("finance-approve");
  });
});
