import { classifyAllBusiness, clickOp, currentStep, expectBookingDone, humanPane, rand, reviewerRow } from "../fixtures";
import { submitClaim } from "./receipt-helpers";
import {
  DURBAN_PROMPT, approvalsRow, expect, fullName, getTrip, people, planTrip, signIn, startTile, test, expectBookedAsApprover } from "./auth-fixtures";

/**
 * Who sees and does what, with real sign-in. Every person signs in through
 * /login in their own browser context.
 *
 * Accounts (tests/e2e/auth/prepare-data.ts): employee = Sipho van Rooyen
 * (manager Lerato Tshabalala); manager/department head = Lerato; CFO = Mandla
 * Pieterse; finance = Jacques Marais; peer = a generated employee in another
 * department whose approver is also Lerato.
 */

const decisionButtons = /^(Approve|Decline)( as (department head|CFO))?$/;

test.describe("employee", () => {
  test("plans a trip that goes to their manager, sees only their own trips, and cannot decide it", async ({ page, signInAs, allowResourceError }) => {
    const { employee, peer, manager } = people();

    // Someone else's trip, created through their own session.
    const peerPage = await signInAs("peer");
    const peerTrip = await planTrip(peerPage, DURBAN_PROMPT);

    await signIn(page, "employee");
    const ownTrip = await planTrip(page, DURBAN_PROMPT);

    // Submitted for approval: waiting on the manager, nothing booked.
    await expect(currentStep(page)).toContainText("Manager");
    await expect(page.getByText(`${fullName(manager)} · Manager`).first()).toBeVisible();
    await expect(reviewerRow(page, "Manager")).toContainText("Awaiting decision");
    await expect(humanPane(page).getByText("Only they can make this decision.")).toBeVisible();
    // No clickable decision anywhere on the page (human pane or assistant rail).
    const decisions = page.getByRole("button", { name: decisionButtons });
    for (const button of await decisions.all()) await expect(button).toBeDisabled();
    const own = await getTrip(page, ownTrip);
    expect(own.ownerId).toBe(employee.id);
    expect(own.stage).toBe("approve");
    expect(own.paymentRecord).toBeUndefined();

    // My Trips lists the employee's trip and not the peer's.
    await page.getByRole("button", { name: "My Trips", exact: true }).click();
    await expect(page.getByRole("heading", { name: "My Trips" })).toBeVisible();
    await expect(page.getByRole("button", { name: `Open Durban ${ownTrip}` })).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(peerTrip) })).toHaveCount(0);
    await expect(page.getByText(peerTrip)).toHaveCount(0);
    await expect(page.getByText(fullName(peer))).toHaveCount(0);

    // The Approvals queue shows the employee's own request as "Open", never as a decision.
    const row = await approvalsRow(page, "Durban", ownTrip);
    await expect(row).toBeVisible();
    await expect(row).toContainText(`Waiting on ${fullName(manager)}`);
    await expect(page.getByRole("button", { name: `Review Durban ${ownTrip}` })).toHaveCount(0);
    await expect(page.getByText(peerTrip)).toHaveCount(0);

    // Opening the peer's trip by address shows nothing of it.
    allowResourceError(new RegExp(`^/api/trips/${peerTrip}$`), 404);
    await page.goto(`/#trip/${peerTrip}`);
    await expect(page.getByText("This trip doesn't exist, or it isn't shared with you.")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Trip progress" })).toHaveCount(0);
    await expect(page.getByText(fullName(peer))).toHaveCount(0);
  });
});

