import { type Page } from "@playwright/test";
import { approvalSheet, humanPane, reviewerRow } from "../fixtures";
import { DURBAN_PROMPT, approvalsRow, expect, fullName, getTrip, people, planTrip, startTile, test, expectBookedAsApprover } from "./auth-fixtures";
import { addReceipt, emptyClaim, submitClaim } from "./receipt-helpers";

/**
 * Pages stay current while other people act: open pages follow a decision
 * without a reload (focus, visibility, a 10 s interval while visible), a
 * hidden tab sends nothing, re-clicking the current nav item reloads, and a
 * decision made from a stale second tab changes nothing and says who decided.
 */

const LIVE = { timeout: 15_000 };

/** Make the page report itself hidden (or visible again) and fire visibilitychange. */
async function setVisibility(page: Page, state: "hidden" | "visible") {
  await page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

const receiptsToDecide = (page: Page) => page.getByRole("button", { name: /^Receipts to decide: \d+\. Open expense review$/ });
async function receiptsCount(page: Page): Promise<number> {
  return Number(/Receipts to decide: (\d+)/.exec((await receiptsToDecide(page).getAttribute("aria-label")) ?? (await receiptsToDecide(page).innerText()))?.[1]);
}

test.describe("live refresh", () => {
  test("the manager approves; the owner's and a fellow traveller's open pages follow without a reload", async ({ signInAs }) => {
    const owner = await signInAs("employee");
    const id = await startTile(owner, "Start guided demo");
    const companion = await signInAs("companion");
    await companion.goto(`/#trip/${id}`);
    await expect(companion.getByText("You are travelling on this trip", { exact: false })).toBeVisible();
    await expect(companion.getByText("Waiting for approval", { exact: true })).toBeVisible();
    await expect(reviewerRow(owner, "Manager")).not.toContainText("Approved");

    const manager = await signInAs("manager");
    await (await approvalsRow(manager, "Cape Town", id)).click();
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expectBookedAsApprover(manager);

    // Neither page is reloaded or navigated.
    await expect(reviewerRow(owner, "Manager")).toContainText("Approved", LIVE);
    await expect(companion.getByText("Waiting for approval", { exact: true })).toHaveCount(0, LIVE);
    await expect(companion.getByRole("main")).not.toContainText("Quoted", LIVE);
  });

  test("the finance Home count follows a new flagged receipt without a reload", async ({ signInAs }) => {
    const finance = await signInAs("finance");
    await expect(receiptsToDecide(finance)).toBeVisible();
    const before = await receiptsCount(finance);
    const employee = await signInAs("employee");
    const manager = await signInAs("manager");
    const claimId = await emptyClaim(employee, manager);
    // No document: the "Missing receipt" rule sends it to finance, once submitted (D4).
    await addReceipt(employee, { supplier: "Truth Coffee", amount: "76" });
    await finance.reload();
    await expect(receiptsToDecide(finance)).toBeVisible();
    expect(await receiptsCount(finance), "a draft claim is not counted").toBe(before);
    await submitClaim(employee, claimId);
    await expect.poll(() => receiptsCount(finance), LIVE).toBe(before + 1);
  });

  test("a hidden tab sends no requests; it catches up as soon as it is shown again", async ({ signInAs }) => {
    const owner = await signInAs("employee");
    const id = await planTrip(owner, DURBAN_PROMPT);
    // Let the page finish loading what the submission changed before hiding it.
    await owner.waitForLoadState("networkidle");
    const requests: string[] = [];
    owner.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url()); });

    await setVisibility(owner, "hidden");
    requests.length = 0;
    const manager = await signInAs("manager");
    await manager.goto(`/#trip/${id}`);
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expectBookedAsApprover(manager);
    // Longer than the 10 s interval: still nothing from the hidden tab.
    await owner.waitForTimeout(11_000);
    expect(requests, "requests from a hidden tab").toEqual([]);
    await expect(reviewerRow(owner, "Manager")).not.toContainText("Approved");

    await setVisibility(owner, "visible");
    await expect(reviewerRow(owner, "Manager")).toContainText("Approved", { timeout: 5_000 });
    expect(requests.length).toBeGreaterThan(0);
  });

  test("clicking the page you are on reloads it at once", async ({ signInAs }) => {
    const manager = await signInAs("manager");
    await manager.getByRole("button", { name: "Approvals", exact: true }).click();
    await expect(manager.getByRole("heading", { name: "Approvals queue" })).toBeVisible();
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    const row = manager.getByRole("button", { name: `Review Durban ${id}` });
    const refreshed = manager.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/api/"), { timeout: 2_000 });
    await manager.getByRole("button", { name: "Approvals", exact: true }).click();
    await refreshed;
    // Well inside the 10 s interval, so the click did it.
    await expect(row).toBeVisible({ timeout: 3_000 });
  });
});

