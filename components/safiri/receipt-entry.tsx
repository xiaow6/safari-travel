"use client";

/**
 * Receipt entry on an open expense claim (POST /api/expenses/receipts,
 * PATCH/DELETE /api/expenses/receipts/{id}). The person types the receipt's
 * details; an attached document is kept for finance as evidence and is not
 * read by the system. Adding is open while the claim is at match or resolve;
 * changing and removing only at match and before finance has decided.
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Chip, Icon, RunDot } from "./atoms";
import { useAuth } from "./auth-context";
import { useBusinessNow } from "./policy-display";
import type { QueueItem } from "./expense-review";
import { AllowanceForm, allowanceSummary, type AllowanceDetails } from "./allowance-entry";
import { fmtDay, fmtZar } from "./format";

export type EntryReceipt = {
  id: string; tripId: string; vendor: string; date: string; amountZar: number; vatZar: number; category: string;
  currency?: string; amountOriginal?: number; description?: string; source?: "manual" | "allowance"; allowance?: AllowanceDetails;
  invoice?: { kind?: "full" | "abridged" | "none"; supplierVatNumber?: string; invoiceNumber?: string; recipientName?: string; recipientVatNumber?: string; sample?: boolean };
  review?: { state?: string };
  file?: { name: string; contentType: string; size: number } | null;
  fileUrl?: string;
  /** Round 9 (O3): how the rand amount was found. */
  fx?: { source: "table" | "typed"; rate?: number | null; rateDate?: string | null; tableRate?: number | null; tableRateDate?: string | null } | null;
};

/** GET /api/expenses/fx-rate answer (round 9, O3). */
type RateAnswer = { currency: string; date: string; rate: { zarPerUnit: number; rateDate: string; ageDays: number } | null; amountZar: number | null; lookbackDays: number };
const zar2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
type EntryTrip = { id: string; pipeline?: string; stage?: string; status?: string; ownerId?: string; startDate?: string | null; endDate?: string | null };

export const ENTRY_NOTE = "Receipt details are typed in by hand. Nothing is read from an attached document; finance compares it with what you enter.";
export const CURRENCIES = ["ZAR", "USD", "EUR", "GBP", "KES", "NGN", "GHS", "BWP", "NAD", "LSL", "SZL", "MUR", "MZN", "ZMW", "TZS", "UGX", "RWF", "EGP", "MAD", "AED"] as const;
export const CATEGORY_LABELS: Record<string, string> = { flight: "Flights", hotel: "Hotel", ground: "Ground transport", meals: "Meals", other: "Other" };
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const VAT_FRACTION = 15 / 115;

const isOpenForAdd = (trip: EntryTrip) => trip.pipeline === "expense" && trip.status !== "cancelled" && (trip.stage === "match" || trip.stage === "resolve");

/** Changes and removal: claim at match, finance has not decided. */
export const receiptEditable = (trip: EntryTrip, receipt: EntryReceipt) =>
  trip.pipeline === "expense" && trip.stage === "match" && trip.status !== "cancelled" &&
  receipt.review?.state !== "approved" && receipt.review?.state !== "rejected";

/** Who may enter receipts: the owner, their delegates (on-behalf grant), finance and administrators. */
export function useCanEnterReceipts(trip: EntryTrip): boolean {
  const { sessionRequired, user, isCurrentUser, me } = useAuth();
  if (!isOpenForAdd(trip)) return false;
  if (!sessionRequired) return true;
  // A delegate holding the owner's on-behalf grant (/me actsFor) may enter receipts too.
  const delegate = me.actsFor.some((grant) => grant.userId === trip.ownerId);
  return isCurrentUser(trip.ownerId) || delegate || user?.role === "finance" || user?.role === "admin";
}

