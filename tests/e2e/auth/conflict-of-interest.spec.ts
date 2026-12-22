import { approvalSheet, reviewerRow } from "../fixtures";
import { approvalsRow, expect, fullName, getTrip, people, startTile, test } from "./auth-fixtures";
import { withSiphoAsDepartmentHead } from "./policy-helpers";

/**
 * Conflict of interest: nobody decides their own request. Sipho (a director)
 * is made head of his own department for this test, so his two-step request's
 * first decision would be his own; it goes to his manager instead.
 * The approval policy is organisation-wide: restored in finally.
 */

test("a director's own request skips him as department head: his manager decides, and he has no decision buttons", async ({ signInAs }) => {
  const admin = await signInAs("admin");
  await withSiphoAsDepartmentHead(admin, async () => {
    const owner = await signInAs("employee");
    const id = await startTile(owner, "Start two-step approval");
    const trip = await getTrip(owner, id);
    expect(trip.stage).toBe("approve");
    const { manager, employee } = people();

    // His page: waiting on his manager, no Approve / Decline anywhere.
    await expect(reviewerRow(owner, "Department head")).toContainText(fullName(manager));
    // The row explains the reroute, naming him as the requester, not as the decider.
    await expect(reviewerRow(owner, "Department head")).toContainText(`Rerouted: ${fullName(employee)} requested this trip`);
    await expect(owner.getByRole("button", { name: /^(Approve|Decline)( as .*)?$/ })).toHaveCount(0);
    // …and the page says why (round 8 pin, fixed in round 9).
    const why = `Rerouted: ${fullName(employee)} requested this trip, so their manager (${fullName(manager)}) decides instead.`;
    await expect(owner.getByRole("main")).toContainText(why);
    await owner.getByRole("button", { name: "Approvals", exact: true }).click();
    await expect(owner.getByRole("button", { name: `Review Lagos ${id}` })).toHaveCount(0);

    // The manager decides it.
    const head = await signInAs("manager");
    await (await approvalsRow(head, "Lagos", id)).click();
    await expect(approvalSheet(head).getByRole("button", { name: "Approve as department head", exact: true })).toBeVisible();
    await expect(head.getByRole("main")).toContainText(`Rerouted: ${fullName(employee)} requested this trip`);
  });
});
