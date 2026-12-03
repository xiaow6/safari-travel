/** Public-safe runtime metadata. Credentials stay on the server. */
export function getRuntimeMode(): { mode: "demo" | "live"; liveConfigured: boolean } {
  return {
    mode: process.env.SAFIRI_AI_MODE === "live" ? "live" : "demo",
    liveConfigured: Boolean(process.env.ZHIPU_API_KEY?.trim()),
  };
}

/** Fixed business calendar for repeatable presentations; audit clocks stay real. */
export function getDemoDate(): string {
  const value = process.env.SAFIRI_DEMO_DATE ?? "2026-09-15";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("SAFIRI_DEMO_DATE must be a valid date in YYYY-MM-DD format.");
  }
  const date = new Date(`${value}T09:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error("SAFIRI_DEMO_DATE must be a valid date in YYYY-MM-DD format.");
  }
  return value;
}

export function getDemoNow(): Date {
  return new Date(`${getDemoDate()}T09:00:00.000Z`);
}

export function getDemoVatBatch(): string {
  const date = getDemoNow();
  return `Q${Math.floor(date.getUTCMonth() / 3) + 1}-${date.getUTCFullYear()}`;
}