const sizeText = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
/** Over the limit: enough precision that the size is visibly larger than 5 MB (5.0 MB would read as allowed). */
const overLimitText = (bytes: number) => {
  const mb = bytes / 1024 / 1024;
  for (const places of [1, 2, 3]) { const shown = mb.toFixed(places); if (Number(shown) > MAX_FILE_BYTES / 1024 / 1024) return `${shown} MB`; }
  return `${bytes.toLocaleString("en-ZA")} bytes, more than ${MAX_FILE_BYTES.toLocaleString("en-ZA")} bytes`;
};

export function ReceiptDocLink({ receipt }: { receipt: EntryReceipt }) {
  if (!receipt.file || !receipt.fileUrl) return null;
  return (
    <a className="entry-doc" href={receipt.fileUrl} download aria-label={`Download the document for ${receipt.vendor}`}>
      <Icon name="file" size={11}/> {receipt.file.name} · {sizeText(receipt.file.size)}
    </a>
  );
}

type Form = {
  vendor: string; date: string; amount: string; currency: string; amountZar: string; category: string; vatZar: string;
  kind: "" | "full" | "abridged" | "none"; supplierVatNumber: string; invoiceNumber: string; recipientName: string; recipientVatNumber: string;
  description: string;
};
const blank = (today: string): Form => ({
  vendor: "", date: today, amount: "", currency: "ZAR", amountZar: "", category: "meals", vatZar: "",
  kind: "", supplierVatNumber: "", invoiceNumber: "", recipientName: "", recipientVatNumber: "", description: "",
});
const fromReceipt = (r: EntryReceipt): Form => ({
  vendor: r.vendor ?? "", date: r.date ?? "", amount: String(r.amountOriginal ?? r.amountZar ?? ""), currency: r.currency ?? "ZAR",
  amountZar: r.currency && r.currency !== "ZAR" ? String(r.amountZar ?? "") : "", category: r.category ?? "other",
  vatZar: r.vatZar ? String(r.vatZar) : "", kind: r.invoice?.kind ?? "",
  supplierVatNumber: r.invoice?.supplierVatNumber ?? "", invoiceNumber: r.invoice?.invoiceNumber ?? "",
  recipientName: r.invoice?.recipientName ?? "", recipientVatNumber: r.invoice?.recipientVatNumber ?? "",
  description: r.description ?? "",
});

const money = (raw: string) => {
  const text = raw.replace(/[\s,]/g, "");
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? n : NaN;
};

/** Request body and the problems found before sending, by API field name. */
function toBody(form: Form, today: string): { body: Record<string, unknown>; problems: Record<string, string> } {
  const problems: Record<string, string> = {};
  const vendor = form.vendor.trim();
  if (!vendor || vendor.length > 120) problems.vendor = "Enter the supplier's name (up to 120 characters).";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) problems.date = "Enter the date on the receipt.";
  else if (form.date > today) problems.date = `The date cannot be after today (${fmtDay(today)}).`;
  const amount = money(form.amount);
  if (amount === null || Number.isNaN(amount) || amount <= 0) problems.amount = "Enter the amount on the receipt, above 0, with at most two decimals.";
  const foreign = form.currency !== "ZAR";
  const amountZar = foreign ? money(form.amountZar) : null;
  if (foreign && (amountZar === null || Number.isNaN(amountZar) || amountZar <= 0)) problems.amountZar = "Enter the rand amount you were charged (from your card statement).";
  const vat = foreign ? 0 : money(form.vatZar) ?? 0;
  if (Number.isNaN(vat) || vat < 0) problems.vatZar = "Enter the VAT in rand, or leave it empty.";
  else if (!foreign && typeof amount === "number" && !Number.isNaN(amount) && vat > Math.round(amount * VAT_FRACTION * 100) / 100 + 0.01) {
    problems.vatZar = `VAT cannot be more than the 15% contained in the amount (${fmtZar(Math.round(amount * VAT_FRACTION * 100) / 100, { cents: "always" })}).`;
  }
  const invoice: Record<string, string> = {};
  if (form.kind) invoice.kind = form.kind;
  if (form.kind && form.kind !== "none") {
    for (const key of ["supplierVatNumber", "invoiceNumber", "recipientName", "recipientVatNumber"] as const) {
      if (form[key].trim()) invoice[key] = form[key].trim();
    }
  }
  const body: Record<string, unknown> = {
    vendor, date: form.date, amount, currency: form.currency, category: form.category, vatZar: vat,
    ...(foreign ? { amountZar } : {}),
    invoice: Object.keys(invoice).length ? invoice : null,
    description: form.description.trim() || null,
  };
  return { body, problems };
}

