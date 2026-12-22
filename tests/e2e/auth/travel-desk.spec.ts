import { type Locator, type Page } from "@playwright/test";
import { approvalSheet } from "../fixtures";
import { DURBAN_PROMPT, approvalsRow, expect, expectBookedAsApprover, fullName, getTrip, people, planTrip, test } from "./auth-fixtures";
import { PDF } from "./receipt-helpers";

/*
 * Travel desk (rounds 10–12), by clicks on its page (round 11): an
 * administrator grants the permission in the Users panel; the desk finds the
 * booked trip under its queue tabs, records reference, price and e-ticket per
 * item and marks it issued; a price above the tolerance goes to the approver,
 * who approves it from Approvals; the traveller's trip page then shows every
 * booking issued. The identity route has no screen yet (the desk sheet's
 * identity block is still to be wired), so who may read the travellers'
 * documents is checked at its API: the desk person yes, an administrator
 * without the permission no (403).
 */

const pdf = { name: "e-ticket.pdf", mimeType: "application/pdf", buffer: PDF };

async function setDeskPermission(admin: Page, on: boolean) {
  const { peer } = people();
  await admin.getByRole("button", { name: "Users", exact: true }).click();
  await admin.getByRole("searchbox", { name: "Search by name or email" }).fill(peer.email);
  await admin.getByRole("button", { name: `Open ${fullName(peer)}, ${peer.email}` }).click();
  const section = admin.getByTestId("travel-desk-permission");
  const box = section.getByRole("checkbox", { name: /May issue tickets as the travel desk/ });
  if ((await box.isChecked()) !== on) {
    await box.click();
    await expect(section.getByRole("status")).toBeVisible();
  }
  await expect(box).toBeChecked({ checked: on });
}

const tab = (page: Page, name: RegExp) => page.getByRole("tablist", { name: "Which trips" }).getByRole("tab", { name });

async function fillItem(item: Locator, reference: string, price: number) {
  await item.getByLabel("Supplier reference").fill(reference);
  await item.getByLabel("Price paid").fill(String(price));
  await item.getByLabel(/^(E-ticket|Voucher or confirmation) \(PDF/).setInputFiles(pdf);
  await item.getByRole("button", { name: "Save", exact: true }).click();
}

test("the desk issues a booked trip by clicks; a higher price waits for the approver; the traveller sees it issued", async ({ signInAs, allowResourceError }) => {
  test.setTimeout(150_000);
  allowResourceError(/^\/api\/travel-desk\//, 403);
  const admin = await signInAs("admin");
  const desk = await signInAs("peer");
  expect((await desk.request.get("/api/travel-desk/trips")).status(), "no desk access before the grant").toBe(403);
  await expect(desk.getByRole("button", { name: "Travel desk", exact: true })).toHaveCount(0);

  await setDeskPermission(admin, true);
  try {
    // Booked by clicks: Sipho submits, Lerato approves.
    const owner = await signInAs("employee");
    const id = await planTrip(owner, DURBAN_PROMPT);
    const manager = await signInAs("manager");
    await (await approvalsRow(manager, "Durban", id)).click();
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expectBookedAsApprover(manager);
    await expect.poll(async () => (await getTrip(owner, id)).stage, { timeout: 30_000 }).toBe("done");

    // The desk person (signed in again for the new permission) finds it to issue.
    const deskPage = await signInAs("peer");
    await deskPage.getByRole("button", { name: "Travel desk", exact: true }).click();
    await expect(deskPage.getByRole("heading", { name: "Travel desk", level: 1 })).toBeVisible();
    await tab(deskPage, /^To issue \(\d+\)$/).click();
    const queue = deskPage.getByTestId("desk-queue");
    await queue.getByRole("button", { name: `Open the desk sheet for ${id}` }).click();
    const sheet = deskPage.getByRole("complementary", { name: `Desk sheet for ${id}` });
    const items = sheet.getByTestId("desk-item");
    await expect(items).toHaveCount(3);

    // Identity is the desk's alone: the desk person reads it, the admin (no permission) does not.
    const identity = await deskPage.request.get(`/api/travel-desk/trips/${id}/travellers`);
    expect(identity.status(), await identity.text()).toBe(200);
    expect(((await identity.json()).travellers as Array<{ name: string }>).map((t) => t.name)).toEqual([fullName(people().employee)]);
    const refused = await admin.request.get(`/api/travel-desk/trips/${id}/travellers`);
    expect(refused.status()).toBe(403);
    expect((await refused.json()).code).toBe("travel_desk_permission");

    // Both flights at the approved price (R 755, R 920), with their e-tickets, then issued.
    const flightPrices = [755, 920];
    for (const [index, price] of flightPrices.entries()) {
      const item = items.nth(index);
      await expect(item).toContainText("Flight");
      await fillItem(item, `E2E${index + 1}PNR`, price);
      await expect(sheet.getByTestId("desk-result")).toBeVisible();
      await expect(item.getByTestId("desk-missing")).toHaveCount(0);
      await item.getByRole("button", { name: "Mark issued" }).click();
      await expect(item.getByRole("button", { name: "Reopen" })).toBeVisible();
    }

    // The hotel at R 600 more than approved (R 1 133): over the 5 % / R 500 tolerance.
    const hotel = items.nth(2);
    await expect(hotel).toContainText("City Lodge Durban");
    await fillItem(hotel, "CLD-E2E-77", 1733);
    await expect(hotel.getByTestId("desk-price-review")).toBeVisible();
    await expect(hotel.getByRole("button", { name: "Mark issued" })).toBeDisabled();
    await sheet.getByRole("button", { name: "Close the desk sheet" }).click();
    await tab(deskPage, /^Price decision pending \(\d+\)$/).click();
    await expect(queue.getByRole("button", { name: `Open the desk sheet for ${id}` })).toBeVisible();

    // Lerato approves the higher price from Approvals.
    await manager.getByRole("button", { name: "Approvals", exact: true }).click();
    const decision = manager.getByTestId("price-decision").filter({ hasText: id });
    await expect(decision).toContainText("City Lodge Durban");
    await decision.getByRole("button", { name: "Approve the higher price" }).click();
    await expect(manager.getByTestId("price-decision-done")).toBeVisible();

    // The desk issues the hotel; the trip moves to Issued.
    await tab(deskPage, /^All$/).click();
    await queue.getByRole("button", { name: `Open the desk sheet for ${id}` }).click();
    await expect(items.nth(2).getByRole("button", { name: "Mark issued" })).toBeEnabled();
    await items.nth(2).getByRole("button", { name: "Mark issued" }).click();
    await expect(items.nth(2).getByRole("button", { name: "Reopen" })).toBeVisible();
    await sheet.getByRole("button", { name: "Close the desk sheet" }).click();
    await tab(deskPage, /^Issued \(\d+\)$/).click();
    await expect(queue.getByRole("button", { name: `Open the desk sheet for ${id}` })).toBeVisible();
    await expect(queue.getByRole("row").filter({ hasText: id }).getByTestId("desk-issued-count")).toHaveText("3 of 3");

    // The traveller sees each booking issued, with its reference.
    await owner.goto(`/#trip/${id}`);
    const issued = owner.getByTestId("trip-issue");
    await expect(issued).toHaveCount(3);
    for (const reference of ["E2E1PNR", "E2E2PNR", "CLD-E2E-77"]) await expect(owner.getByRole("main")).toContainText(`Issued · reference ${reference}`);
  } finally {
    await setDeskPermission(admin, false);
  }
  expect((await desk.request.get("/api/travel-desk/trips")).status(), "no desk access after the grant is withdrawn").toBe(403);
});
