import { type Page } from "@playwright/test";
import { approvalSheet, expectBookingDone, humanPane } from "../fixtures";
import { approvalsRow, expect, fullName, getTrip, people, planTrip, test, tripIdFromUrl, DURBAN_PROMPT } from "./auth-fixtures";
import { receiptEntry, fillReceipt, submitClaim } from "./receipt-helpers";

/*
 * Round 9, Q2 of the UX walkthrough: the first hour of a pilot user in the
 * sample organisation, by clicks. Sipho plans a trip in plain words with
 * ordinary dates; his base city answers the departure question; the cart is in
 * policy, so it goes to his manager without a reason box; Lerato approves from
 * her queue and is offered her next request; Sipho sees the booked trip with
 * its dates in My Trips, claims a Kenyan-shilling receipt, and finance sees it
 * only once he submits the claim.
 *
 * Since round 10 the administrator sets Sipho's base city (Users panel) and a
 * KES reference rate (Exchange rates) by clicks; the test restores both
 * through the API. A typed request now waits for review (R1): Sipho sees the
 * cart and the other options, then selects "Submit for approval". The receipt
 * form prefills the rand amount from the company rate (V2).
 */

const REQUEST = "to Nairobi on 3 November for two nights to meet a supplier";
const KES_RATE = 0.1368;

type Rates = { updatedAt: string | null; rates: Array<{ currency: string; date: string }> };

async function withPilotSettings(admin: Page, rateDate: string, body: () => Promise<void>) {
  const before = await (await admin.request.get("/api/admin/fx-rates")).json() as Rates;
  const added = !before.rates.some((rate) => rate.currency === "KES" && rate.date === rateDate);
  try {
    // Sipho's base city, in his Users panel.
    await admin.getByRole("button", { name: "Users", exact: true }).click();
    const { employee } = people();
    await admin.getByRole("searchbox", { name: "Search by name or email" }).fill(employee.email);
    await admin.getByRole("button", { name: `Open ${fullName(employee)}, ${employee.email}` }).click();
    const panel = admin.getByRole("complementary", { name: "User details" });
    const details = panel.getByRole("form", { name: "Role, manager and department" });
    await details.getByLabel("Base city").selectOption({ label: "Johannesburg" });
    await details.getByRole("button", { name: "Save changes" }).click();
    await expect(details.getByRole("status")).toBeVisible();
    await expect.poll(async () => ((await (await admin.request.get("/api/admin/users/USR-sipho")).json()) as { user: { baseCity: string | null } }).user.baseCity).toBe("JNB");

    // A KES rate for the day, on Exchange rates.
    await admin.getByRole("button", { name: "Exchange rates", exact: true }).click();
    const form = admin.getByRole("form", { name: "Add a rate" });
    await form.getByLabel("Currency").selectOption("KES");
    await form.getByLabel("Date").fill(rateDate);
    await form.getByLabel("Rand for 1 KES").fill(String(KES_RATE));
    await form.getByLabel("Note (optional)").fill("e2e first hour");
    await form.getByRole("button", { name: "Save rate" }).click();
    await expect(admin.getByTestId("fx-result")).toHaveAttribute("role", "status");
    await expect(admin.getByRole("list", { name: "Latest rate per currency" })).toContainText("1 KES");

    await body();
  } finally {
    await admin.request.patch("/api/admin/users/USR-sipho", { data: { baseCity: null } });
    if (added) {
      const now = await (await admin.request.get("/api/admin/fx-rates")).json() as Rates;
      await admin.request.patch("/api/admin/fx-rates", { data: { updatedAt: now.updatedAt, remove: [{ currency: "KES", date: rateDate }] } });
    }
  }
}

const receiptCard = (page: Page, vendor: string, claimId: string) =>
  page.getByRole("article", { name: new RegExp(`^${vendor}, `) }).filter({ has: page.getByRole("button", { name: `Open claim ${claimId}` }) });