test.describe("approver", () => {
  test("the manager sees a request waiting on them and approves it; booking and payment follow", async ({ signInAs }) => {
    const { employee } = people();
    const employeePage = await signInAs("employee");
    const id = await planTrip(employeePage, DURBAN_PROMPT);

    const managerPage = await signInAs("manager");
    const row = await approvalsRow(managerPage, "Durban", id);
    await expect(row).toContainText("Your decision");
    await row.click();
    await expect(managerPage).toHaveURL(new RegExp(`#trip/${id}$`));
    await expect(humanPane(managerPage)).toContainText(new RegExp(`Requested by\\s*${fullName(employee)}`));
    await clickOp(managerPage, "Approve");

    await expect(reviewerRow(managerPage, "Manager")).toContainText("Approved");
    await expectBookedAsApprover(managerPage);

    // The traveller sees the approval and the simulated payment.
    await employeePage.reload();
    await expect(reviewerRow(employeePage, "Manager")).toContainText("Approved");
    await expect(humanPane(employeePage).getByText(/Payment reference CHG-/)).toBeVisible();
    const trip = await getTrip(employeePage, id);
    expect(trip.paymentRecord?.chargedZar).toBeGreaterThan(0);
    expect(trip.approvals.some((decision) => decision.approverId === people().manager.id)).toBe(true);
  });

  test("two-step approval: the department head cannot approve for the CFO; only the CFO completes it", async ({ signInAs }) => {
    const { manager, cfo } = people();
    const employeePage = await signInAs("employee");
    const id = await startTile(employeePage, "Start two-step approval");
    await expect(reviewerRow(employeePage, "Department head")).toContainText(fullName(manager));
    await expect(reviewerRow(employeePage, "CFO")).toContainText(fullName(cfo));

    // The CFO cannot jump the queue: their step is not open yet.
    const cfoEarly = await signInAs("cfo");
    const earlyRow = await approvalsRow(cfoEarly, "Lagos", id);
    await expect(earlyRow).toBeVisible();
    await expect(cfoEarly.getByRole("button", { name: `Review Lagos ${id}` })).toHaveCount(0);

    const headPage = await signInAs("manager");
    await (await approvalsRow(headPage, "Lagos", id)).click();
    await clickOp(headPage, "Approve as department head");
    await expect(reviewerRow(headPage, "Department head")).toContainText("Approved");
    await expect(currentStep(headPage)).toContainText(/Finance|CFO/);

    // Now waiting on the CFO: the department head has no CFO decision to click.
    await expect(humanPane(headPage).getByText(`Waiting on ${fullName(cfo)} · CFO`)).toBeVisible();
    for (const button of await headPage.getByRole("button", { name: decisionButtons }).all()) await expect(button).toBeDisabled();
    // Nor through the API, even naming the CFO as the actor.
    const forged = await headPage.request.post(`/api/trips/${id}/advance`, {
      data: { opKey: "finance-approve", actorId: cfo.id, expectedStage: "finance-approve" },
    });
    expect(forged.status()).toBe(403);
    let trip = await getTrip(headPage, id);
    expect(trip.stage).toBe("finance-approve");
    expect(trip.paymentRecord).toBeUndefined();
    expect(trip.bookings.every((leg) => !leg.reference || leg.status === "draft")).toBe(true);

    // The CFO signs in and completes it.
    const cfoPage = await signInAs("cfo");
    const row = await approvalsRow(cfoPage, "Lagos", id);
    await expect(row).toContainText("Your decision");
    await row.click();
    await clickOp(cfoPage, "Approve as CFO");
    await expectBookedAsApprover(cfoPage);
    await expect(reviewerRow(cfoPage, "CFO")).toContainText("Approved");
    trip = await getTrip(employeePage, id);
    expect(trip.paymentRecord?.chargedZar).toBe(41240);
  });

  test("a declined trip is cancelled and never paid", async ({ signInAs }) => {
    const employeePage = await signInAs("employee");
    const id = await planTrip(employeePage, DURBAN_PROMPT);

    const managerPage = await signInAs("manager");
    await (await approvalsRow(managerPage, "Durban", id)).click();
    await humanPane(managerPage).getByLabel("Decision note").fill("Budget for this quarter is already committed.");
    await clickOp(managerPage, "Decline");
    await expect(humanPane(managerPage).getByText("Trip cancelled")).toBeVisible();

    await employeePage.reload();
    await expect(humanPane(employeePage).getByText("Trip cancelled")).toBeVisible();
    await expect(reviewerRow(employeePage, "Manager")).toContainText("Declined");
    await expect(humanPane(employeePage).getByText(/Payment reference CHG-/)).toHaveCount(0);
    await expect(humanPane(employeePage).getByRole("button", { name: "Reconcile expenses" })).toHaveCount(0);
    const trip = await getTrip(employeePage, id);
    expect(trip.stage).toBe("cancelled");
    expect(trip.paymentRecord).toBeUndefined();
    expect(trip.bookings.every((leg) => !leg.reference || leg.status === "draft")).toBe(true);
  });
});

