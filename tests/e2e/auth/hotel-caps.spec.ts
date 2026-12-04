import { type Page } from "@playwright/test";
import { approvalSheet, humanPane, rand } from "../fixtures";
import { approvalsRow, expect, getTrip, startTile, test } from "./auth-fixtures";

/**
 * Hotel caps set by the administrator on the Hotel caps page, and what they
 * do to an employee's new Cape Town request. The caps are organisation-wide,
 * so the test restores what it found, whatever happens.
 */

interface CapsView {
  configured: boolean;
  defaultNightlyCapZar: number | null;
  seasons: Array<{ id: string; label: string; from: string; to: string }>;
  rows: Array<{ city: string; caps: Record<string, number | null> }>;
}

const capsBody = (view: CapsView) => view.configured
  ? { defaultNightlyCapZar: view.defaultNightlyCapZar, seasons: view.seasons, cities: view.rows.map((row) => ({ city: row.city, caps: row.caps })) }
  : { defaultNightlyCapZar: null, seasons: [], cities: [] };

async function openHotelCaps(admin: Page) {
  await admin.getByRole("button", { name: "Hotel caps", exact: true }).click();
  await expect(admin.getByRole("heading", { name: "Hotel caps", level: 1 })).toBeVisible();
  return admin.getByRole("form", { name: "Hotel caps" });
}

test("a city cap with a season holds a new over-cap request for a reason; earlier requests keep their result", async ({ signInAs, allowResourceError }) => {
  const admin = await signInAs("admin");
  const before = await (await admin.request.get("/api/admin/hotel-caps")).json() as CapsView;
  try {
    // Clear caps through the API so the starting point is known, then record an earlier request.
    await admin.request.put("/api/admin/hotel-caps", { data: { defaultNightlyCapZar: null, seasons: [], cities: [] } });
    const employee = await signInAs("employee");
    const manager = await signInAs("manager");
    const earlier = await startTile(employee, "Start guided demo");
    await expect.poll(async () => (await getTrip(employee, earlier)).stage).not.toBe("plan");

    // The administrator sets a default, a September season and a Cape Town cap by clicks.
    const form = await openHotelCaps(admin);
    await form.getByLabel("Default nightly cap (R)").fill("3000");
    await form.getByRole("button", { name: "Add season" }).click();
    await form.getByLabel("Season 1 name").fill("Spring conferences");
    await form.getByLabel("Season 1 first day").fill("09-01");
    await form.getByLabel("Season 1 last day").fill("09-30");
    await form.getByLabel("Add a city").selectOption({ label: "Cape Town (CPT)" });
    await form.getByRole("button", { name: "Add city" }).click();
    await form.getByLabel("Cape Town Standard cap (R)").fill("2500");
    await form.getByLabel("Cape Town Spring conferences cap (R)").fill("500");
    await form.getByRole("button", { name: "Save hotel caps" }).click();
    await expect(admin.getByTestId("hotel-caps-result")).toBeVisible();
    await expect(form.getByRole("button", { name: "Save hotel caps" })).toBeDisabled();
    const saved = await (await admin.request.get("/api/admin/hotel-caps")).json() as CapsView;
    expect(saved.defaultNightlyCapZar).toBe(3000);
    expect(saved.seasons).toEqual([expect.objectContaining({ label: "Spring conferences", from: "09-01", to: "09-30" })]);
    expect(saved.rows).toEqual([expect.objectContaining({ city: "CPT" })]);

    // Overlapping seasons: the server's error appears in the Seasons section, nothing changes.
    allowResourceError(/^\/api\/admin\/hotel-caps$/, 400);
    await form.getByRole("button", { name: "Add season" }).click();
    await form.getByLabel("Season 2 name").fill("Late September");
    await form.getByLabel("Season 2 first day").fill("09-20");
    await form.getByLabel("Season 2 last day").fill("10-10");
    await form.getByRole("button", { name: "Save hotel caps" }).click();
    await expect(admin.getByRole("region", { name: "Seasons" }).getByRole("alert")).toContainText(/overlaps/);
    expect(((await (await admin.request.get("/api/admin/hotel-caps")).json()) as CapsView).seasons).toHaveLength(1);
    await form.getByRole("button", { name: "Discard" }).click();

    // A new guided Cape Town request (September, hotel above R 500 a night) waits for a reason on open.
    const held = await startTile(employee, "Start guided demo");
    const pane = humanPane(employee);
    const reason = pane.getByLabel("Reason for going outside travel policy");
    await expect(reason).toBeVisible();
    expect((await getTrip(employee, held)).stage).toBe("plan");
    await employee.getByRole("button", { name: "My Trips", exact: true }).click();
    await expect(employee.getByRole("button", { name: `Open Cape Town ${held}` })).toContainText("Needs a policy reason");
    await expect(employee.getByRole("button", { name: `Open Cape Town ${earlier}` })).not.toContainText("Needs a policy reason");
    await employee.getByRole("button", { name: `Open Cape Town ${held}` }).click();
    await reason.fill("Conference week: every hotel near the venue is above the cap.");
    await pane.getByRole("button", { name: "Confirm and submit for approval" }).click();
    await expect.poll(async () => (await getTrip(employee, held)).stage).not.toBe("plan");

    // The approver sees the caps that applied to this request…
    await (await approvalsRow(manager, "Cape Town", held)).click();
    const sheet = approvalSheet(manager);
    const atSubmission = sheet.getByTestId("policy-at-submission");
    await expect(atSubmission).toContainText(rand(3000));
    await expect(atSubmission).toContainText(/1 city/);
    await expect(sheet.getByTestId("policy-justification")).toContainText("Conference week");
    await expect(sheet).toContainText(rand(500));

    // …and the earlier request still shows the result recorded before the change.
    await manager.getByRole("button", { name: "My Trips", exact: true }).click();
    await (await approvalsRow(manager, "Cape Town", earlier)).click();
    await expect(approvalSheet(manager).getByTestId("policy-at-submission")).toContainText("No hotel caps were set then.");
  } finally {
    const restored = await admin.request.put("/api/admin/hotel-caps", { data: capsBody(before) });
    expect(restored.status(), "hotel caps restored").toBe(200);
  }
});
