import { readFileSync } from "node:fs";
import { type Locator, type Page } from "@playwright/test";
import { approvalSheet, humanPane } from "../fixtures";
import { type AccountKey } from "./accounts";
import { approvalsRow, expect, getTrip, startTile, tripIdFromUrl, expectBookedAsApprover } from "./auth-fixtures";

/** A valid 1×1 PNG (real magic bytes and chunks). */
export const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex",
);
/** A minimal PDF. */
export const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "latin1");

/**
 * The owner books the guided Cape Town trip, the approver approves it in their
 * own browser, the owner finishes it and opens reconciliation. With sign-in
 * required the claim starts empty. Returns the claim (expense trip) id; the
 * owner's page is left on the claim.
 */
export async function emptyClaim(owner: Page, approver: Page, destination = "Cape Town"): Promise<string> {
  const bookingId = await startTile(owner, "Start guided demo");
  await (await approvalsRow(approver, destination, bookingId)).click();
  await approvalSheet(approver).getByRole("button", { name: "Approve", exact: true }).click();
  await expectBookedAsApprover(approver);
  await owner.reload();
  return reconcile(owner, bookingId);
}

/**
 * The owner books the self-service Durban day trip alone (no approver, one
 * traveller) and opens reconciliation. Returns the empty claim's id.
 */
export async function soloClaim(owner: Page): Promise<string> {
  const bookingId = await startTile(owner, "Start self-service demo");
  await humanPane(owner).getByRole("button", { name: "Confirm my booking" }).click();
  await expect(owner.getByText("Your trip is ready.")).toBeVisible({ timeout: 30_000 });
  return reconcile(owner, bookingId);
}

async function reconcile(owner: Page, bookingId: string): Promise<string> {
  await humanPane(owner).getByRole("button", { name: "Mark as complete" }).click();
  await humanPane(owner).getByRole("button", { name: "Reconcile expenses" }).click();
  await expect(owner).not.toHaveURL(new RegExp(`#trip/${bookingId}$`));
  await expect(receiptEntry(owner).getByRole("button", { name: "Add a receipt" })).toBeVisible();
  return tripIdFromUrl(owner);
}

export const receiptEntry = (page: Page): Locator => page.getByTestId("receipt-entry");

/**
 * Round 9 (D4): a claim reaches finance only when its owner submits it, the
 * step that leaves "Add receipts" (operation review-flags, labelled "Done
 * adding receipts" for the claimant). Reloads first so receipts entered
 * through the API are on the page.
 */
export async function submitClaim(owner: Page, claimId: string) {
  await owner.reload();
  await humanPane(owner).getByRole("button", { name: "Done adding receipts", exact: true }).click();
  await expect.poll(async () => (await getTrip(owner, claimId)).stage).not.toBe("match");
}

export interface ReceiptInput {
  supplier: string;
  amount: string;
  date?: string;
  category?: "Flights" | "Hotel" | "Ground transport" | "Meals" | "Other";
  currency?: string;
  randAmount?: string;
  vat?: string;
  invoice?: "Full tax invoice" | "Abridged tax invoice" | "No tax invoice";
  supplierVat?: string;
  invoiceNumber?: string;
  purpose?: string;
  file?: { name: string; mimeType: string; buffer: Buffer };
}

/** Fill the open receipt form (only the fields given). */
export async function fillReceipt(form: Locator, input: ReceiptInput) {
  await form.getByLabel("Supplier").fill(input.supplier);
  if (input.date) await form.getByLabel("Receipt date").fill(input.date);
  if (input.category) await form.getByLabel("Category").selectOption({ label: input.category });
  await form.getByLabel("Amount on the receipt").fill(input.amount);
  if (input.currency) await form.getByLabel("Currency").selectOption(input.currency);
  if (input.randAmount !== undefined) await form.getByLabel("Rand amount charged (R)").fill(input.randAmount);
  if (input.vat !== undefined) await form.getByLabel("VAT included (R)").fill(input.vat);
  if (input.invoice) {
    await form.getByLabel("Tax invoice", { exact: true }).selectOption({ label: input.invoice });
    if (input.supplierVat) await form.getByLabel("Supplier's VAT number").fill(input.supplierVat);
    if (input.invoiceNumber) await form.getByLabel("Tax invoice number").fill(input.invoiceNumber);
  }
  if (input.purpose) await form.getByLabel("What it was for").fill(input.purpose);
  if (input.file) await form.getByLabel(/^Receipt document \(optional\)$|^Replace the document$/).setInputFiles(input.file);
}

/** Add one receipt through the form and wait for the saved status. */
export async function addReceipt(page: Page, input: ReceiptInput) {
  const entry = receiptEntry(page);
  await entry.getByRole("button", { name: "Add a receipt" }).click();
  const form = entry.getByRole("form", { name: "New receipt" });
  await fillReceipt(form, input);
  await form.getByRole("button", { name: "Save receipt" }).click();
  await expect(entry.getByRole("status").filter({ hasText: `Added ${input.supplier}` })).toBeVisible();
  await expect(humanPane(page).getByRole("button", { name: `Change ${input.supplier}` })).toBeVisible();
}

/** Download a receipt's document through its link; returns the bytes. */
export async function downloadDocument(page: Page, supplier: string): Promise<Buffer> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    humanPane(page).getByRole("link", { name: `Download the document for ${supplier}` }).click(),
  ]);
  return readFileSync((await download.path())!);
}

export type { AccountKey };
