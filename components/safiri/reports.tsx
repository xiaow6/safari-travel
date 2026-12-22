"use client";

/**
 * Reports → Travel spend (GET /api/reports/summary, Navan study R7).
 * Finance and administrators. Every figure comes from simulated
 * transactions; the page says so beside the headline. One chart (spend by
 * month, a single series); the splits are tables with a share bar.
 */

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Chip, Icon, Rand } from "./atoms";
import { useAuth } from "./auth-context";
import { apiJson } from "./demo-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { ruleName, useBusinessCalendar } from "./policy-display";
import { fmtZar } from "./format";

const addMonths = (month: string, delta: number) => {
  const [y, m] = month.split("-").map(Number);
  const i = y * 12 + (m - 1) + delta;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};

type SplitRow = { key: string; label: string; amountZar: number; tripCount: number; legCount: number; share: number | null };
export type SummaryReport = {
  generatedAt: string;
  dataBasis: { simulated: boolean; reason: string };
  period: { from: string; to: string; months: string[]; timeZone: string; utcOffset?: string };
  spend: {
    totalZar: number; tripCount: number; legCount: number;
    byMonth: Array<{ month: string; amountZar: number; tripCount: number; legCount: number }>;
    byCostCentre: SplitRow[]; byDepartment: SplitRow[]; bySupplier: SplitRow[];
  };
  compliance: {
    submittedTrips: number;
    withoutOverPolicy: { count: number; share: number | null };
    withJustification: { count: number; share: number | null };
    byOutcome: { within: number; "approval-required": number; over: number; notRecorded: number };
    exceptionsByRule: Array<{ ruleId: string; trips: number }>;
    recordSource?: { policyAtSubmission: number; justificationOnly: number; none: number };
  };
  savings: {
    vsTripCap: { savedZar: number; tripsUnderCap: number; overCapZar: number; tripsOverCap: number; tripsWithoutCap: number };
    vsApprovedAmount: { savedZar: number; tripsUnderApproved: number; exceededZar: number; tripsOverApproved: number; tripsWithoutApprovedAmount: number };
    vsHotelCap?: { savedZar: number; legsUnderCap: number; overCapZar: number; legsOverCap: number; legsWithoutCap: number; legsWithoutRecord: number };
  };
  bbee: {
    preferredMaxLevel: number; preferredSpendShare: number | null; reason: string | null; missingField: string | null;
    preferredSpendZar: number; knownLevelSpendZar: number; unknownLevelSpendZar: number; knownLevelShare: number | null; unknownLevelShare?: number | null;
    byLevel: Array<{ level: number; amountZar: number; legCount: number }>;
    suppliersWithoutLevel: Array<{ supplier: string; amountZar: number; legCount: number }>;
  };
  vat: {
    claimableZar: number;
    bookings: { claimableZar: number; pendingFinanceZar: number; notClaimableZar: number; unclassifiedZar: number; byCategory: Array<{ category: string; inputTaxDeductible: string; vatZar: number; legCount: number }> };
    expenseClaims: { claimableZar: number; invalidInvoiceZar: number; personalZar: number; validInvoiceCount: number; invalidInvoiceCount: number };
  };
};

/** The labelled demo Finance role (seed user) used when sign-in is not required. */
const DEMO_FINANCE_ID = "USR-finance";
const REPORT_ROLES = new Set(["finance", "admin"]);

