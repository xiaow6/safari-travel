import { clickOp, humanPane } from "../fixtures";
import { expect, getTrip, test } from "./auth-fixtures";
import { PDF, PNG, addReceipt, downloadDocument, emptyClaim, fillReceipt, receiptEntry, soloClaim, submitClaim } from "./receipt-helpers";

/**
 * Receipt entry on an expense claim, through the form only (no API calls to
 * add, change or remove receipts). The employee is Sipho van Rooyen; his
 * manager Lerato approves the booking.
 */

test("the employee adds, changes and removes receipts; the form checks every field and file", async ({ signInAs, allowResourceError }) => {
  const employee = await signInAs("employee");
  const manager = await signInAs("manager");
  const claimId = await emptyClaim(employee, manager);
  const entry = receiptEntry(employee);
  const pane = humanPane(employee);

  // Empty form: an error beside each required field, nothing saved.
  await entry.getByRole("button", { name: "Add a receipt" }).click();
  const form = entry.getByRole("form", { name: "New receipt" });
  await form.getByRole("button", { name: "Save receipt" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "Enter the supplier's name" })).toBeVisible();
  await expect(form.getByRole("alert").filter({ hasText: "Enter the amount on the receipt" })).toBeVisible();
  await expect(form.getByLabel("Supplier")).toHaveAttribute("aria-invalid", "true");

  // Foreign currency: the rand amount is required.
  await fillReceipt(form, { supplier: "Java House Nairobi", amount: "1450", currency: "KES" });
  await expect(form.getByLabel("VAT included (R)")).toBeDisabled();
  await form.getByRole("button", { name: "Save receipt" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "Enter the rand amount you were charged" })).toBeVisible();

  // Wrong file type and oversize are refused next to the file control.
  allowResourceError(/^\/api\/expenses\/receipts$/, 415);
  allowResourceError(/^\/api\/expenses\/receipts$/, 413);
  await form.getByLabel("Receipt document (optional)").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a receipt") });
  await expect(form.getByRole("alert").filter({ hasText: "Attach a PDF, JPEG or PNG." })).toBeVisible();
  await form.getByLabel("Receipt document (optional)").setInputFiles({ name: "huge.png", mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]) });
  await form.getByRole("button", { name: "Save receipt" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "the limit is 5 MB" })).toBeVisible();
  // A file that claims to be a PNG but is not one: the server refuses it (415).
  await fillReceipt(form, { supplier: "Java House Nairobi", amount: "1450", randAmount: "205.40", file: { name: "fake.png", mimeType: "image/png", buffer: Buffer.from("plain text pretending") } });
  await form.getByRole("button", { name: "Save receipt" }).click();
  await expect(form.getByRole("alert").filter({ hasText: "Only PDF, JPEG and PNG documents are accepted." })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Change Java House Nairobi" })).toHaveCount(0);

  // A proper PNG: saved, marked as typed in, and the download returns the same bytes.
  await fillReceipt(form, { supplier: "Java House Nairobi", amount: "1450", randAmount: "205.40", file: { name: "java-house.png", mimeType: "image/png", buffer: PNG } });
  await form.getByRole("button", { name: "Save receipt" }).click();
  await expect(entry.getByRole("status").filter({ hasText: "Added Java House Nairobi" })).toBeVisible();
  await expect(pane.getByText("Typed in").first()).toBeVisible();
  expect((await downloadDocument(employee, "Java House Nairobi")).equals(PNG)).toBe(true);

  // A rand receipt with a PDF and a full tax invoice.
  await addReceipt(employee, {
    supplier: "Radisson Red V&A", category: "Hotel", amount: "2680", vat: "349.57", invoice: "Abridged tax invoice",
    supplierVat: "4123456789", invoiceNumber: "RR-2209", file: { name: "radisson.pdf", mimeType: "application/pdf", buffer: PDF },
  });
  expect((await downloadDocument(employee, "Radisson Red V&A")).equals(PDF)).toBe(true);
  await expect(pane.getByText("2 receipts")).toBeVisible();

  // Change the amount of the first one.
  await pane.getByRole("button", { name: "Change Java House Nairobi" }).click();
  const change = entry.getByRole("form", { name: "Change receipt from Java House Nairobi" });
  await change.getByLabel("Rand amount charged (R)").fill("210.00");
  await change.getByRole("button", { name: "Save changes" }).click();
  await expect(change).toHaveCount(0);
  const receipts = (await (await employee.request.get(`/api/expenses?tripId=${claimId}`)).json()).receipts as Array<{ vendor: string; amountZar: number }>;
  expect(receipts.find((receipt) => receipt.vendor === "Java House Nairobi")?.amountZar).toBe(210);

  // Remove it, with a confirmation.
  await pane.getByRole("button", { name: "Remove Java House Nairobi" }).click();
  await pane.getByRole("button", { name: "Keep" }).click();
  await expect(pane.getByRole("button", { name: "Change Java House Nairobi" })).toBeVisible();
  await pane.getByRole("button", { name: "Remove Java House Nairobi" }).click();
  await pane.getByRole("button", { name: "Yes, remove" }).click();
  await expect(pane.getByRole("button", { name: "Change Java House Nairobi" })).toHaveCount(0);
  await expect(pane.getByText(/^1 receipts?$/).first()).toBeVisible();
});

