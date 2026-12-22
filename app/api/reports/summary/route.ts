/**
 * GET /api/reports/summary?from=YYYY-MM&to=YYYY-MM[&format=csv]
 *     Travel spend summary of the caller's organisation (lib/reports/summary.ts).
 *     Default period: the organisation's current financial year to date
 *     (lib/org/financial-year.ts financialYearToDate, on the business
 *     clock, Africa/Johannesburg months). At most 36 months.
 *
 * Finance and administrator roles only, own organisation only.
 * Required sign-in: the session decides who asks. Demonstration sign-in: the
 * labelled demo role is passed as ?actorId= (as other demo routes take it in
 * the body) and must name a finance or administrator user.
 */
import { ensureBooted } from "@/lib/server/bootstrap";
import { forbidden, requireActor } from "@/lib/auth/access";
import { db } from "@/lib/db/store";
import { buildSummary, makePeriod, summaryCsv } from "@/lib/reports/summary";
import { financialYearToDate } from "@/lib/org/financial-year";
import { businessNowMs } from "@/lib/pipeline/clock";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };
const ALLOWED = ["from", "to", "format", "actorId"];
const REPORT_ROLES = new Set(["finance", "admin"]);

const badRequest = (error: string, field?: string) =>
  Response.json({ error, ...(field ? { field } : {}) }, { status: 400, headers: NO_STORE });

export async function GET(req: Request) {
  ensureBooted();
  const ctx = requireActor(req);
  if (ctx instanceof Response) return ctx;
  const params = new URL(req.url).searchParams;

  const extra = [...params.keys()].find((key) => !ALLOWED.includes(key));
  if (extra) return badRequest(`Unknown query parameter: ${extra}.`, extra);
  for (const key of ALLOWED) if (params.getAll(key).length > 1) return badRequest(`${key} may be given once.`, key);

  let user;
  if (ctx.required) {
    user = ctx.user;
  } else {
    const actorId = params.get("actorId");
    if (!actorId) return badRequest("actorId is required in demonstration sign-in mode: pass the demo role's user id.", "actorId");
    user = db.state.users.find((u) => u.id === actorId && !u.deactivatedAt);
    if (!user) return forbidden("Reports are available to finance and administrator roles only.");
  }
  if (!REPORT_ROLES.has(user.role)) return forbidden("Reports are available to finance and administrator roles only.");

  const from = params.get("from");
  const to = params.get("to");
  let period;
  if (from === null && to === null) period = financialYearToDate(user.orgId, businessNowMs());
  else if (from === null || to === null) return badRequest("Give both from and to (YYYY-MM), or neither for the financial year to date.", from === null ? "from" : "to");
  else {
    const made = makePeriod(from, to);
    if (typeof made === "string") return badRequest(made, /^to\b/.test(made) ? "to" : "from");
    period = made;
  }

  const format = params.get("format") ?? "json";
  if (format !== "json" && format !== "csv") return badRequest("format must be json or csv.", "format");

  const report = buildSummary(db.state, user.orgId, period);
  if (format === "csv") {
    return new Response(summaryCsv(report), {
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="safiri-travel-summary-${period.from}-to-${period.to}-simulated.csv"`,
      },
    });
  }
  return Response.json(report, { headers: NO_STORE });
}