type Saved = { receipt: EntryReceipt; item?: QueueItem; entry?: { note?: string } };

const QUEUE_TEXT: Record<string, string> = {
  pending: "Finance will look at it",
  "awaiting-employee": "Finance has a question about it",
  "auto-approved": "It passed the expense rules automatically",
  approved: "Finance approved it",
  rejected: "Finance rejected it",
};

/**
 * Add a receipt, or change one (`receipt` given). Field problems show at the
 * field; 413/415 at the document; 409 closes the form with a clear state.
 */
/** V2: where the rand amount comes from, under the field. */
function RateHelp({ rate, currency, typed, amountZar, onUseRate }: { rate: RateAnswer | null; currency: string; typed: boolean; amountZar: string; onUseRate: () => void }) {
  if (!rate || rate.currency !== currency) return <span className="entry-help">From your card statement, or left to the company&apos;s reference rate once you enter the amount and date.</span>;
  if (!rate.rate) {
    return <span className="entry-help" data-testid="fx-rate-help">The company table has no {currency} rate within {rate.lookbackDays} days before this date. Enter the rand amount from your card statement.</span>;
  }
  const rateText = <>1 {currency} = {fmtZar(rate.rate.zarPerUnit, { cents: "always" })}</>;
  const fromTable = rate.amountZar != null && money(amountZar) === Math.round(rate.amountZar * 100) / 100;
  return (
    <span className="entry-help" data-testid="fx-rate-help">
      {typed && !fromTable && rate.amountZar != null
        ? <>Your amount. At the company rate of {fmtDay(rate.rate.rateDate)} ({rateText}) it would be {fmtZar(rate.amountZar, { cents: "always" })}. <button type="button" className="link-button" onClick={onUseRate}>Use the company rate</button></>
        : <>Rate of {fmtDay(rate.rate.rateDate)} from the company table ({rateText}). Change it if your card statement shows a different amount.</>}
    </span>
  );
}