test.describe("finance", () => {
  test("finance reconciles an employee's expenses through to the journal", async ({ signInAs }) => {
    // Employee books (manager approves) and starts reconciliation.
    const employeePage = await signInAs("employee");
    const bookingId = await startTile(employeePage, "Start guided demo");
    const managerPage = await signInAs("manager");
    await (await approvalsRow(managerPage, "Cape Town", bookingId)).click();
    await clickOp(managerPage, "Approve");
    await expectBookedAsApprover(managerPage);

    await employeePage.reload();
    await expectBookingDone(employeePage);
    await clickOp(employeePage, "Reconcile expenses");
    await expect(employeePage).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
    const expenseId = decodeURIComponent(new URL(employeePage.url()).hash.replace(/^#trip\//, ""));
    // With real sign-in the claim starts empty: no sample receipts.
    const empty = await employeePage.request.get(`/api/expenses?tripId=${encodeURIComponent(expenseId)}`);
    expect(empty.status()).toBe(200);
    expect((await empty.json() as { receipts: unknown[] }).receipts).toEqual([]);

    // The employee enters the receipts by hand (with the document), as the
    // signed-in employee. The minibar line is one the rules flag.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const receipts = [
      { vendor: "Bolt · hotel → airport", category: "ground", amount: 230, vatZar: 30 },
      { vendor: "Protea Hotel Sandton", category: "hotel", amount: 2300, vatZar: 300 },
      { vendor: "Hotel minibar", category: "meals", amount: 230, vatZar: 30 },
    ];
    const states: string[] = [];
    for (const [index, receipt] of receipts.entries()) {
      const response = await employeePage.request.post("/api/expenses/receipts", {
        multipart: {
          data: JSON.stringify({
            tripId: expenseId, date: "2026-09-14", currency: "ZAR", ...receipt,
            invoice: { kind: "abridged", supplierVatNumber: "4123456789", invoiceNumber: `E2E-${index + 1}` },
          }),
          file: { name: `receipt-${index + 1}.png`, mimeType: "image/png", buffer: png },
        },
      });
      expect(response.status(), await response.text()).toBe(201);
      const body = await response.json() as { entry: { mode: string; ocr: boolean }; item: { state: string } };
      expect(body.entry).toMatchObject({ mode: "manual", ocr: false });
      states.push(body.item.state);
    }
    expect(states).toEqual(["auto-approved", "auto-approved", "pending"]);
    // D4 (round 9): finance sees the claim once the employee submits it.
    await submitClaim(employeePage, expenseId);

    // Finance finds it in Expenses and runs it to the posted journal.
    const financePage = await signInAs("finance");
    await financePage.getByRole("button", { name: "Expenses", exact: true }).click();
    const queue = financePage.getByRole("region", { name: "Reconciliation queue" });
    await queue.getByRole("button", { name: `Open Cape Town ${expenseId}` }).click();
    const pane = humanPane(financePage);
    // Submitted claims open at "Review exceptions": the claim total is in the header.
    await expect(financePage.getByRole("main")).toContainText(rand(2760));
    await expect(pane.getByText("Hotel minibar", { exact: true })).toBeVisible();
    await classifyAllBusiness(financePage);
    await clickOp(financePage, "Continue to VAT summary");
    await expect(pane.getByText(rand(360)).first()).toBeVisible();
    await clickOp(financePage, "Review simulated journal");
    await expect(pane.getByText(/JE-[0-9A-F]+/)).toBeVisible();
    await clickOp(financePage, "Finish reconciliation");
    await expect(pane.getByText("Expenses reconciled")).toBeVisible();
    expect((await getTrip(financePage, expenseId)).stage).toBe("done");

    await financePage.getByRole("button", { name: "Expenses", exact: true }).click();
    await expect(financePage.getByRole("region", { name: "Completed reconciliations" })
      .getByRole("button", { name: new RegExp(expenseId) })).toBeVisible();
  });

  test("finance can open the audit trail; an employee gets a clear refusal", async ({ signInAs, allowResourceError }) => {
    // There is no audit page in the workspace yet: /api/audit is the only way in.
    const financePage = await signInAs("finance");
    const ok = await financePage.goto("/api/audit");
    expect(ok?.status()).toBe(200);
    const audit = await ok!.json() as { entries: Array<{ action: string }>; chainOk: boolean };
    expect(audit.chainOk).toBe(true);
    expect(audit.entries.some((entry) => entry.action === "auth:login")).toBe(true);

    allowResourceError(/^\/api\/audit$/, 403);
    const employeePage = await signInAs("employee");
    const refused = await employeePage.goto("/api/audit");
    expect(refused?.status()).toBe(403);
    await expect(employeePage.getByText("You do not have access to this resource.")).toBeVisible();
    expect(await employeePage.content()).not.toContain("auth:login");
  });
});
