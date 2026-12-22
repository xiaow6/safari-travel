import { type Page } from "@playwright/test";
import { approvalSheet, humanPane } from "../fixtures";
import { DURBAN_PROMPT, approvalsRow, expect, getTrip, planTrip, test, expectBookedAsApprover } from "./auth-fixtures";

/**
 * Restricted destinations set by the administrator on the Destinations page,
 * and what they do to new requests: a blocked city stops the request, an
 * extra-approval country sends it to two-step approval, an advisory is shown
 * to traveller and approver. Organisation-wide: restored in finally.
 */

const LAGOS_PROMPT = "Fly me from Johannesburg to Lagos on 2026-10-06, returning 2026-10-07, for a client meeting.";
const CAPE_PROMPT = "Fly me from Johannesburg to Cape Town on 2026-10-06, returning 2026-10-07, for a client meeting.";
const BLOCK_NOTE = "Durban office closed for refurbishment; meet clients online.";
const NIGERIA_NOTE = "Security review required for all travel to Nigeria.";
const CAPE_NOTE = "Load-shedding in Cape Town this month.";
const CAPE_ADVICE = "Confirm the hotel has backup power.";

interface DestinationsView { destinations: Array<{ code: string; level: string; note: string; advisory?: string | null }> }

async function addDestination(form: ReturnType<Page["getByRole"]>, index: number, code: string, level: string, note: string, advice?: string) {
  await form.getByRole("button", { name: "Add destination" }).click();
  await form.getByLabel(`Destination ${index} code`).fill(code);
  await form.getByLabel(`${code} level`).selectOption({ label: level });
  await form.getByLabel(`${code} note`).fill(note);
  if (advice) await form.getByLabel(`${code} advice`).fill(advice);
}

/** Submit from the plan stage, giving a reason when the cart needs one (Lagos suppliers are B-BBEE Level 3). */
async function submit(page: Page) {
  const pane = humanPane(page);
  const reason = pane.getByLabel("Reason for going outside travel policy");
  if (await reason.count()) await reason.fill("Client meeting that cannot be held online.");
  await pane.getByRole("button", { name: "Confirm and submit for approval" }).click();
}

test("blocked, extra-approval and advisory destinations change new requests; an earlier request is unaffected", async ({ signInAs }) => {
  const admin = await signInAs("admin");
  const before = await (await admin.request.get("/api/admin/destinations")).json() as DestinationsView;
  try {
    await admin.request.put("/api/admin/destinations", { data: { destinations: [] } });
    const employee = await signInAs("employee");
    const manager = await signInAs("manager");
    // Submitted before any rule exists.
    const earlier = await planTrip(employee, DURBAN_PROMPT);
    await expect.poll(async () => (await getTrip(employee, earlier)).stage).toBe("approve");

    // The administrator sets the three rules by clicks.
    await admin.getByRole("button", { name: "Destinations", exact: true }).click();
    await expect(admin.getByRole("heading", { name: "Destinations", level: 1 })).toBeVisible();
    const form = admin.getByRole("form", { name: "Restricted destinations" });
    await addDestination(form, 1, "DUR", "Blocked", BLOCK_NOTE);
    await addDestination(form, 2, "NG", "Extra approval", NIGERIA_NOTE);
    await addDestination(form, 3, "CPT", "Advisory", CAPE_NOTE, CAPE_ADVICE);
    await form.getByRole("button", { name: "Save destinations" }).click();
    await expect(admin.getByTestId("destinations-result")).toBeVisible();
    const saved = await (await admin.request.get("/api/admin/destinations")).json() as DestinationsView;
    expect(saved.destinations.map((row) => [row.code, row.level]).sort()).toEqual([["CPT", "advisory"], ["DUR", "blocked"], ["NG", "extra-approval"]]);

    // Blocked: the stop card, no way to submit.
    const blocked = await planTrip(employee, DURBAN_PROMPT);
    const stop = employee.getByTestId("destination-blocked");
    await expect(stop).toBeVisible();
    await expect(stop).toContainText("This trip cannot be submitted");
    await expect(stop).toContainText(BLOCK_NOTE);
    await expect(humanPane(employee).getByRole("button", { name: "Confirm and submit for approval" })).toHaveCount(0);
    expect((await getTrip(employee, blocked)).stage).toBe("plan");

    // Extra approval: two-step, and the department head sees why.
    const lagos = await planTrip(employee, LAGOS_PROMPT);
    const notice = employee.getByTestId("destination-notice");
    await expect(notice).toContainText("Nigeria");
    await expect(notice).toContainText(NIGERIA_NOTE);
    // Within policy, the plan goes for approval by itself.
    if ((await getTrip(employee, lagos)).stage === "plan") await submit(employee);
    await expect.poll(async () => (await getTrip(employee, lagos)).stage, { timeout: 15_000 }).toBe("approve");
    await (await approvalsRow(manager, "Lagos", lagos)).click();
    const lagosSheet = approvalSheet(manager);
    await expect(lagosSheet.getByTestId("destination-notice")).toContainText(NIGERIA_NOTE);
    await expect(lagosSheet).toContainText("needs two approvals (department, then finance) because of its destination");
    await expect(lagosSheet.getByRole("button", { name: "Approve as department head", exact: true })).toBeVisible();

    // Advisory: shown while planning and on the approval page, without a restriction.
    const cape = await planTrip(employee, CAPE_PROMPT);
    await expect(employee.getByTestId("destination-notice")).toContainText(CAPE_NOTE);
    await expect(employee.getByTestId("destination-notice")).toContainText(CAPE_ADVICE);
    if ((await getTrip(employee, cape)).stage === "plan") await submit(employee);
    await expect.poll(async () => (await getTrip(employee, cape)).stage, { timeout: 15_000 }).toBe("approve");
    await manager.getByRole("button", { name: "My Trips", exact: true }).click();
    await (await approvalsRow(manager, "Cape Town", cape)).click();
    const capeSheet = approvalSheet(manager);
    await expect(capeSheet.getByTestId("destination-notice")).toContainText(CAPE_ADVICE);
    await expect(capeSheet.getByRole("button", { name: "Approve", exact: true })).toBeVisible();

    // The Durban request submitted before the block still goes through.
    await manager.getByRole("button", { name: "My Trips", exact: true }).click();
    await (await approvalsRow(manager, "Durban", earlier)).click();
    await expect(approvalSheet(manager).getByTestId("destination-notice")).toHaveCount(0);
    await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
    await expectBookedAsApprover(manager);
  } finally {
    const restored = await admin.request.put("/api/admin/destinations", {
      data: { destinations: before.destinations.map(({ code, level, note, advisory }) => ({ code, level, note, ...(advisory ? { advisory } : {}) })) },
    });
    expect(restored.status(), "destinations restored").toBe(200);
  }
});