export function ReceiptForm({ trip, receipt, onSaved, onCancel, onClosed }: {
  trip: EntryTrip; receipt?: EntryReceipt; onSaved: (saved: Saved) => void; onCancel: () => void; onClosed: (code: string, message: string) => void;
}) {
  const { sessionRequired } = useAuth();
  const now = useBusinessNow();
  // The server checks dates against its UTC calendar day (the fixed day in the demo).
  const today = new Date(now).toISOString().slice(0, 10);
  // U15: a new receipt starts on a day of the trip (its last day once it is over), never after today.
  const tripLast = ((trip as { endDate?: string }).endDate ?? "").slice(0, 10);
  const defaultDay = tripLast && tripLast < today ? tripLast : today;
  const [form, setForm] = useState<Form>(() => (receipt ? fromReceipt(receipt) : blank(defaultDay)));
  const [file, setFile] = useState<File | null>(null);
  const [removeFile, setRemoveFile] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // V2: the rand amount is prefilled from the company's reference rate until the person types their own.
  const [rate, setRate] = useState<RateAnswer | null>(null);
  const [zarTyped, setZarTyped] = useState(() => Boolean(receipt && receipt.currency && receipt.currency !== "ZAR" && receipt.fx?.source !== "table"));
  const fileRef = useRef<HTMLInputElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const editing = Boolean(receipt);
  const idp = editing ? `receipt-edit-${receipt!.id}` : "receipt-new";
  useEffect(() => { firstRef.current?.focus(); }, []);

  const rateAmount = money(form.amount);
  const rateKey = form.currency !== "ZAR" && /^\d{4}-\d{2}-\d{2}$/.test(form.date) && form.date <= today
    ? `${form.currency}|${form.date}|${typeof rateAmount === "number" && rateAmount > 0 && rateAmount < 1e7 ? zar2(rateAmount) : ""}` : "";
  useEffect(() => {
    if (!rateKey) { setRate(null); return; }
    const [currency, date, amount] = rateKey.split("|");
    let dead = false;
    const timer = window.setTimeout(() => {
      const q = new URLSearchParams({ currency, date, ...(amount ? { amount } : {}), ...(trip.id ? { tripId: trip.id } : {}) });
      fetch(`/api/expenses/fx-rate?${q}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((answer: RateAnswer | null) => { if (!dead) setRate(answer && answer.currency === currency && answer.date === date ? answer : null); })
        .catch(() => { if (!dead) setRate(null); });
    }, 250);
    return () => { dead = true; window.clearTimeout(timer); };
  }, [rateKey, trip.id]);
  useEffect(() => {
    if (zarTyped || !rate?.rate || rate.amountZar == null) return;
    const value = zar2(rate.amountZar);
    setForm((f) => (f.currency === rate.currency && f.amountZar !== value ? { ...f, amountZar: value } : f));
    setErrors((e) => { if (!e.amountZar) return e; const { amountZar: _gone, ...rest } = e; return rest; });
  }, [rate, zarTyped]);

  const set = (key: keyof Form, value: string) => {
    if (key === "amountZar") setZarTyped(value.trim() !== "");
    if (key === "currency" && value !== form.currency) { setZarTyped(false); setForm((f) => ({ ...f, amountZar: "" })); }
    setForm((f) => ({ ...f, [key]: value }));
    const apiKey = key === "kind" || key.endsWith("Number") || key === "recipientName" ? "invoice" : key;
    if (errors[apiKey]) setErrors((e) => { const { [apiKey]: _gone, ...rest } = e; return rest; });
  };

  const pickFile = (picked: File | null) => {
    setErrors((e) => { const { file: _gone, ...rest } = e; return rest; });
    if (!picked) { setFile(null); return; }
    if (picked.size > MAX_FILE_BYTES) { setFile(null); setErrors((e) => ({ ...e, file: `The document is ${overLimitText(picked.size)}; the limit is 5 MB.` })); if (fileRef.current) fileRef.current.value = ""; return; }
    if (picked.type && !FILE_TYPES.includes(picked.type)) { setFile(null); setErrors((e) => ({ ...e, file: "Attach a PDF, JPEG or PNG." })); if (fileRef.current) fileRef.current.value = ""; return; }
    setFile(picked);
    setRemoveFile(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const { body, problems } = toBody(form, today);
    if (errors.file) problems.file = errors.file;
    setErrors(problems);
    setFormError(null);
    if (Object.keys(problems).length) {
      setFormError("Check the highlighted fields.");
      return;
    }
    const data: Record<string, unknown> = editing ? { ...body, ...(removeFile ? { removeFile: true } : {}) } : { tripId: trip.id, ...body };
    if (!editing && !sessionRequired && trip.ownerId) data.actorId = trip.ownerId;
    let init: RequestInit;
    if (file) {
      const fd = new FormData();
      fd.append("data", JSON.stringify(data));
      fd.append("file", file, file.name);
      init = { method: editing ? "PATCH" : "POST", body: fd };
    } else {
      init = { method: editing ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) };
    }
    setSaving(true);
    try {
      const response = await fetch(editing ? `/api/expenses/receipts/${encodeURIComponent(receipt!.id)}` : "/api/expenses/receipts", init);
      const json = await response.json().catch(() => null);
      if (response.ok && json?.receipt) { onSaved(json as Saved); return; }
      const message: string = json?.error ?? `The receipt could not be saved (${response.status}).`;
      if (response.status === 409 && (json?.code === "claim_closed" || json?.code === "already_decided" || json?.code === "not_expense_claim" || json?.code === "allowance_line")) {
        onClosed(json.code, message);
        return;
      }
      if (response.status === 413 || response.status === 415) { setErrors({ file: message }); setFormError(null); return; }
      if (response.status === 400 && typeof json?.field === "string") {
        const field = ["vendor", "date", "amount", "currency", "amountZar", "category", "vatZar", "invoice", "description", "file", "removeFile"].includes(json.field) ? json.field : null;
        if (field) { setErrors({ [field === "removeFile" ? "file" : field]: message }); setFormError("Check the highlighted fields."); return; }
      }
      setFormError(response.status === 403 ? "You can't add or change receipts on this claim. Only the claim's owner, finance or an administrator can." : message);
    } catch {
      setFormError("The receipt could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  const fieldId = (name: string) => `${idp}-${name}`;
  const err = (name: string) => (errors[name] ? <div className="field-error" role="alert" id={fieldId(`${name}-error`)}>{errors[name]}</div> : null);
  const invalid = (name: string) => ({ "aria-invalid": Boolean(errors[name]), ...(errors[name] ? { "aria-describedby": fieldId(`${name}-error`) } : {}) });
  const foreign = form.currency !== "ZAR";
  const hasInvoice = form.kind === "full" || form.kind === "abridged";

  return (
    <form className="entry-form" onSubmit={submit} aria-label={editing ? `Change receipt from ${receipt!.vendor}` : "New receipt"} noValidate>
      <p className="entry-note"><Icon name="info" size={13} color="var(--brand)"/> {ENTRY_NOTE}</p>
      <div className="entry-grid">
        <div className="entry-field is-wide">
          <label htmlFor={fieldId("file")}>{editing && receipt?.file ? "Replace the document" : "Receipt document (optional)"}</label>
          <input ref={fileRef} id={fieldId("file")} type="file" className="input" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            onChange={(e) => pickFile(e.target.files?.[0] ?? null)} {...invalid("file")}/>
          <span className="entry-help">PDF, JPEG or PNG, up to 5 MB. Kept for finance; its contents are not read.</span>
          {editing && receipt?.file && !file && (
            <label className="policy-check entry-remove-file">
              <input type="checkbox" checked={removeFile} onChange={(e) => setRemoveFile(e.target.checked)}/>
              <span>Remove the attached document ({receipt.file.name})</span>
            </label>
          )}
          {err("file")}
        </div>
        <div className="entry-field is-wide">
          <label htmlFor={fieldId("vendor")}>Supplier</label>
          <input ref={firstRef} id={fieldId("vendor")} className="input" value={form.vendor} maxLength={120} onChange={(e) => set("vendor", e.target.value)} {...invalid("vendor")}/>
          {err("vendor")}
        </div>
        <div className="entry-field">
          <label htmlFor={fieldId("date")}>Receipt date</label>
          <input id={fieldId("date")} type="date" className="input mono" value={form.date} max={today} onChange={(e) => set("date", e.target.value)} {...invalid("date")}/>
          {err("date")}
        </div>
        <div className="entry-field">
          <label htmlFor={fieldId("category")}>Category</label>
          <select id={fieldId("category")} className="input" value={form.category} onChange={(e) => set("category", e.target.value)} {...invalid("category")}>
            {Object.entries(CATEGORY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          {err("category")}
        </div>
        <div className="entry-field">
          <label htmlFor={fieldId("amount")}>Amount on the receipt</label>
          <input id={fieldId("amount")} className="input mono tnum" inputMode="decimal" value={form.amount} onChange={(e) => set("amount", e.target.value)} {...invalid("amount")}/>
          {err("amount")}
        </div>
        <div className="entry-field">
          <label htmlFor={fieldId("currency")}>Currency</label>
          <select id={fieldId("currency")} className="input" value={form.currency} onChange={(e) => set("currency", e.target.value)} {...invalid("currency")}>
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          {err("currency")}
        </div>
        {foreign && (
          <div className="entry-field">
            <label htmlFor={fieldId("amountZar")}>Rand amount charged (R)</label>
            <input id={fieldId("amountZar")} className="input mono tnum" inputMode="decimal" value={form.amountZar} onChange={(e) => set("amountZar", e.target.value)} {...invalid("amountZar")}/>
            <RateHelp rate={rate} currency={form.currency} typed={zarTyped} amountZar={form.amountZar}
              onUseRate={() => { setZarTyped(false); if (rate?.amountZar != null) set("amountZar", zar2(rate.amountZar)); setZarTyped(false); }}/>
            {err("amountZar")}
          </div>
        )}
        <div className="entry-field">
          <label htmlFor={fieldId("vatZar")}>VAT included (R)</label>
          <input id={fieldId("vatZar")} className="input mono tnum" inputMode="decimal" value={foreign ? "" : form.vatZar} disabled={foreign}
            placeholder={foreign ? "Not claimable" : "0.00"} onChange={(e) => set("vatZar", e.target.value)} {...invalid("vatZar")}/>
          {foreign && <span className="entry-help">Foreign VAT is not South African input tax.</span>}
          {err("vatZar")}
        </div>
        <div className="entry-field">
          <label htmlFor={fieldId("kind")}>Tax invoice</label>
          <select id={fieldId("kind")} className="input" value={form.kind} onChange={(e) => set("kind", e.target.value)} {...invalid("invoice")}>
            <option value="">Not stated</option>
            <option value="full">Full tax invoice</option>
            <option value="abridged">Abridged tax invoice</option>
            <option value="none">No tax invoice</option>
          </select>
          <span className="entry-help">A receipt that says &ldquo;Tax invoice&rdquo; and shows the supplier&apos;s VAT number. Only these let the company claim the VAT back.</span>
        </div>
        {hasInvoice && (
          <>
            <div className="entry-field">
              <label htmlFor={fieldId("supplierVatNumber")}>Supplier&apos;s VAT number</label>
              <input id={fieldId("supplierVatNumber")} className="input mono" maxLength={100} value={form.supplierVatNumber} onChange={(e) => set("supplierVatNumber", e.target.value)}/>
            </div>
            <div className="entry-field">
              <label htmlFor={fieldId("invoiceNumber")}>Tax invoice number</label>
              <input id={fieldId("invoiceNumber")} className="input mono" maxLength={100} value={form.invoiceNumber} onChange={(e) => set("invoiceNumber", e.target.value)}/>
            </div>
            {form.kind === "full" && (
              <>
                <div className="entry-field">
                  <label htmlFor={fieldId("recipientName")}>Invoice addressed to</label>
                  <input id={fieldId("recipientName")} className="input" maxLength={100} value={form.recipientName} onChange={(e) => set("recipientName", e.target.value)}/>
                </div>
                <div className="entry-field">
                  <label htmlFor={fieldId("recipientVatNumber")}>Recipient&apos;s VAT number</label>
                  <input id={fieldId("recipientVatNumber")} className="input mono" maxLength={100} value={form.recipientVatNumber} onChange={(e) => set("recipientVatNumber", e.target.value)}/>
                </div>
              </>
            )}
          </>
        )}
        {errors.invoice && <div className="entry-field is-wide">{err("invoice")}</div>}
        <div className="entry-field is-wide">
          <label htmlFor={fieldId("description")}>What it was for</label>
          <textarea id={fieldId("description")} className="input" rows={2} maxLength={500} value={form.description} placeholder="Optional. For example: dinner with the client team." onChange={(e) => set("description", e.target.value)} {...invalid("description")}/>
          {err("description")}
        </div>
      </div>
      {formError && <div className="entry-form-error" role="alert"><Icon name="alert" size={13}/> {formError}</div>}
      <div className="entry-actions">
        <button type="submit" className="btn btn--primary" disabled={saving}>{saving ? <><RunDot color="currentColor"/> Saving…</> : editing ? "Save changes" : "Save receipt"}</button>
        <button type="button" className="btn btn--secondary" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** Remove with an inline confirmation. */
export function RemoveReceipt({ receipt, onRemoved, onClosed }: { receipt: EntryReceipt; onRemoved: () => void; onClosed: (code: string, message: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/expenses/receipts/${encodeURIComponent(receipt.id)}`, { method: "DELETE" });
      const json = await response.json().catch(() => null);
      if (response.ok) { onRemoved(); return; }
      if (response.status === 409 && json?.code) { onClosed(json.code, json.error ?? "This receipt can no longer be removed."); return; }
      setError(json?.error ?? `The receipt could not be removed (${response.status}).`);
    } catch {
      setError("The receipt could not be removed. Try again.");
    } finally {
      setBusy(false);
    }
  };
  if (!asking) return <button type="button" className="btn btn--ghost entry-row-btn" onClick={() => setAsking(true)} aria-label={`Remove ${receipt.vendor}`}><Icon name="trash" size={11}/></button>;
  return (
    <span className="entry-confirm" role="group" aria-label={`Remove ${receipt.vendor}?`}>
      <span>Remove?</span>
      <button type="button" className="btn btn--danger-ghost entry-row-btn" disabled={busy} onClick={remove}>{busy ? "Removing…" : "Yes, remove"}</button>
      <button type="button" className="btn btn--ghost entry-row-btn" disabled={busy} onClick={() => setAsking(false)}>Keep</button>
      {error && <span className="field-error" role="alert">{error}</span>}
    </span>
  );
}

const CLOSED_TEXT: Record<string, string> = {
  claim_closed: "This claim has moved past review, so receipts can no longer be added or changed here. Ask finance if something is missing.",
  already_decided: "Finance has already decided this receipt, so it can no longer be changed or removed.",
  not_expense_claim: "Receipts can only be added to an expense claim.",
  allowance_line: "A per diem or mileage line cannot be changed. Remove it and add it again.",
};

/**
 * The "Add a receipt" area under a claim's receipt list: the button, the
 * form, the result of the last save, and the closed state after a 409.
 */
export type ClosedState = { code: string; message: string } | null;

export function ReceiptEntryPanel({ trip, editing, onEdit, onChanged, closed, setClosed }: {
  trip: EntryTrip; editing: EntryReceipt | null; onEdit: (receipt: EntryReceipt | null) => void; onChanged: () => void;
  closed: ClosedState; setClosed: (closed: ClosedState) => void;
}) {
  const canEnter = useCanEnterReceipts(trip);
  const [adding, setAdding] = useState<false | "receipt" | "allowance">(false);
  const [last, setLast] = useState<{ text: string; tone: "savanna" | "amber"; note?: string } | null>(null);
  useEffect(() => { if (editing) { setAdding(false); setLast(null); } }, [editing]);

  if (!canEnter && !closed) return null;
  const openForAdd = isOpenForAdd(trip) && !(closed?.code === "claim_closed");

  const saved = (s: Saved, verb: string) => {
    const state = s.item?.state ?? s.receipt.review?.state ?? "";
    setLast({
      text: `${verb} ${s.receipt.vendor}, ${s.receipt.currency && s.receipt.currency !== "ZAR" ? `${s.receipt.currency} ${s.receipt.amountOriginal} (${fmtZar(s.receipt.amountZar)})` : fmtZar(s.receipt.amountZar)}. ${QUEUE_TEXT[state] ?? "It is on the claim"}.`,
      tone: state === "pending" || state === "awaiting-employee" ? "amber" : "savanna",
      note: s.entry?.note,
    });
    setAdding(false);
    onEdit(null);
    onChanged();
  };
  const closedState = (code: string, message: string) => { setClosed({ code, message }); setAdding(false); onEdit(null); onChanged(); };

  return (
    <section className="entry-panel" aria-label="Receipt entry" data-testid="receipt-entry">
      {closed && (
        <div className="entry-closed" role="alert" data-testid="receipt-entry-closed">
          <Icon name="lock" size={13}/>
          <div><strong>{CLOSED_TEXT[closed.code] ?? closed.message}</strong>{CLOSED_TEXT[closed.code] && <small>{closed.message}</small>}</div>
          {(closed.code === "already_decided" || closed.code === "allowance_line") && <button type="button" className="btn btn--ghost entry-row-btn" onClick={() => setClosed(null)}>Dismiss</button>}
        </div>
      )}
      {last && (
        <div className="entry-saved" role="status">
          <Chip tone={last.tone} dot>{last.tone === "amber" ? "For finance" : "Saved"}</Chip>
          <span>{last.text}</span>
          {last.note && <small>{last.note}</small>}
        </div>
      )}
      {editing && (
        <ReceiptForm key={editing.id} trip={trip} receipt={editing} onCancel={() => onEdit(null)} onClosed={closedState}
          onSaved={(s) => saved(s, "Changed")}/>
      )}
      {!editing && adding === "allowance" && openForAdd && (
        <AllowanceForm trip={trip} onCancel={() => setAdding(false)} onClosed={closedState}
          onSaved={(s) => saved(s as Saved, "Added")}/>
      )}
      {!editing && adding === "receipt" && openForAdd && (
        <ReceiptForm trip={trip} onCancel={() => setAdding(false)} onClosed={closedState} onSaved={(s) => saved(s, "Added")}/>
      )}
      {!editing && !adding && openForAdd && canEnter && (
        <div className="entry-start">
          <button type="button" className="btn btn--secondary" onClick={() => { setAdding("receipt"); setLast(null); }}><Icon name="plus" size={12}/> Add a receipt</button>
          <button type="button" className="btn btn--secondary" onClick={() => { setAdding("allowance"); setLast(null); }}><Icon name="plus" size={12}/> Add per diem or mileage</button>
          <span className="entry-help">You type a receipt&apos;s details; a document can be attached as evidence. Per diem and mileage need no receipt.</span>
        </div>
      )}
    </section>
  );
}

/** Row extras for the receipt list: "Typed in", document link, change and remove. */
export function ReceiptRowExtras({ trip, receipt, onEdit, onChanged, onClosed }: {
  trip: EntryTrip; receipt: EntryReceipt; onEdit: (receipt: EntryReceipt) => void; onChanged: () => void; onClosed: (code: string, message: string) => void;
}) {
  const canEnter = useCanEnterReceipts(trip);
  const editable = canEnter && receiptEditable(trip, receipt);
  if (receipt.source === "allowance") {
    return (
      <span className="entry-row-extras" data-testid="allowance-line">
        <span className="entry-tag">{receipt.allowance?.kind === "mileage" ? "Mileage" : "Per diem"} · no receipt</span>
        {receipt.allowance && <span className="allowance-summary">{allowanceSummary(receipt.allowance)}</span>}
        {editable && <RemoveReceipt receipt={receipt} onRemoved={onChanged} onClosed={onClosed}/>}
      </span>
    );
  }
  return (
    <span className="entry-row-extras">
      {receipt.source === "manual" && <span className="entry-tag">Typed in</span>}
      {receipt.currency && receipt.currency !== "ZAR" && receipt.amountOriginal != null && <span className="entry-tag mono">{receipt.currency} {receipt.amountOriginal}</span>}
      <ReceiptDocLink receipt={receipt}/>
      {editable && (
        <>
          <button type="button" className="btn btn--ghost entry-row-btn" onClick={() => onEdit(receipt)} aria-label={`Change ${receipt.vendor}`}><Icon name="edit" size={11}/></button>
          <RemoveReceipt receipt={receipt} onRemoved={onChanged} onClosed={onClosed}/>
        </>
      )}
    </span>
  );
}

