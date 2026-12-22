import { getDemoDate, getRuntimeMode } from "@/lib/server/config";
import { businessCalendar } from "@/lib/pipeline/calendar";

export const runtime = "nodejs";

export async function GET() {
  const config = getRuntimeMode();
  return Response.json({
    ...config,
    provider: config.mode === "demo" ? "local-scripted" : "Zhipu GLM",
    modelCalls: config.mode === "demo" ? "disabled" : "enabled",
    calendar: businessCalendar(),
    baseDate: businessCalendar() === "demo" ? getDemoDate() : undefined,
    inventory: "simulated",
    payments: "simulated",
    delivery: "simulated",
    ledger: "local-demo",
    supportedLanguages: ["en", "zh"],
  });
}
