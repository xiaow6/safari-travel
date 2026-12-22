import { type Page } from "@playwright/test";
import { approvalSheet, humanPane } from "../fixtures";
import { approvalsRow, expect, startTile, tripIdFromUrl, expectBookedAsApprover } from "./auth-fixtures";
import { submitClaim } from "./receipt-helpers";

/**
 * The employee books the guided Cape Town trip (the manager approves in their
 * own browser), finishes it and starts reconciliation. The claim's receipts
 * are screened by the expense rules in force at that moment. Returns the
 * claim (expense trip) id.
 */
export async function guidedClaimForReview(employee: Page, manager: Page): Promise<string> {
  const bookingId = await startTile(employee, "Start guided demo");
  await (await approvalsRow(manager, "Cape Town", bookingId)).click();
  await approvalSheet(manager).getByRole("button", { name: "Approve", exact: true }).click();
  await expectBookedAsApprover(manager);
  await employee.reload();
  await humanPane(employee).getByRole("button", { name: "Mark as complete" }).click();
  await humanPane(employee).getByRole("button", { name: "Reconcile expenses" }).click();
  await expect(employee).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
  const claimId = tripIdFromUrl(employee);
  await enterReceipts(employee, claimId);
  // D4: finance sees the receipts once the employee submits the claim.
  await submitClaim(employee, claimId);
  return claimId;
}

/**
 * With sign-in required a claim starts empty, so the employee enters the
 * receipts these tests review. Truth Coffee has no document and always waits
 * for finance; the groceries receipt is complete, so only the "Looks personal"
 * rule can hold it; the taxi is complete and passes.
 */
async function enterReceipts(employee: Page, claimId: string) {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const receipts = [
    { vendor: "Truth Coffee", category: "meals", amount: 76, vatZar: 9.91, document: false },
    { vendor: "Spar groceries (snacks)", category: "meals", amount: 198, vatZar: 25.83, document: true },
    { vendor: "Bolt · hotel → airport", category: "ground", amount: 230, vatZar: 30, document: true },
  ];
  for (const [index, { document, ...receipt }] of receipts.entries()) {
    const data = JSON.stringify({
      tripId: claimId, date: "2026-09-14", currency: "ZAR", ...receipt,
      ...(document ? { invoice: { kind: "abridged", supplierVatNumber: "4123456789", invoiceNumber: `E2E-Q${index + 1}` } } : {}),
    });
    const response = await employee.request.post("/api/expenses/receipts", {
      multipart: { data, ...(document ? { file: { name: `receipt-${index + 1}.png`, mimeType: "image/png", buffer: png } } : {}) },
    });
    expect(response.status(), await response.text()).toBe(201);
  }
}
