/**
 * Receipt entry for an open expense claim: add by manual entry (with an
 * optional document), edit and remove while the claim is still in the match
 * stage. Every new or changed receipt goes through the audit rules again
 * (screenClaim), so it lands in the exception queue like any other.
 *
 * There is no OCR here: the person types the receipt's details. The document
 * is kept as evidence for finance, not read by the system.
 */
import { createHash } from "node:crypto";
import { appendAudit, db, newId } from "../db/store";
import type { Receipt, ReceiptFx, Trip } from "../db/schema";
import { calendarNowMs } from "../pipeline/calendar";
import { convert } from "./fx-rates";
import { randText } from "./types";
import { employeeAsk } from "./employee-ask";
import { dropVatClaim, QueueError, recheckDuplicates, recheckRule, screenClaim, syncExpenseTotal } from "./queue";
import type { AllowedContentType, InvoiceDetails, ReceiptFileMeta } from "./types";

export type { ReceiptFileMeta };

export const ENTRY_MODE = {
  mode: "manual",
  ocr: false,
  note: "Receipt details are entered by hand. No text is read from the attached document; finance checks it against the entered details.",
} as const;

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export const CURRENCIES = ["ZAR", "USD", "EUR", "GBP", "KES", "NGN", "GHS", "BWP", "NAD", "LSL", "SZL", "MUR", "MZN", "ZMW", "TZS", "UGX", "RWF", "EGP", "MAD", "AED"] as const;
export const CATEGORIES: Receipt["category"][] = ["flight", "hotel", "ground", "meals", "other"];
export const MAX_AMOUNT = 1_000_000;
export const MAX_RECEIPT_AGE_DAYS = 365;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_CONTENT_TYPES: readonly AllowedContentType[] = ["application/pdf", "image/jpeg", "image/png"];
/** SA VAT is 15% of the VAT-exclusive price, i.e. 15/115 of a VAT-inclusive amount. */
const VAT_FRACTION = 15 / 115;

const FIELDS = ["vendor", "date", "amount", "currency", "amountZar", "category", "vatZar", "invoice", "description"] as const;
const INVOICE_KEYS = ["kind", "supplierVatNumber", "invoiceNumber", "recipientName", "recipientVatNumber"] as const;

export interface ReceiptFields {
  vendor: string;
  date: string;
  amount: number;
  currency: (typeof CURRENCIES)[number];
  amountZar: number;
  category: Receipt["category"];
  vatZar: number;
  invoice?: Pick<InvoiceDetails, "kind" | "supplierVatNumber" | "invoiceNumber" | "recipientName" | "recipientVatNumber">;
  description?: string;
  /** Foreign currency: where amountZar came from. */
  fx?: ReceiptFx;
}

