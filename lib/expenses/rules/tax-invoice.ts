import type { ExpenseRule } from "../types";
import { randText } from "../types";

/** SARS VAT registration numbers are ten digits starting with 4. */
export const VAT_NUMBER = /^4\d{9}$/;

/**
 * VAT is claimed but the document does not carry the particulars of a valid
 * South African tax invoice, so the input tax may not be deductible.
 */
export const taxInvoice: ExpenseRule = {
  id: "tax-invoice",
  title: "Tax invoice incomplete",
  description: "VAT is claimed but the supplier's VAT number, an invoice number, or (above the full-invoice threshold) the recipient's details are missing.",
  severity: "medium",
  action: "request-info",
  defaultEnabled: true,
  params: {
    noInvoiceUpToZar: { type: "number", min: 0, max: 1_000_000 },
    fullInvoiceAboveZar: { type: "number", min: 0, max: 10_000_000 },
  },
  defaults: { noInvoiceUpToZar: 50, fullInvoiceAboveZar: 5000 },
  source: "Value-Added Tax Act 89 of 1991: s16(2) (a tax invoice is needed to deduct input tax), "
    + "s20(4) full tax invoice particulars, s20(5) abridged tax invoice for consideration up to R5,000, "
    + "s20(6) no tax invoice needed for consideration up to R50 (other documentary proof still needed). "
    + "SARS VAT 404 Guide for Vendors, chapter on tax invoices.",
  needsFinanceConfirmation: "The section references above, the thresholds (R50 / R5,000), whether the recipient's VAT number is required on a full "
    + "tax invoice to this organisation, and the ten-digit '4…' VAT number format check need finance confirmation "
    + "against the current Act and SARS guidance.",
  evaluate(receipt, _ctx, params) {
    if (!(receipt.vatZar > 0) || receipt.amountZar <= Number(params.noInvoiceUpToZar)) return null;
    const invoice = receipt.invoice;
    const missing: string[] = [];
    if (!invoice || invoice.kind === "none") missing.push("a tax invoice");
    else {
      if (!invoice.supplierVatNumber) missing.push("the supplier's VAT number");
      else if (!VAT_NUMBER.test(invoice.supplierVatNumber)) missing.push("a valid supplier VAT number (10 digits starting with 4)");
      if (!invoice.invoiceNumber) missing.push("an invoice number");
      if (receipt.amountZar > Number(params.fullInvoiceAboveZar)) {
        if (invoice.kind !== "full") missing.push(`a full tax invoice (above ${randText(Number(params.fullInvoiceAboveZar))})`);
        if (!invoice.recipientName) missing.push("the recipient's name");
      }
    }
    if (missing.length === 0) return null;
    return { message: `VAT of ${randText(receipt.vatZar)} is claimed without ${missing.join(", ")}; the VAT may not be deductible.` };
  },
};
