/**
 * Runs once when a Next.js server starts, before it serves requests. Opens
 * the Postgres store when DATABASE_URL is set (lib/server/start-store.ts).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { startStore } = await import("./lib/server/start-store");
    await startStore();
  }
}
