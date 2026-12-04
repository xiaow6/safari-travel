/**
 * In-process delivery loop for the e-mail outbox.
 *
 * Each round: (1) in one transaction, claim due rows (pending, time reached)
 * — rows off the allow-list become "suppressed", the rest "sending" with the
 * attempt counted; (2) send outside any transaction, so a slow mail server
 * never holds the store's write lock; (3) in a second transaction, record
 * "sent", or schedule a retry with exponential backoff, or "failed" once
 * the attempt budget is spent. Rows left "sending" by a crash go back to
 * "pending" at start (their attempt stays counted).
 *
 * Delivery is at-least-once: only a crash between the mail server accepting
 * a message and step (3) can repeat it, and the repeat carries the same
 * Message-ID.
 */

import { db } from "../db/store";
import type { OutboxNotification } from "../db/schema";
import type { NotifyConfig } from "../server/config";
import type { MailTransport } from "./transport";

export interface DeliveryOptions {
  transport: MailTransport;
  config: Pick<NotifyConfig, "allowlist" | "maxAttempts">;
  now?: () => Date;
  /** Delay before attempt n+1 after n failures. */
  backoffMs?: (attempts: number) => number;
  batchSize?: number;
}

export interface DeliveryReport {
  sent: number;
  retrying: number;
  failed: number;
  suppressed: number;
}

export const defaultBackoffMs = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 60 * 60_000);

export function isAllowed(address: string, allowlist: string[] | null): boolean {
  if (!allowlist) return true;
  const lower = address.toLowerCase();
  return allowlist.some((entry) => (entry.startsWith("@") ? lower.endsWith(entry) : lower === entry));
}

const outbox = () => (db.state.notificationOutbox ??= []);

/** Put rows a crash left in "sending" back in the queue. */
export async function recoverInterrupted(now = new Date()): Promise<number> {
  return db.tx(() => {
    let count = 0;
    for (const row of outbox()) {
      if (row.status !== "sending") continue;
      row.status = "pending";
      row.nextAttemptAt = now.toISOString();
      row.lastError = "Interrupted by a restart before the result was recorded; sending again.";
      row.updatedAt = now.toISOString();
      count++;
    }
    return count;
  });
}

export async function deliverDue(options: DeliveryOptions): Promise<DeliveryReport> {
  const now = options.now ?? (() => new Date());
  const backoff = options.backoffMs ?? defaultBackoffMs;
  const report: DeliveryReport = { sent: 0, retrying: 0, failed: 0, suppressed: 0 };
  const batchSize = options.batchSize ?? 20;

  const claimed = await db.tx(() => {
    const at = now();
    const iso = at.toISOString();
    const picked: Array<Pick<OutboxNotification, "id" | "to" | "subject" | "text" | "html">> = [];
    for (const row of outbox()) {
      if (picked.length >= batchSize) break;
      if (row.status !== "pending" || Date.parse(row.nextAttemptAt) > at.getTime()) continue;
      if (!isAllowed(row.to, options.config.allowlist)) {
        row.status = "suppressed";
        row.lastError = "Recipient is not on SAFIRI_NOTIFY_ALLOWLIST; not sent.";
        row.updatedAt = iso;
        report.suppressed++;
        continue;
      }
      row.status = "sending";
      row.attempts += 1;
      row.updatedAt = iso;
      picked.push({ id: row.id, to: row.to, subject: row.subject, text: row.text, html: row.html });
    }
    return picked;
  });
  if (!claimed.length) return report;

  const results: Array<{ id: string; error?: string }> = [];
  for (const mail of claimed) {
    try {
      await options.transport.send(mail);
      results.push({ id: mail.id });
    } catch (error) {
      results.push({ id: mail.id, error: (error as Error).message || "Unknown delivery error" });
    }
  }

  await db.tx(() => {
    const at = now();
    for (const result of results) {
      const row = outbox().find((candidate) => candidate.id === result.id);
      if (!row || row.status !== "sending") continue;
      row.updatedAt = at.toISOString();
      if (!result.error) {
        row.status = "sent";
        row.sentAt = at.toISOString();
        row.transport = options.transport.kind;
        delete row.lastError;
        report.sent++;
      } else if (row.attempts >= options.config.maxAttempts) {
        row.status = "failed";
        row.lastError = result.error;
        report.failed++;
      } else {
        row.status = "pending";
        row.lastError = result.error;
        row.nextAttemptAt = new Date(at.getTime() + backoff(row.attempts)).toISOString();
        report.retrying++;
      }
    }
  });
  return report;
}

/** An administrator re-queues a failed (or suppressed) notification. */
export function requeue(row: OutboxNotification, now = new Date()) {
  row.status = "pending";
  row.attempts = 0;
  row.nextAttemptAt = now.toISOString();
  row.updatedAt = now.toISOString();
  row.manualRetries = (row.manualRetries ?? 0) + 1;
}

interface LoopState {
  timer?: NodeJS.Timeout;
  running?: boolean;
  transport?: MailTransport;
}

const globalLoop = globalThis as typeof globalThis & { safiriNotifyLoop?: LoopState };

/**
 * Start the loop once per process. `boot` makes sure the store is open
 * (the JSON store opens lazily), so work left by the last run continues
 * without waiting for a request.
 */
export function startDeliveryLoop(options: DeliveryOptions & { intervalMs?: number; boot: () => Promise<void> }) {
  if (globalLoop.safiriNotifyLoop?.timer) return;
  const state: LoopState = { transport: options.transport };
  globalLoop.safiriNotifyLoop = state;
  let recovered = false;
  const tick = async () => {
    if (state.running) return;
    state.running = true;
    try {
      await options.boot();
      if (!recovered) {
        await recoverInterrupted();
        recovered = true;
      }
      await deliverDue(options);
    } catch (error) {
      console.error(`[safiri] e-mail delivery round failed: ${(error as Error).message}`);
    } finally {
      state.running = false;
    }
  };
  state.timer = setInterval(tick, options.intervalMs ?? 2_000);
  state.timer.unref();
  void tick();
}

export function stopDeliveryLoop() {
  const state = globalLoop.safiriNotifyLoop;
  if (state?.timer) clearInterval(state.timer);
  state?.transport?.close();
  globalLoop.safiriNotifyLoop = undefined;
}
