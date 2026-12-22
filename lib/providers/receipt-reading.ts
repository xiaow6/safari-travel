/**
 * Receipt reading for entry prefill (round 11 Y4).
 *
 * readReceiptForPrefill asks the configured ReceiptReader (./index
 * getReceiptReader; the local stand-in reads nothing) to suggest entry
 * fields for an uploaded document. It never saves anything: the values go
 * back to the entry form, where the person checks, changes or clears them
 * and submits. Values a reader returns in the wrong shape are dropped, and
 * only values at or above PREFILL_MIN_CONFIDENCE are prefilled; the others
 * are reported with their confidence so the form can show them as hints.
 *
 * When the entry is submitted with the same document, entrySources compares
 * what was submitted with what was read and records, per field, whether the
 * value was read (submitted as read), corrected (read, then changed) or
 * typed (nothing was read for it). The reading is kept for a short time
 * by document hash and organisation so the submission does not read the
 * document a second time; without it, the document is read again.
 */
import { getReceiptReader } from "./index";
import type { ReadableReceiptField, ReceiptReadFields, ReceiptReading } from "./types";

export const PREFILL_MIN_CONFIDENCE = 0.5;
export const READABLE_FIELDS: readonly ReadableReceiptField[] = ["vendor", "date", "amount", "currency", "vatZar", "invoiceKind"];

const CACHE_MS = 60 * 60 * 1000;
const CACHE_MAX = 500;

export interface PrefillValues {
  vendor?: string;
  date?: string;
  amount?: number;
  currency?: string;
  vatZar?: number;
  invoiceKind?: "full" | "abridged" | "none";
}

export interface ReceiptPrefill {
  reader: string;
  /** Values to put in the form (confidence at or above the threshold). */
  prefill: PrefillValues;
  /** Everything the reader returned in a valid shape, with its confidence. */
  read: Partial<Record<ReadableReceiptField, { value: string | number; confidence: number; prefilled: boolean }>>;
  /** Values the reader returned in a shape the entry form cannot take. */
  rejected: ReadableReceiptField[];
  note: string;
  /** Always false: reading never saves a receipt. */
  saved: false;
}

export type EntrySource = "read" | "corrected" | "typed";

export interface ReceiptEntryRecord {
  reader: string;
  /** Per readable field: where the saved value came from. */
  sources: Record<ReadableReceiptField, EntrySource>;
  /** The reader's confidence for each field it read. */
  confidence: Partial<Record<ReadableReceiptField, number>>;
}

const cache = new Map<string, { at: number; result: ReceiptPrefill }>();

const money = (value: unknown, max = 1_000_000) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max && Math.abs(Math.round(value * 100) - value * 100) < 1e-6;
const VALID: Record<ReadableReceiptField, (value: unknown) => boolean> = {
  vendor: (v) => typeof v === "string" && v.trim().length > 0 && v.trim().length <= 120,
  date: (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v,
  amount: (v) => money(v) && (v as number) > 0,
  currency: (v) => typeof v === "string" && /^[A-Z]{3}$/.test(v),
  vatZar: (v) => money(v),
  invoiceKind: (v) => v === "full" || v === "abridged" || v === "none",
};

/** Normalise a reader's answer into what the entry form may use. */
export function prefillFrom(reading: ReceiptReading): ReceiptPrefill {
  const prefill: PrefillValues = {};
  const read: ReceiptPrefill["read"] = {};
  const rejected: ReadableReceiptField[] = [];
  for (const field of READABLE_FIELDS) {
    const item = (reading.fields as ReceiptReadFields)[field];
    if (!item) continue;
    const value = typeof item.value === "string" ? item.value.trim() : item.value;
    const confidence = typeof item.confidence === "number" && Number.isFinite(item.confidence) ? Math.min(1, Math.max(0, item.confidence)) : 0;
    if (!VALID[field](value)) { rejected.push(field); continue; }
    const prefilled = confidence >= PREFILL_MIN_CONFIDENCE;
    read[field] = { value: value as string | number, confidence, prefilled };
    if (prefilled) (prefill as Record<string, unknown>)[field] = value;
  }
  // VAT belongs to rand receipts only.
  if (prefill.currency && prefill.currency !== "ZAR" && prefill.vatZar) { delete prefill.vatZar; if (read.vatZar) read.vatZar.prefilled = false; }
  return { reader: reading.reader, prefill, read, rejected, note: reading.note, saved: false };
}

const cacheKey = (orgId: string, sha256: string) => `${orgId}:${sha256}`;

/** Ask the reader about a document; nothing is saved. */
export async function readReceiptForPrefill(input: { bytes: Uint8Array; contentType: string; sha256: string; name?: string; orgId: string }, nowMs = Date.now()): Promise<ReceiptPrefill> {
  const reading = await getReceiptReader().read(input);
  const result = prefillFrom(reading);
  for (const [key, entry] of cache) if (nowMs - entry.at > CACHE_MS) cache.delete(key);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(cacheKey(input.orgId, input.sha256), { at: nowMs, result });
  return result;
}

/** The reading of this document from a recent prefill, else a fresh reading. */
export async function readingForEntry(input: Parameters<typeof readReceiptForPrefill>[0], nowMs = Date.now()): Promise<ReceiptPrefill> {
  const hit = cache.get(cacheKey(input.orgId, input.sha256));
  if (hit && nowMs - hit.at <= CACHE_MS) return hit.result;
  return readReceiptForPrefill(input, nowMs);
}

/** Tests only. */
export function clearReadingCache(): void {
  cache.clear();
}

/**
 * Where each saved value came from. `submitted` holds the entry's values
 * (invoiceKind = invoice.kind). Without a reading every field is typed.
 */
export function entrySources(reading: ReceiptPrefill | null, submitted: PrefillValues): ReceiptEntryRecord {
  const sources = {} as Record<ReadableReceiptField, EntrySource>;
  const confidence: ReceiptEntryRecord["confidence"] = {};
  for (const field of READABLE_FIELDS) {
    const read = reading?.read[field];
    if (!read?.prefilled) { sources[field] = "typed"; continue; }
    confidence[field] = read.confidence;
    const value = submitted[field];
    const same = typeof read.value === "string" && typeof value === "string" ? read.value.trim() === value.trim() : read.value === value;
    sources[field] = same ? "read" : "corrected";
  }
  return { reader: reading?.reader ?? "none", sources, confidence };
}