const pct = (share: number | null | undefined) => (typeof share === "number" ? `${(share * 100).toFixed(share * 100 >= 10 ? 0 : 1)}%` : "—");
const monthName = (m: string, withYear = true) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", ...(withYear ? { year: "2-digit" } : {}), timeZone: "UTC" });
const monthLong = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const short = (n: number) => (n >= 1_000_000 ? `R ${(n / 1_000_000).toFixed(1)}m` : n >= 1000 ? `R ${Math.round(n / 1000)}k` : `R ${Math.round(n)}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Nice" axis maximum and step for a bar chart. */
function niceScale(max: number): { top: number; step: number } {
  if (max <= 0) return { top: 1000, step: 250 };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw)!;
  return { top: Math.ceil(max / step) * step, step };
}

/** Spend by month: one series, one colour, a tooltip per bar, a table view. */
/** The months that have data: leading and trailing empty months are left off the axis (U18). */
function monthsWithData(all: SummaryReport["spend"]["byMonth"]) {
  const first = all.findIndex((r) => r.amountZar > 0 || r.tripCount > 0);
  if (first < 0) return [];
  let last = all.length - 1;
  while (last > first && all[last].amountZar <= 0 && all[last].tripCount <= 0) last -= 1;
  return all.slice(first, last + 1);
}

/** Server notes may name stored fields ("metadata.bee"); people read words (D5). */
const plainReason = (reason: string | null | undefined) =>
  !reason ? null : /[a-z]+\.[a-zA-Z]+|_[a-z]/.test(reason) ? "Bookings whose supplier has no B-BBEE level on record are counted as not preferred." : reason;

function MonthlySpendChart({ rows: allRows }: { rows: SummaryReport["spend"]["byMonth"] }) {
  const rows = monthsWithData(allRows);
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const W = 760, H = 220, left = 56, right = 8, top = 12, bottom = 28;
  const plotW = W - left - right, plotH = H - top - bottom;
  const { top: yMax, step } = niceScale(Math.max(...rows.map((r) => r.amountZar), 0));
  const slot = plotW / Math.max(rows.length, 1);
  const barW = Math.max(6, Math.min(36, slot * 0.6));
  const y = (v: number) => top + plotH - (v / yMax) * plotH;
  const ticks: number[] = [];
  for (let v = 0; v <= yMax + 1e-6; v += step) ticks.push(v);
  const peak = rows.reduce((best, r, i) => (r.amountZar > (rows[best]?.amountZar ?? -1) ? i : best), 0);
  const labelEvery = rows.length > 18 ? 3 : rows.length > 12 ? 2 : 1;
  const hovered = hover !== null ? rows[hover] : null;

  return (
    <section className="card report-card" aria-labelledby="report-month-title">
      <div className="report-card-head">
        <h2 id="report-month-title">Spend by month</h2>
        <span className="report-sub">Month the simulated payment settled (South African time)</span>
        <div style={{flex: 1}}/>
        <button type="button" className="btn btn--ghost report-toggle" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          <Icon name={asTable ? "chart" : "list"} size={12}/> {asTable ? "Show chart" : "Show table"}
        </button>
      </div>
      {asTable ? (
        <table className="report-table" aria-label="Spend by month">
          <thead><tr><th scope="col">Month</th><th scope="col" className="num">Spend</th><th scope="col" className="num">Trips</th><th scope="col" className="num">Bookings</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.month}><th scope="row">{monthLong(r.month)}</th><td className="num"><Rand amount={r.amountZar}/></td><td className="num">{r.tripCount}</td><td className="num">{r.legCount}</td></tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="report-chart" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Spend by month, ${monthLong(rows[0]?.month ?? "")} to ${monthLong(rows[rows.length - 1]?.month ?? "")}. Highest: ${rows[peak] ? `${monthLong(rows[peak].month)}, ${fmtZar(rows[peak].amountZar)}` : "none"}.`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={left} x2={W - right} y1={y(t)} y2={y(t)} className={t === 0 ? "report-axis" : "report-grid"}/>
                <text x={left - 8} y={y(t) + 3.5} textAnchor="end" className="report-tick">{short(t)}</text>
              </g>
            ))}
            {rows.map((r, i) => {
              const cx = left + slot * i + slot / 2;
              const h = Math.max(0, y(0) - y(r.amountZar));
              const x = cx - barW / 2;
              const rad = Math.min(4, barW / 2, h);
              const d = h > 0
                ? `M${x},${y(0)} V${y(0) - h + rad} Q${x},${y(0) - h} ${x + rad},${y(0) - h} H${x + barW - rad} Q${x + barW},${y(0) - h} ${x + barW},${y(0) - h + rad} V${y(0)} Z`
                : "";
              return (
                <g key={r.month}>
                  {d && <path d={d} className={`report-bar${hover === i ? " is-hover" : ""}`}/>}
                  {i % labelEvery === 0 && <text x={cx} y={H - 10} textAnchor="middle" className="report-tick">{monthName(r.month)}</text>}
                  {i === peak && r.amountZar > 0 && <text x={cx} y={y(r.amountZar) - 5} textAnchor="middle" className="report-value">{short(r.amountZar)}</text>}
                  <rect x={left + slot * i} y={top} width={slot} height={plotH} fill="transparent"
                    onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0}
                    aria-label={`${monthLong(r.month)}: ${fmtZar(r.amountZar)}, ${plural(r.tripCount, "trip")}`}/>
                </g>
              );
            })}
          </svg>
          {hovered && hover !== null && (
            <div className="report-tooltip" role="status" style={{ left: `${((left + slot * hover + slot / 2) / W) * 100}%` }}>
              <strong>{monthLong(hovered.month)}</strong>
              <span><Rand amount={hovered.amountZar}/></span>
              <small>{plural(hovered.tripCount, "trip")} · {plural(hovered.legCount, "booking")}</small>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** A split as a table, with a thin share bar for scanning. */
function SplitTable({ title, rows, countLabel, useLegs = false, empty }: { title: string; rows: SplitRow[]; countLabel: string; useLegs?: boolean; empty: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 8);
  const id = `report-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
  return (
    <section className="card report-card" aria-labelledby={id}>
      <div className="report-card-head"><h2 id={id}>{title}</h2></div>
      {rows.length === 0 ? <p className="report-empty">{empty}</p> : (
        <table className="report-table" aria-labelledby={id}>
          <thead><tr><th scope="col">Name</th><th scope="col" className="num">Spend</th><th scope="col" className="report-share-col">Share</th><th scope="col" className="num">{countLabel}</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.key}>
                <th scope="row">{r.label}</th>
                <td className="num"><Rand amount={r.amountZar}/></td>
                <td className="report-share-col">
                  <span className="report-share"><span className="report-share-bar" style={{ width: `${Math.max(0, Math.min(1, r.share ?? 0)) * 100}%` }}/></span>
                  <span className="report-share-num">{pct(r.share)}</span>
                </td>
                <td className="num">{useLegs ? r.legCount : r.tripCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.length > 8 && <button type="button" className="btn btn--ghost report-more" onClick={() => setAll((v) => !v)}>{all ? "Show the top 8" : `Show all ${rows.length}`}</button>}
    </section>
  );
}

function Tile({ label, testId, children, foot }: { label: string; testId: string; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="report-tile" data-testid={testId}>
      <div className="report-tile-label">{label}</div>
      <div className="report-tile-value">{children}</div>
      {foot && <div className="report-tile-foot">{foot}</div>}
    </div>
  );
}

const OUTCOME_LABELS: Array<[keyof SummaryReport["compliance"]["byOutcome"], string]> = [
  ["within", "Within policy"], ["approval-required", "Needed approval under policy"], ["over", "Over policy"], ["notRecorded", "No result stored at submission"],
];
const DEDUCTIBLE: Record<string, string> = { yes: "Claimable", no: "Not claimable", "pending-finance": "Awaiting finance decision", unknown: "No VAT category" };

export const ReportsPage = () => {
  const { sessionRequired, user } = useAuth();
  const allowed = !sessionRequired || REPORT_ROLES.has(user?.role ?? "");
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const [draft, setDraft] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [report, setReport] = useState<SummaryReport | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [periodError, setPeriodError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(false);

  // The demonstration runs on a fixed business date: its twelve months end
  // there, so paid demo trips appear without changing the period.
  const { businessMonth } = useBusinessCalendar();
  // Payments in the demonstration settle on the real clock while the business
  // calendar is fixed, so the default period runs from the business year up to
  // whichever month is later; otherwise a trip paid a minute ago is left out.
  const realMonth = new Date().toISOString().slice(0, 7);
  const defaultPeriod = businessMonth
    ? { from: addMonths(businessMonth, -11), to: realMonth > businessMonth ? realMonth : businessMonth }
    : null;
  const query = useMemo(() => {
    const q = new URLSearchParams();
    // Signed in: the server's default, the financial year to date (round 11 Y5).
    const chosen = period ?? (sessionRequired ? null : defaultPeriod);
    if (chosen) { q.set("from", chosen.from); q.set("to", chosen.to); }
    if (!sessionRequired) q.set("actorId", DEMO_FINANCE_ID);
    return q;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, sessionRequired, businessMonth]);

  useEffect(() => {
    if (!allowed) return;
    let dead = false;
    setError(null);
    setLoading(true);
    apiJson<SummaryReport>(`/api/reports/summary?${query}`)
      .then((j) => { if (!dead) { setReport(j); setDraft({ from: j.period.from, to: j.period.to }); setPeriodError(null); } })
      .catch((e) => {
        if (dead) return;
        if (e?.status === 400 && (e.field === "from" || e.field === "to")) setPeriodError(e.message);
        else setError(e);
      })
      .finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [query, reload, allowed]);

  const applyPeriod = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.from || !draft.to) { setPeriodError("Choose both a first and a last month."); return; }
    if (draft.from > draft.to) { setPeriodError("The first month must not be after the last month."); return; }
    setPeriodError(null);
    setPeriod({ ...draft });
  };

  const csvQuery = new URLSearchParams(query);
  csvQuery.set("format", "csv");
  if (report) { csvQuery.set("from", report.period.from); csvQuery.set("to", report.period.to); }

  if (!allowed) {
    return (
      <div className="page">
        <PageHeader section="Reports" title="Travel spend"/>
        <div className="page-scroll"><div className="page-content">
          <div className="access-note" data-testid="no-access">
            <Icon name="lock" size={14}/>
            <div><strong>Finance and administrators only.</strong> Reports show the whole organisation&apos;s travel spend.</div>
          </div>
        </div></div>
      </div>
    );
  }

  const r = report;
  const b = r?.bbee;
  const c = r?.compliance;
  return (
    <div className="page">
      <PageHeader section="Reports" title="Travel spend">
        {r?.dataBasis?.simulated && <Chip tone="amber" dot>Based on simulated transactions</Chip>}
      </PageHeader>
      <div className="page-scroll">
        <div className="page-content report-content">
          <form className="report-filters" onSubmit={applyPeriod} aria-label="Report period">
            <label htmlFor="report-from">First month</label>
            <input id="report-from" type="month" className="input mono" value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} aria-invalid={Boolean(periodError)}/>
            <label htmlFor="report-to">Last month</label>
            <input id="report-to" type="month" className="input mono" value={draft.to} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} aria-invalid={Boolean(periodError)}/>
            <button type="submit" className="btn btn--secondary">Show period</button>
            <button type="button" className="btn btn--ghost" onClick={() => { setPeriod(null); setPeriodError(null); }} disabled={!period}>{sessionRequired ? "Financial year to date" : "Last 12 months"}</button>
            <div style={{flex: 1}}/>
            {r && <a className="btn btn--secondary" href={`/api/reports/summary?${csvQuery}`} download><Icon name="download" size={12}/> Download CSV</a>}
            {periodError && <div className="field-error report-period-error" role="alert">{periodError}</div>}
          </form>
          {!sessionRequired && <p className="report-demo-role">Shown as the demo Finance role (labelled demo role, not a signed-in person).</p>}

          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {!r && error == null && <PageLoading label="Loading the report…"/>}
          {r && b && c && (
            <div className={loading ? "report-body is-loading" : "report-body"}>
              <div className="report-basis" data-testid="report-data-basis">
                <Icon name="info" size={13}/>
                <span><strong>Based on simulated transactions.</strong> {r.dataBasis.reason} {monthLong(r.period.from)} to {monthLong(r.period.to)}{r.period.utcOffset ? `, months cut at midnight South African time (UTC${r.period.utcOffset})` : ""}.</span>
              </div>

              <div className="report-tiles">
                <Tile label={`Spend with B-BBEE Level 1–${b.preferredMaxLevel} suppliers`} testId="report-bbee"
                  foot={b.preferredSpendShare !== null
                    ? <><Rand amount={b.preferredSpendZar}/> of <Rand amount={r.spend.totalZar}/>{b.unknownLevelSpendZar > 0 && <> · <strong>{pct(b.unknownLevelShare ?? null)} of spend has no recorded level</strong>, counted as not preferred{plainReason(b.reason) ? <span className="report-tile-reason">{plainReason(b.reason)}</span> : null}</>}</>
                    : b.suppliersWithoutLevel.length > 0
                      ? <>No level recorded for: {b.suppliersWithoutLevel.slice(0, 3).map((s) => s.supplier).join(", ")}{b.suppliersWithoutLevel.length > 3 ? ` and ${b.suppliersWithoutLevel.length - 3} more` : ""}.</>
                      : null}>
                  {b.preferredSpendShare !== null
                    ? <span className="report-hero">{b.unknownLevelSpendZar > 0 && <span className="report-hero-qualifier">at least </span>}{pct(b.preferredSpendShare)}</span>
                    : <span className="report-na">Not available<small>{plainReason(b.reason)}</small></span>}
                </Tile>
                <Tile label="Total spend" testId="report-total" foot={<>{plural(r.spend.tripCount, "trip")} · {plural(r.spend.legCount, "booking")}</>}>
                  <Rand amount={r.spend.totalZar}/>
                </Tile>
                <Tile label="Submitted with no over-policy result" testId="report-compliance"
                  foot={<>{c.withoutOverPolicy.count} of {plural(c.submittedTrips, "trip")} · <strong>{c.byOutcome.notRecorded} not recorded</strong></>}>
                  {pct(c.withoutOverPolicy.share)}
                </Tile>
                <Tile label="Saved against tier trip limits" testId="report-savings"
                  foot={<>{plural(r.savings.vsTripCap.tripsUnderCap, "trip")} under the limit{r.savings.vsTripCap.tripsOverCap ? <>, {r.savings.vsTripCap.tripsOverCap} over by <Rand amount={r.savings.vsTripCap.overCapZar}/></> : null}</>}>
                  <Rand amount={r.savings.vsTripCap.savedZar}/>
                </Tile>
                <Tile label="VAT claimable" testId="report-vat"
                  foot={<>Not included: <Rand amount={r.vat.bookings.pendingFinanceZar}/> awaiting a finance decision</>}>
                  <Rand amount={r.vat.claimableZar}/>
                </Tile>
              </div>

              {r.spend.totalZar === 0 && (
                <div className="card review-empty" data-testid="empty-state">
                  <p>No trip was paid in this period, so there is no spend to report yet; paid trips appear here by the month they settled.</p>
                  <a className="btn btn--secondary" href="#approvals">Open Approvals</a>
                </div>
              )}
              {r.spend.byMonth.length > 0 && r.spend.totalZar > 0 && <MonthlySpendChart rows={r.spend.byMonth}/>}

              <div className="report-grid-2">
                <SplitTable title="By cost centre" rows={r.spend.byCostCentre} countLabel="Trips" empty="No spend in this period."/>
                <SplitTable title="By department" rows={r.spend.byDepartment} countLabel="Trips" empty="No spend in this period."/>
              </div>
              <SplitTable title="By supplier" rows={r.spend.bySupplier} countLabel="Bookings" useLegs empty="No spend in this period."/>

              <div className="report-grid-2">
                <section className="card report-card" aria-labelledby="report-compliance-title">
                  <div className="report-card-head"><h2 id="report-compliance-title">Policy compliance</h2><span className="report-sub">Result stored when each trip was submitted</span></div>
                  <table className="report-table">
                    <tbody>
                      {OUTCOME_LABELS.map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td className="num">{c.byOutcome[key]}</td></tr>)}
                      <tr><th scope="row">Submitted with a reason for an exception</th><td className="num">{c.withJustification.count} ({pct(c.withJustification.share)})</td></tr>
                      {c.recordSource && <>
                        <tr><th scope="row">Judged by the policy result stored at submission</th><td className="num">{c.recordSource.policyAtSubmission}</td></tr>
                        <tr><th scope="row">Judged by the stored reason only (older trips)</th><td className="num">{c.recordSource.justificationOnly}</td></tr>
                        <tr><th scope="row">Nothing stored, so not judged</th><td className="num">{c.recordSource.none}</td></tr>
                      </>}
                    </tbody>
                  </table>
                  {c.exceptionsByRule.length > 0 && (
                    <>
                      <h3 className="report-h3">Exceptions by rule</h3>
                      <table className="report-table"><tbody>
                        {c.exceptionsByRule.map((e) => <tr key={e.ruleId}><th scope="row">{ruleName(e.ruleId)}</th><td className="num">{plural(e.trips, "trip")}</td></tr>)}
                      </tbody></table>
                    </>
                  )}
                </section>
                <section className="card report-card" aria-labelledby="report-savings-title">
                  <div className="report-card-head"><h2 id="report-savings-title">Savings</h2></div>
                  <table className="report-table"><tbody>
                    <tr><th scope="row">Saved against tier trip limits</th><td className="num"><Rand amount={r.savings.vsTripCap.savedZar}/></td></tr>
                    <tr><th scope="row">Over tier trip limits</th><td className="num"><Rand amount={r.savings.vsTripCap.overCapZar}/> · {plural(r.savings.vsTripCap.tripsOverCap, "trip")}</td></tr>
                    <tr><th scope="row">Trips without a limit</th><td className="num">{r.savings.vsTripCap.tripsWithoutCap}</td></tr>
                    <tr><th scope="row">Saved against approved amounts</th><td className="num"><Rand amount={r.savings.vsApprovedAmount.savedZar}/></td></tr>
                    <tr><th scope="row">Above approved amounts</th><td className="num"><Rand amount={r.savings.vsApprovedAmount.exceededZar}/> · {plural(r.savings.vsApprovedAmount.tripsOverApproved, "trip")}</td></tr>
                    <tr><th scope="row">Trips without an approved amount</th><td className="num">{r.savings.vsApprovedAmount.tripsWithoutApprovedAmount}</td></tr>
                    {r.savings.vsHotelCap && <>
                      <tr><th scope="row">Saved against hotel caps at submission</th><td className="num"><Rand amount={r.savings.vsHotelCap.savedZar}/> · {plural(r.savings.vsHotelCap.legsUnderCap, "stay")}</td></tr>
                      <tr><th scope="row">Over hotel caps</th><td className="num"><Rand amount={r.savings.vsHotelCap.overCapZar}/> · {plural(r.savings.vsHotelCap.legsOverCap, "stay")}</td></tr>
                      <tr><th scope="row">Stays without a cap · submitted before caps were recorded</th><td className="num">{r.savings.vsHotelCap.legsWithoutCap} · {r.savings.vsHotelCap.legsWithoutRecord}</td></tr>
                    </>}
                  </tbody></table>
                </section>
              </div>

              <div className="report-grid-2">
                <section className="card report-card" aria-labelledby="report-vat-title">
                  <div className="report-card-head"><h2 id="report-vat-title">VAT</h2></div>
                  <table className="report-table"><tbody>
                    <tr className="is-total"><th scope="row">Claimable in total</th><td className="num"><Rand amount={r.vat.claimableZar}/></td></tr>
                    <tr><th scope="row">On bookings</th><td className="num"><Rand amount={r.vat.bookings.claimableZar}/></td></tr>
                    <tr><th scope="row">On expense receipts with a SARS-valid invoice</th><td className="num"><Rand amount={r.vat.expenseClaims.claimableZar}/> · {plural(r.vat.expenseClaims.validInvoiceCount, "receipt")}</td></tr>
                  </tbody></table>
                  <h3 className="report-h3">Not in the claimable total</h3>
                  <table className="report-table" data-testid="report-vat-pending"><tbody>
                    <tr><th scope="row">Booking VAT awaiting a finance decision</th><td className="num"><Rand amount={r.vat.bookings.pendingFinanceZar}/></td></tr>
                    <tr><th scope="row">Booking VAT not claimable</th><td className="num"><Rand amount={r.vat.bookings.notClaimableZar}/></td></tr>
                    <tr><th scope="row">Booking VAT without a VAT category</th><td className="num"><Rand amount={r.vat.bookings.unclassifiedZar}/></td></tr>
                    <tr><th scope="row">Receipt VAT on invoices that are not SARS-valid</th><td className="num"><Rand amount={r.vat.expenseClaims.invalidInvoiceZar}/> · {plural(r.vat.expenseClaims.invalidInvoiceCount, "receipt")}</td></tr>
                    <tr><th scope="row">Receipt VAT on personal expenses</th><td className="num"><Rand amount={r.vat.expenseClaims.personalZar}/></td></tr>
                  </tbody></table>
                  {r.vat.bookings.byCategory.length > 0 && (
                    <>
                      <h3 className="report-h3">Booking VAT by category</h3>
                      <table className="report-table"><tbody>
                        {r.vat.bookings.byCategory.map((v) => <tr key={v.category}><th scope="row">{v.category} <span className="report-sub">{DEDUCTIBLE[v.inputTaxDeductible] ?? v.inputTaxDeductible}</span></th><td className="num"><Rand amount={v.vatZar}/></td></tr>)}
                      </tbody></table>
                    </>
                  )}
                </section>
                <section className="card report-card" aria-labelledby="report-bbee-title">
                  <div className="report-card-head"><h2 id="report-bbee-title">B-BBEE supplier levels</h2></div>
                  <table className="report-table"><tbody>
                    <tr><th scope="row">Spend with a recorded supplier level</th><td className="num"><Rand amount={b.knownLevelSpendZar}/> ({pct(b.knownLevelShare)})</td></tr>
                    <tr><th scope="row">Spend without a recorded level</th><td className="num"><Rand amount={b.unknownLevelSpendZar}/></td></tr>
                    {b.byLevel.map((l) => <tr key={l.level}><th scope="row">Level {l.level}</th><td className="num"><Rand amount={l.amountZar}/> · {plural(l.legCount, "booking")}</td></tr>)}
                  </tbody></table>
                  {b.suppliersWithoutLevel.length > 0 && (
                    <>
                      <h3 className="report-h3">Suppliers without a recorded level</h3>
                      <table className="report-table"><tbody>
                        {b.suppliersWithoutLevel.map((s) => <tr key={s.supplier}><th scope="row">{s.supplier}</th><td className="num"><Rand amount={s.amountZar}/> · {plural(s.legCount, "booking")}</td></tr>)}
                      </tbody></table>
                      {b.missingField && <p className="report-sub report-missing">Missing data: the supplier&apos;s B-BBEE level on these bookings. It is added when the supplier record has one.</p>}
                    </>
                  )}
                </section>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