test("the form disappears once finance moves the claim past the stages that allow entry", async ({ signInAs }) => {
  const employee = await signInAs("employee");
  const manager = await signInAs("manager");
  const claimId = await emptyClaim(employee, manager);
  await addReceipt(employee, {
    supplier: "Bolt · hotel → airport", category: "Ground transport", amount: "230", vat: "30", invoice: "Abridged tax invoice",
    supplierVat: "4123456789", invoiceNumber: "BOLT-1", file: { name: "bolt.png", mimeType: "image/png", buffer: PNG },
  });

  // D4: the employee submits; then finance continues it to the VAT summary.
  await submitClaim(employee, claimId);
  const finance = await signInAs("finance");
  await finance.goto(`/#trip/${claimId}`);
  await clickOp(finance, "Continue to VAT summary");
  expect((await getTrip(finance, claimId)).stage).toBe("vat-batch");

  await employee.reload();
  await expect(employee.getByRole("navigation", { name: "Trip progress" }).locator('[aria-current="step"]')).toContainText("Submitted to finance");
  await expect(employee.getByRole("button", { name: "Add a receipt" })).toHaveCount(0);
  await expect(employee.getByRole("button", { name: "Change Bolt · hotel → airport" })).toHaveCount(0);
  await expect(employee.getByRole("button", { name: "Remove Bolt · hotel → airport" })).toHaveCount(0);
});

test("the owner's manager cannot open the claim at all", async ({ signInAs, allowResourceError }) => {
  // A solo self-service trip, so the manager is neither approver nor traveller.
  const employee = await signInAs("employee");
  const manager = await signInAs("manager");
  const claimId = await soloClaim(employee);
  await addReceipt(employee, { supplier: "Truth Coffee", amount: "76" });

  allowResourceError(new RegExp(`^/api/trips/${claimId}$`), 404);
  await manager.goto(`/#trip/${claimId}`);
  await expect(manager.getByText("This trip doesn't exist, or it isn't shared with you.")).toBeVisible();
  await expect(manager.getByText("Truth Coffee")).toHaveCount(0);
  await expect(manager.getByRole("button", { name: "Add a receipt" })).toHaveCount(0);
  // The expenses list answers, but holds nothing of this claim.
  const listed = await manager.request.get(`/api/expenses?tripId=${claimId}`);
  if (listed.status() === 200) expect(JSON.stringify(await listed.json())).not.toContain("Truth Coffee");
});