test("a pilot user's first hour: plain-words request, approval, My Trips, a foreign receipt, finance after submission", async ({ signInAs }) => {
  test.setTimeout(120_000);
  const { employee, manager } = people();
  const admin = await signInAs("admin");
  // The suites run on the fixed demo calendar (playwright.config.ts); the
  // receipt form dates a new receipt today while the trip is still ahead.
  const today = "2026-09-15";

  await withPilotSettings(admin, today, async () => {
    const traveller = await signInAs("employee");
    // Another request already waits for Lerato, so she has a next one to go to.
    const earlier = await planTrip(traveller, DURBAN_PROMPT);

    // Plain words, ordinary dates; no departure question once a base city is set.
    await traveller.getByRole("button", { name: "AI Hub", exact: true }).click();
    await traveller.getByRole("textbox", { name: "Describe your business trip" }).fill(REQUEST);
    await traveller.getByRole("button", { name: "Plan my trip" }).click();
    await expect(traveller).toHaveURL(/#trip\/TRIP-\d+/);
    const id = tripIdFromUrl(traveller);
    expect(id).not.toBe(earlier);
    const main = traveller.getByRole("main");
    // He reviews the cart (in policy: no reason box) and the other options, then submits.
    const cart = main.getByRole("region", { name: "Your cart" });
    await expect(cart).toBeVisible({ timeout: 30_000 });
    await expect(cart).toContainText("NBO");
    await expect(main.getByRole("region", { name: "Other options" })).toBeVisible();
    await expect(humanPane(traveller).getByLabel("Reason for going outside travel policy")).toHaveCount(0);
    await expect.poll(async () => (await getTrip(traveller, id)).stage).toBe("plan");
    await main.getByRole("button", { name: "Submit for approval", exact: true }).click();
    await expect(main.getByRole("heading", { name: "Your request · waiting for approval" })).toBeVisible({ timeout: 30_000 });
    await expect(main).toContainText("Johannesburg → Nairobi");
    await expect(main).toContainText("Tue, 3 Nov 2026 – Thu, 5 Nov 2026 · 2 nights");
    await expect(main).toContainText(`Waiting on ${fullName(manager)} · Manager`);
    await expect(main).toContainText("All rules met");
    await expect(main).not.toContainText(/departure city|Which city are you departing from/);
    await expect(humanPane(traveller).getByLabel("Reason for going outside travel policy")).toHaveCount(0);

    // Lerato approves from her queue and is offered the next request.
    const approver = await signInAs("manager");
    const row = await approvalsRow(approver, "Nairobi", id);
    await expect(row).toContainText("3–5 Nov 2026");
    await expect(row).toContainText(`requested by ${fullName(employee)}`);
    await row.click();
    await approvalSheet(approver).getByRole("button", { name: "Approve", exact: true }).click();
    const done = approver.getByTestId("decision-done");
    await expect(done).toContainText("Request approved", { timeout: 30_000 });
    await expect(done).toContainText(`${fullName(employee)}'s trip Johannesburg → Nairobi, 3–5 Nov 2026 is booked`);
    const next = done.getByRole("button", { name: /^Next request \(\d+ left\)$/ });
    await expect(next).toBeVisible();
    await next.click();
    await expect(approver).not.toHaveURL(new RegExp(`#trip/${id}$`));
    // The next one is another decision of hers (any route: "Approve" or "Approve as department head").
    await expect(approvalSheet(approver).getByRole("button", { name: /^Approve( as .+)?$/ })).toBeVisible();

    // Sipho finds the booked trip, with its dates, under Upcoming in My Trips.
    await traveller.getByRole("button", { name: "My Trips", exact: true }).click();
    const upcoming = traveller.getByRole("region", { name: "Upcoming" }).getByRole("button", { name: `Open Nairobi ${id}` });
    await expect(upcoming).toContainText("3–5 Nov 2026");
    await expect(upcoming).toContainText("Confirmed");
    await expect(traveller.getByRole("region", { name: "Waiting" }).getByRole("button", { name: `Open Nairobi ${id}` })).toHaveCount(0);

    // He claims a receipt paid in Kenyan shillings.
    await upcoming.click();
    await expectBookingDone(traveller);
    await humanPane(traveller).getByRole("button", { name: "Reconcile expenses" }).click();
    await expect(traveller).not.toHaveURL(new RegExp(`#trip/${id}$`));
    const claimId = tripIdFromUrl(traveller);
    const entry = receiptEntry(traveller);
    await entry.getByRole("button", { name: "Add a receipt" }).click();
    const form = entry.getByRole("form", { name: "New receipt" });
    const date = await form.getByLabel("Receipt date").inputValue();
    expect(date).toBe(today);
    // No document: the "Missing receipt" rule holds it for finance. The rand
    // amount comes from the company rate.
    await fillReceipt(form, { supplier: "Java House Westlands", category: "Meals", amount: "2450", currency: "KES" });
    await expect(form.getByLabel("Rand amount charged (R)")).toHaveValue((2450 * KES_RATE).toFixed(2));
    await expect(form.getByTestId("fx-rate-help")).toContainText(/Rate of 15 Sept 2026 from the company table \(1 KES = R\s/);
    await form.getByRole("button", { name: "Save receipt" }).click();
    await expect(entry.getByRole("status").filter({ hasText: "Added Java House Westlands" })).toBeVisible();
    await expect(humanPane(traveller)).toContainText("KES 2450");

    // Finance does not see the draft claim…
    const finance = await signInAs("finance");
    await finance.getByRole("button", { name: "Expense review", exact: true }).click();
    await expect(finance.getByRole("heading", { name: "Expense review", level: 1 })).toBeVisible();
    await expect(receiptCard(finance, "Java House Westlands", claimId)).toHaveCount(0);

    // …until Sipho submits it.
    await submitClaim(traveller, claimId);
    await finance.getByRole("button", { name: "Expense review", exact: true }).click();
    const card = receiptCard(finance, "Java House Westlands", claimId);
    await expect(card).toBeVisible();
    await expect(card).toContainText(fullName(employee));
    await expect(card).toContainText("KES");
  });
});