test.describe("stale second tab", () => {
  test("manager: decline in one tab, approve in the other: it says who declined and changes nothing", async ({ signInAs, allowResourceError }) => {
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 403);
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 409);
    const employee = await signInAs("employee");
    const id = await planTrip(employee, DURBAN_PROMPT);
    const tabA = await signInAs("manager");
    const tabB = await tabA.context().newPage();
    await tabA.goto(`/#trip/${id}`);
    await tabB.goto(`/#trip/${id}`);
    await approvalSheet(tabA).getByLabel("Decision note").fill("Not this quarter.");
    await approvalSheet(tabA).getByRole("button", { name: "Decline", exact: true }).click();
    await expect(humanPane(tabA).getByText("Trip cancelled")).toBeVisible();
    // Tab B has not refreshed yet: its Approve button is still there.
    await approvalSheet(tabB).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(tabB.getByText(`Already declined by ${fullName(people().manager)}`, { exact: false })).toBeVisible({ timeout: 5_000 });
    await expect(tabB.getByText("nothing was changed by this click", { exact: false })).toBeVisible();
    await expect(tabB.getByText("You don't have access to this.", { exact: false })).toHaveCount(0);
    const trip = await getTrip(tabB, id);
    expect(trip.status).toBe("cancelled");
    expect(trip.approvals.map((approval) => approval.decision)).not.toContain("approve");
  });

  test("CFO step: decline in one tab, approve in the other: it says who declined and changes nothing", async ({ signInAs, allowResourceError }) => {
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 403);
    allowResourceError(/^\/api\/trips\/TRIP-\d+\/advance$/, 409);
    const employee = await signInAs("employee");
    const id = await startTile(employee, "Start two-step approval");
    const head = await signInAs("manager");
    await (await approvalsRow(head, "Lagos", id)).click();
    await approvalSheet(head).getByRole("button", { name: "Approve as department head", exact: true }).click();
    await expect.poll(async () => (await getTrip(head, id)).stage).toBe("finance-approve");

    const tabA = await signInAs("cfo");
    const tabB = await tabA.context().newPage();
    await tabA.goto(`/#trip/${id}`);
    await tabB.goto(`/#trip/${id}`);
    await approvalSheet(tabA).getByLabel("Decision note").fill("Business class is not approved this year.");
    await approvalSheet(tabA).getByRole("button", { name: "Decline as CFO", exact: true }).click();
    await expect(humanPane(tabA).getByText("Trip cancelled")).toBeVisible();
    await approvalSheet(tabB).getByRole("button", { name: "Approve as CFO", exact: true }).click();
    await expect(tabB.getByText(`Already declined by ${fullName(people().cfo)}`, { exact: false })).toBeVisible({ timeout: 5_000 });
    await expect(tabB.getByText("nothing was changed by this click", { exact: false })).toBeVisible();
    const trip = await getTrip(tabB, id);
    expect(trip.status).toBe("cancelled");
    expect(trip.bookings.filter((booking) => booking.status === "confirmed")).toEqual([]);
  });
});