export class EntryError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 413 | 415, readonly field?: string, readonly code?: string) {
    super(message); this.name = "EntryError";
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
export const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !CONTROL.test(value);
const cents = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const money = (value: unknown) => typeof value === "number" && Number.isFinite(value) && cents(value);
export const round2 = (value: number) => Math.round(value * 100) / 100;

/** Business "today" (fixed in the demonstration). */
export function today(): string {
  const now = new Date(calendarNowMs());
  return now.toISOString().slice(0, 10);
}

export function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Keys the client may send in a receipt body (plus route-specific ones). */
export function unknownField(body: Record<string, unknown>, extra: string[]): string | undefined {
  return Object.keys(body).find((key) => !(FIELDS as readonly string[]).includes(key) && !extra.includes(key));
}

/**
 * Validate a complete receipt. For an edit, pass the stored values merged
 * with the changed ones. Throws EntryError(400) naming the field.
 * A foreign-currency receipt without amountZar takes it from the
 * organisation's reference rates (`orgId`); with it, the typed amount stays.
 */
export function validateFields(raw: Record<string, unknown>, orgId?: string): ReceiptFields {
  const bad = (field: string, message: string): never => { throw new EntryError(message, 400, field); };
  if (!text(raw.vendor, 120)) bad("vendor", "vendor must be 1–120 characters.");
  if (!validDate(raw.date)) bad("date", "date must be a calendar date as YYYY-MM-DD.");
  const date = raw.date as string;
  const now = today();
  if (date > now) bad("date", `date cannot be after today (${now}).`);
  const oldest = new Date(Date.parse(`${now}T00:00:00Z`) - MAX_RECEIPT_AGE_DAYS * 86_400_000).toISOString().slice(0, 10);
  if (date < oldest) bad("date", `date cannot be more than ${MAX_RECEIPT_AGE_DAYS} days ago (before ${oldest}).`);
  if (!CURRENCIES.includes(raw.currency as (typeof CURRENCIES)[number])) bad("currency", `currency must be one of ${CURRENCIES.join(", ")}.`);
  const currency = raw.currency as ReceiptFields["currency"];
  if (!money(raw.amount) || (raw.amount as number) <= 0 || (raw.amount as number) > MAX_AMOUNT) {
    bad("amount", `amount must be a number above 0 and at most ${MAX_AMOUNT}, with at most two decimals.`);
  }
  const amount = raw.amount as number;
  let amountZar: number;
  let fx: ReceiptFx | undefined;
  if (currency === "ZAR") {
    if (raw.amountZar !== undefined && raw.amountZar !== null && raw.amountZar !== amount) bad("amountZar", "The rand amount must equal the amount for a rand receipt (or be left out).");
    amountZar = amount;
  } else {
    // No exchange-rate service: the administrator's reference rates, or the rand amount the person typed.
    const typed = raw.amountZar === undefined || raw.amountZar === null ? null : raw.amountZar;
    if (typed !== null && (!money(typed) || (typed as number) <= 0 || (typed as number) > MAX_AMOUNT)) {
      bad("amountZar", "The rand amount must be above 0, with at most two decimals.");
    }
    const converted = orgId ? convert(orgId, currency, date, amount, typed as number | null) : (typed === null ? { missing: true as const } : null);
    if (converted && "missing" in converted) {
      bad("amountZar", `There is no reference rate for ${currency} on or shortly before ${date}. Type the rand amount that was charged.`);
    }
    if (converted && !("missing" in converted)) { amountZar = converted.amountZar; fx = converted.fx; }
    else amountZar = typed as number;
    if (amountZar! > MAX_AMOUNT) bad("amountZar", `The rand amount cannot be more than ${MAX_AMOUNT}.`);
  }
  if (!CATEGORIES.includes(raw.category as Receipt["category"])) bad("category", `category must be one of ${CATEGORIES.join(", ")}.`);
  let vatZar = 0;
  if (raw.vatZar !== undefined && raw.vatZar !== null) {
    if (!money(raw.vatZar) || (raw.vatZar as number) < 0) bad("vatZar", "vatZar must be 0 or more, with at most two decimals.");
    vatZar = raw.vatZar as number;
    if (currency !== "ZAR" && vatZar > 0) bad("vatZar", "Foreign VAT cannot be claimed as South African input tax; leave vatZar at 0 for a non-ZAR receipt.");
    const ceiling = round2(amountZar * VAT_FRACTION);
    if (vatZar > ceiling + 0.01) bad("vatZar", `The VAT cannot be more than the 15 % contained in the amount (${randText(ceiling)}).`);
  }
  let invoice: ReceiptFields["invoice"];
  if (raw.invoice !== undefined && raw.invoice !== null) {
    const value = raw.invoice as Record<string, unknown>;
    if (typeof value !== "object" || Array.isArray(value)) bad("invoice", "invoice must be an object.");
    const extra = Object.keys(value).find((key) => !(INVOICE_KEYS as readonly string[]).includes(key));
    if (extra) bad("invoice", `Unknown field: invoice.${extra}.`);
    if (value.kind !== undefined && !["full", "abridged", "none"].includes(String(value.kind))) bad("invoice", "invoice.kind must be full, abridged or none.");
    for (const key of INVOICE_KEYS.slice(1)) {
      if (value[key] !== undefined && value[key] !== null && !text(value[key], 100)) bad("invoice", `invoice.${key} must be 1–100 characters.`);
    }
    invoice = Object.fromEntries(Object.entries(value)
      .filter(([, item]) => item !== undefined && item !== null)
      .map(([key, item]) => [key, typeof item === "string" ? item.trim() : item])) as ReceiptFields["invoice"];
  }
  if (raw.description !== undefined && raw.description !== null && !text(raw.description, 500)) bad("description", "description must be 1–500 characters.");
  return {
    vendor: (raw.vendor as string).trim(), date, amount, currency, amountZar: amountZar!, category: raw.category as Receipt["category"], vatZar,
    ...(invoice ? { invoice } : {}),
    ...(fx ? { fx } : {}),
    ...(typeof raw.description === "string" ? { description: raw.description.trim() } : {}),
  };
}

/** Recognise the document by its first bytes; the declared type must agree. */
function sniff(bytes: Uint8Array): AllowedContentType | null {
  const starts = (...sig: number[]) => sig.every((byte, index) => bytes[index] === byte);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf"; // %PDF-
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  return null;
}

export interface CheckedFile { bytes: Uint8Array; name: string; contentType: AllowedContentType; size: number; sha256: string }

export async function checkFile(file: File): Promise<CheckedFile> {
  if (file.size === 0) throw new EntryError("The attached file is empty.", 400, "file");
  if (file.size > MAX_FILE_BYTES) throw new EntryError(`The attached file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, 413, "file");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > MAX_FILE_BYTES) throw new EntryError(`The attached file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`, 413, "file");
  const detected = sniff(bytes);
  const declared = (file.type || "").split(";")[0].trim().toLowerCase();
  if (!detected) throw new EntryError("Only PDF, JPEG and PNG documents are accepted.", 415, "file");
  if (declared && declared !== detected && !(declared === "image/jpg" && detected === "image/jpeg")) {
    throw new EntryError(`The file says it is ${declared} but its content is ${detected}.`, 415, "file");
  }
  // The name is display text only; it never becomes part of a path.
  const base = (file.name || "receipt").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"]/g, "").trim().slice(0, 120) || "receipt";
  return { bytes, name: base, contentType: detected, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/* ------------------------------------------------------------------ */
/* Operations (run inside db.tx)                                       */
/* ------------------------------------------------------------------ */

const ADD_STAGES = new Set(["match", "resolve"]);
const nowIso = () => new Date().toISOString();

export function assertClaimOpenForAdd(trip: Trip) {
  if (trip.pipeline !== "expense") throw new EntryError("Receipts can only be added to an expense claim.", 409, undefined, "not_expense_claim");
  if (trip.status === "cancelled" || !ADD_STAGES.has(trip.stage ?? "")) {
    throw new EntryError("This claim is past review; receipts can no longer be added.", 409, undefined, "claim_closed");
  }
}

export function assertReceiptEditable(trip: Trip, receipt: Receipt) {
  if (trip.pipeline !== "expense" || trip.stage !== "match" || trip.status === "cancelled") {
    throw new EntryError("This claim has been submitted or closed; its receipts can no longer be changed or removed.", 409, undefined, "claim_closed");
  }
  const state = receipt.review?.state;
  if (state === "approved" || state === "rejected") {
    throw new EntryError(`Finance has already ${state === "approved" ? "approved" : "rejected"} this receipt; it can no longer be changed.`, 409, undefined, "already_decided");
  }
}

const fileView = (file?: ReceiptFileMeta) => file
  ? { name: file.name, contentType: file.contentType, size: file.size, sha256: file.sha256, uploadedAt: file.uploadedAt, uploadedBy: file.uploadedBy }
  : null;

/** Receipt as sent to clients: the storage key stays on the server. */
export function publicReceipt(receipt: Receipt) {
  const { file, ...rest } = receipt;
  const open = receipt.review?.state === "pending" || receipt.review?.state === "awaiting-employee";
  return {
    ...rest, file: fileView(file), ...(file ? { fileUrl: `/api/expenses/receipts/${encodeURIComponent(receipt.id)}/file` } : {}),
    /** While open: what the employee is asked, following the rules that matched (lib/expenses/employee-ask.ts). */
    employeeAsk: open ? employeeAsk(receipt.review!.hits) : null,
  };
}

export function auditSummary(receipt: Receipt) {
  return {
    tripId: receipt.tripId, vendor: receipt.vendor, date: receipt.date, amountZar: receipt.amountZar,
    currency: receipt.currency ?? "ZAR", category: receipt.category, vatZar: receipt.vatZar,
    ...(receipt.fx ? { fx: { source: receipt.fx.source, rate: receipt.fx.rate, rateDate: receipt.fx.rateDate } } : {}),
    file: receipt.file ? { sha256: receipt.file.sha256, size: receipt.file.size, contentType: receipt.file.contentType } : null,
  };
}

function apply(receipt: Receipt, fields: ReceiptFields) {
  receipt.vendor = fields.vendor;
  receipt.date = fields.date;
  receipt.amountOriginal = fields.amount;
  receipt.currency = fields.currency;
  receipt.amountZar = fields.amountZar;
  if (fields.fx) receipt.fx = fields.fx;
  else delete receipt.fx;
  receipt.category = fields.category;
  receipt.vatZar = fields.vatZar;
  if (fields.invoice) receipt.invoice = { ...fields.invoice, sample: false };
  else delete receipt.invoice;
  if (fields.description) receipt.description = fields.description;
  else delete receipt.description;
}

/** Screen again from scratch: earlier hits and suggestions no longer apply. */
export function rescreen(trip: Trip, receipt: Receipt, actorId: string) {
  const history = receipt.review?.history ?? [];
  delete receipt.review;
  // Manual entries have no card feed to match against; "auto" = not matched, not flagged.
  receipt.status = "auto";
  delete receipt.resolution;
  dropVatClaim(receipt);
  screenClaim(trip, actorId);
  // screenClaim set a fresh review (re-read: TypeScript narrowed it away above).
  const screened = db.state.receipts.find((candidate) => candidate.id === receipt.id)?.review;
  if (history.length && screened) screened.history = [...history, ...screened.history];
  syncExpenseTotal(trip);
  trip.updatedAt = nowIso();
}

export function addReceipt(trip: Trip, fields: ReceiptFields, file: Omit<ReceiptFileMeta, "uploadedAt" | "uploadedBy"> | null, actorId: string, entry?: Receipt["entry"]): Receipt {
  assertClaimOpenForAdd(trip);
  const at = nowIso();
  const receipt: Receipt = {
    id: newId("RCPT"), tripId: trip.id, source: "manual", status: "auto", receiptAttached: !!file,
    vendor: fields.vendor, date: fields.date, amountZar: fields.amountZar, vatZar: fields.vatZar, category: fields.category,
    createdBy: actorId, createdAt: at, updatedBy: actorId, updatedAt: at,
    ...(file ? { file: { ...file, uploadedAt: at, uploadedBy: actorId } } : {}),
    ...(entry ? { entry } : {}),
  };
  apply(receipt, fields);
  db.state.receipts.push(receipt);
  rescreen(trip, receipt, actorId);
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: "expense:receipt:add", subjectKind: "receipt", subjectId: receipt.id,
    payload: {
      ...auditSummary(receipt), entry: entry ? "reader-assisted" : "manual", queued: receipt.review?.state ?? null,
      ...(entry ? { reader: entry.reader, sources: entry.sources } : {}),
    },
  });
  return receipt;
}

export interface FileChange { replace?: Omit<ReceiptFileMeta, "uploadedAt" | "uploadedBy">; remove?: boolean }

/** Returns the storage key of a document that was replaced or removed, to delete after commit. */
export function editReceipt(trip: Trip, receipt: Receipt, fields: ReceiptFields, change: FileChange, actorId: string): string | null {
  assertReceiptEditable(trip, receipt);
  const before = auditSummary(receipt);
  apply(receipt, fields);
  let dropped: string | null = null;
  if (change.replace) {
    dropped = receipt.file?.key ?? null;
    receipt.file = { ...change.replace, uploadedAt: nowIso(), uploadedBy: actorId };
  } else if (change.remove && receipt.file) {
    dropped = receipt.file.key;
    delete receipt.file;
  }
  receipt.receiptAttached = !!receipt.file;
  receipt.updatedBy = actorId;
  receipt.updatedAt = nowIso();
  const after = auditSummary(receipt);
  const changes = Object.fromEntries(Object.keys(after)
    .filter((key) => JSON.stringify(before[key as keyof typeof before]) !== JSON.stringify(after[key as keyof typeof after]))
    .map((key) => [key, { from: before[key as keyof typeof before], to: after[key as keyof typeof after] }]));
  rescreen(trip, receipt, actorId);
  receipt.review?.history.push({ action: "edited", by: actorId, at: nowIso() });
  // An edit can also end another receipt's duplicate match.
  recheckDuplicates(trip, actorId);
  syncExpenseTotal(trip);
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: "expense:receipt:edit", subjectKind: "receipt", subjectId: receipt.id,
    payload: { tripId: trip.id, changes, queued: receipt.review?.state ?? null },
  });
  return dropped;
}

/** Returns the storage key of the receipt's document (to delete after commit) and the receipts rechecked. */
export function removeReceipt(trip: Trip, receipt: Receipt, actorId: string): { key: string | null; rechecked: string[] } {
  assertReceiptEditable(trip, receipt);
  dropVatClaim(receipt);
  db.state.receipts = db.state.receipts.filter((candidate) => candidate.id !== receipt.id);
  // A receipt flagged only as this one's duplicate may now pass; meals on the
  // days of a removed per diem are no longer covered by it.
  const rechecked = [
    ...recheckDuplicates(trip, actorId),
    ...(receipt.allowance?.kind === "per-diem"
      ? recheckRule(trip, actorId, "per-diem-meals", { key: "per-diem-removed", after: "the per diem for that day was removed" })
      : []),
  ];
  syncExpenseTotal(trip);
  trip.updatedAt = nowIso();
  appendAudit({
    orgId: trip.orgId, actorId, actorKind: "human", action: "expense:receipt:remove", subjectKind: "receipt", subjectId: receipt.id,
    payload: { ...auditSummary(receipt), rechecked },
  });
  return { key: receipt.file?.key ?? null, rechecked };
}

export { QueueError };
