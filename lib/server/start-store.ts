/**
 * Node-only server start hook, loaded by instrumentation.ts.
 *
 * 1. Validate configuration (store, e-mail, public URL); a bad value stops
 *    the server instead of being guessed around.
 * 2. With DATABASE_URL, open the store here: connect, take the
 *    single-instance advisory lock, check the schema version, load every row
 *    and seed an empty database. JSON and memory stores keep their lazy
 *    first-request bootstrap.
 * 3. Start the e-mail delivery loop (log-only unless SMTP_URL is set).
 */
import { getNotifyConfig, getPersistenceConfig, getPublicUrl } from "./config";
import { bootStore } from "./bootstrap";
import { redact } from "../db/postgres/client";

function refuse(error: unknown): never {
  const message = redact(error instanceof Error ? error.message : String(error), process.env.DATABASE_URL);
  console.error(`[safiri] Refusing to start: ${message}`);
  process.exit(1);
}

export async function startStore() {
  let kind: string;
  let notify: ReturnType<typeof getNotifyConfig>;
  try {
    kind = getPersistenceConfig().kind;
    notify = getNotifyConfig();
    getPublicUrl();
  } catch (error) {
    refuse(error);
  }
  if (kind === "postgres") {
    try {
      await bootStore();
      console.log("[safiri] Postgres store opened (schema checked, single-instance lock held).");
    } catch (error) {
      refuse(error);
    }
  }
  const { createTransport } = await import("../notify/transport");
  const { startDeliveryLoop } = await import("../notify/worker");
  const transport = await createTransport(notify.transport);
  startDeliveryLoop({ transport, config: notify, boot: bootStore });
  console.log(notify.transport.kind === "smtp"
    ? `[safiri] E-mail delivery: SMTP via ${notify.transport.host}:${notify.transport.port}${notify.allowlist ? ` (allow-list: ${notify.allowlist.length} entries)` : ""}.`
    : "[safiri] E-mail delivery: log only (SMTP_URL not set); nothing is sent.");
}
