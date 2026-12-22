"use client";

/**
 * Home for signed-in people (SAFIRI_AUTH_MODE=required). One section per
 * hat the person wears: their own travel (everyone), decisions waiting on
 * them (anyone named as a reviewer), finance work (finance role) and
 * workspace setup (administrators). Reads existing endpoints only:
 * /api/trips, /api/trips/{id}, /api/expenses, /api/admin/*.
 */

import { useEffect, useState, type ReactNode } from "react";
import type { Receipt, Trip } from "@/lib/db/schema";
import type { ScenarioFixture } from "@/lib/pipeline/scenarios";
import { Chip, Icon, Rand, RunDot } from "./atoms";
import { isTravellerView } from "./traveller-trip";
import { apiJson, useDemoConfig } from "./demo-context";
import { useLiveTick } from "./live-refresh";
import { FirstRunChecklist } from "./first-run";
import { MISSING_TEXT } from "./my-profile";
import { useBusinessCalendar } from "./policy-display";
import { orgShort, useAuth, type SessionUser } from "./auth-context";
import { PageError, PageLoading } from "./page-chrome";
import { currentReviewer, workflowLabel } from "@/lib/travel/workflow-display";
import { stepLabel } from "./trip-labels";
import { walkthroughs } from "./hub";
import { dayLabel } from "./trip-timeline";
import type { QueueItem, QueuePayload } from "./expense-review";

type TripDetail = Trip & { travellers?: Array<{ id: string; firstName: string; lastName: string }> };
type Expenses = { receipts?: Receipt[] } & QueuePayload;

const APPROVER_ROLES = new Set(["manager", "director", "executive"]);
const TERMINAL = new Set(["done", "cancelled"]);
const isOpen = (t: Trip) => !TERMINAL.has(t.stage ?? "") && t.status !== "cancelled";
const day = (value?: string) => (value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "");

/** When the trip reached its current stage: that stage's latest run, else the last update. */
function stageSince(trip: Trip): number {
  const runs = (trip.stageOutputs ?? []).filter((output) => output.stage === trip.stage).map((output) => Date.parse(output.ranAt)).filter(Number.isFinite);
  return runs.length ? Math.max(...runs) : Date.parse(trip.updatedAt);
}

export function waitedFor(sinceMs: number, nowMs = Date.now()): string {
  const minutes = Math.max(0, Math.round((nowMs - sinceMs) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

const dateRange = (trip: Trip) => {
  const start = day(trip.startDate);
  const end = day(trip.endDate);
  if (!start) return "Dates pending";
  return end && end !== start ? `${dayLabel(start)} – ${dayLabel(end)}` : dayLabel(start);
};

export const RoleHome = ({ onNavigate, onOpenTrip }: { onNavigate: (id: string) => void; onOpenTrip: (id: string) => void }) => {
  const { user, me, refreshMe } = useAuth();
  const { mode, baseDate } = useDemoConfig();
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const live = useLiveTick();

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<{ trips?: Trip[] }>("/api/trips")
      .then((body) => { if (!dead) setTrips(body.trips ?? []); })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload, live]);
  // Keep the profile to-do current when the person comes back from My profile.
  useEffect(() => { if (live > 0) void refreshMe(); }, [live, refreshMe]);

  if (!user) return null;
  const today = mode === "demo" && baseDate ? baseDate : new Date().toISOString().slice(0, 10);
  const decisions = (trips ?? []).filter((trip) => currentReviewer(trip)?.actorId === user.id && ["approve", "finance-approve"].includes(trip.stage ?? ""));
  const showDecisions = APPROVER_ROLES.has(user.role) || decisions.length > 0;
  const isFinance = user.role === "finance";
  const isAdmin = user.role === "admin";

  return (
    <div className="hub-page">
      <header className="workspace-header">
        <span className="section-label">Home</span>
        <span className="workspace-header-user">Signed in as {user.firstName} {user.lastName}</span>
      </header>
      <div className="hub-scroll">
        <div className="home-content">
          <div className="section-label" style={{ marginBottom: 10 }}>{dayLabel(today)}{orgShort(me.organization) ? ` · ${orgShort(me.organization)}` : ""}</div>
          <h1 className="serif home-title">Hello, {user.firstName}.</h1>
          <p className="hub-intro">{intro(user, decisions.length, isFinance, isAdmin)}</p>

          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {trips == null && error == null && <PageLoading label="Loading your workspace…"/>}

          {trips && (
            <>
              {me.profile && !me.profile.complete && <ProfileTodo missing={me.profile.missing} onNavigate={onNavigate}/>}
              <FirstRunChecklist user={user} trips={trips} onNavigate={onNavigate}/>
              {showDecisions && <DecisionsSection trips={decisions} onOpenTrip={onOpenTrip} onNavigate={onNavigate}/>}
              {isFinance && <FinanceSection trips={trips} onOpenTrip={onOpenTrip} onNavigate={onNavigate}/>}
              {isAdmin && <SetupSection onNavigate={onNavigate}/>}
              <TravelSection user={user} trips={trips} today={today} onOpenTrip={onOpenTrip} onNavigate={onNavigate}/>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

function intro(_user: SessionUser, decisions: number, _finance: boolean, _admin: boolean) {
  return decisions > 0
    ? `${decisions} trip${decisions === 1 ? " is" : "s are"} waiting for your decision. Oldest requests are listed first.`
    : "Your travel, and anything that needs you today.";
}

const HomeSection = ({ title, icon, aside, children, label }: { title: string; icon: string; aside?: ReactNode; children: ReactNode; label?: string }) => (
  <section className="card home-section" aria-label={label ?? title}>
    <div className="finance-section-heading">
      <Icon name={icon} size={16} color="var(--brand)"/>
      <h2 className="section-label">{title}</h2>
      {aside}
    </div>
    {children}
  </section>
);

const HomeEmpty = ({ text, action, onClick }: { text: string; action: string; onClick: () => void }) => (
  <div className="home-empty">
    <span>{text}</span>
    <button type="button" className="btn btn--secondary" onClick={onClick}>{action}</button>
  </div>
);

// ── Profile to-do ───────────────────────────────────────────────────────

function ProfileTodo({ missing, onNavigate }: { missing: string[]; onNavigate: (id: string) => void }) {
  return (
    <section className="card home-section home-profile-todo" aria-label="Complete your traveller profile" data-testid="profile-todo">
      <div className="finance-section-heading">
        <Icon name="user" size={16} color="var(--amber)"/>
        <h2 className="section-label">Complete your traveller profile</h2>
      </div>
      <div className="home-empty">
        <span>Bookings need {missing.map((m) => (MISSING_TEXT[m] ?? m).toLowerCase()).join("; ")}.</span>
        <button type="button" className="btn btn--secondary" onClick={() => onNavigate("profile")}>Open My profile</button>
      </div>
    </section>
  );
}

// ── Decisions ───────────────────────────────────────────────────────────

function DecisionsSection({ trips, onOpenTrip, onNavigate }: { trips: Trip[]; onOpenTrip: (id: string) => void; onNavigate: (id: string) => void }) {
  const [details, setDetails] = useState<Record<string, TripDetail>>({});
  const ids = trips.map((trip) => trip.id).join("|");
  useEffect(() => {
    let dead = false;
    // The list has no requester names; the trip detail carries its travellers.
    Promise.all(trips.slice(0, 20).map((trip) => apiJson<{ trip: TripDetail }>(`/api/trips/${encodeURIComponent(trip.id)}`).then((body) => body.trip).catch(() => null)))
      .then((found) => { if (!dead) setDetails(Object.fromEntries(found.filter(Boolean).map((trip) => [trip!.id, trip!]))); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);

  const ordered = [...trips].sort((a, b) => stageSince(a) - stageSince(b));
  const requester = (trip: Trip) => {
    const owner = details[trip.id]?.travellers?.find((person) => person.id === trip.ownerId);
    return owner ? `${owner.firstName} ${owner.lastName}` : details[trip.id] ? "Traveller" : "…";
  };

  return (
    <HomeSection title="Waiting for your decision" icon="shield" aside={<Chip tone={trips.length ? "amber" : "savanna"}>{trips.length}</Chip>}>
      {ordered.length === 0 ? (
        <HomeEmpty text="Nothing is waiting for your decision. New requests from your team appear here, oldest first." action="Open approvals queue" onClick={() => onNavigate("approvals")}/>
      ) : (
        <div className="list-card home-list" data-testid="home-decisions">
          {ordered.map((trip) => {
            const reviewer = currentReviewer(trip);
            const travellers = trip.travellerIds?.length ?? 1;
            return (
              <button key={trip.id} type="button" className="list-row list-row--compact" aria-label={`Review ${trip.destination || "trip"} ${trip.id}`} onClick={() => onOpenTrip(trip.id)}>
                <div className="list-row-main">
                  <div className="list-row-title">{trip.origin ? `${trip.origin} → ` : ""}{trip.destination || "—"}</div>
                  <div className="list-row-sub">{requester(trip)} · {travellers} traveller{travellers === 1 ? "" : "s"} · {reviewer?.roleLabel ?? stepLabel(trip)}</div>
                </div>
                <div className="list-row-meta">
                  <span className="home-waited"><Icon name="clock" size={12}/> Waiting {waitedFor(stageSince(trip))}</span>
                  <span className="list-row-amount"><Rand amount={trip.totalZar}/></span>
                  <Icon name="chevron" size={14} color="var(--text-3)"/>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </HomeSection>
  );
}

// ── Travel ──────────────────────────────────────────────────────────────

function TravelSection({ user, trips, today, onOpenTrip, onNavigate }: {
  user: SessionUser; trips: Trip[]; today: string; onOpenTrip: (id: string) => void; onNavigate: (id: string) => void;
}) {
  const mine = trips.filter((trip) => trip.ownerId === user.id || trip.travellerIds?.includes(user.id));
  const bookings = mine.filter((trip) => trip.pipeline !== "expense");
  const upcoming = bookings
    .filter((trip) => trip.status !== "cancelled" && trip.stage !== "cancelled" && day(trip.endDate || trip.startDate) >= today)
    .sort((a, b) => day(a.startDate).localeCompare(day(b.startDate)));
  const next = upcoming[0];

  type Todo = { trip: Trip; label: string; tone: "brand" | "amber" | "muted" };
  const todos: Todo[] = [];
  for (const trip of mine.filter((t) => t.ownerId === user.id)) {
    const reviewer = currentReviewer(trip);
    if (trip.pipeline === "expense") {
      if (isOpen(trip)) todos.push({ trip, label: `Expense reconciliation · ${stepLabel(trip)}`, tone: "brand" });
    } else if (trip.stage === "approve" || trip.stage === "finance-approve") {
      todos.push({ trip, label: `Waiting on ${reviewer?.actorName ?? "the reviewer"}`, tone: "muted" });
    } else if (isOpen(trip)) {
      todos.push({ trip, label: trip.stage === "self-confirm" ? "Confirm your trip" : `Continue · ${stepLabel(trip)}`, tone: "amber" });
    } else if (trip.status === "booked" && !trips.some((t) => t.sourceTripId === trip.id)) {
      todos.push({ trip, label: "Reconcile expenses", tone: "brand" });
    }
  }
  // Finance's open questions about this person's receipts.
  const [questions, setQuestions] = useState<QueueItem[]>([]);
  const live = useLiveTick();
  useEffect(() => {
    let dead = false;
    apiJson<Expenses>("/api/expenses")
      .then((body) => { if (!dead) setQuestions((body.queue?.groups.awaitingEmployee ?? []).filter((item) => item.ownerId === user.id)); })
      .catch(() => {});
    return () => { dead = true; };
  }, [user.id, live]);
  const actionable = todos.filter((todo) => todo.tone !== "muted");
  const waiting = todos.filter((todo) => todo.tone === "muted");

  return (
    <>
      <HomeSection title="Your next trip" icon="plane" label="Your next trip">
        {next ? (
          <button type="button" className="home-next" onClick={() => onOpenTrip(next.id)} aria-label={`Open ${next.destination || "trip"} ${next.id}`} data-testid="home-next-trip">
            <div className="home-next-main">
              <div className="home-next-route">{next.origin ? `${next.origin} → ` : ""}{next.destination || "Destination pending"}</div>
              <div className="list-row-sub">{dateRange(next)} · {next.travellerIds?.length ?? 1} traveller{(next.travellerIds?.length ?? 1) === 1 ? "" : "s"} · {isTravellerView(next) ? "Organised by someone else" : workflowLabel(next)}</div>
            </div>
            <Chip tone={next.status === "booked" ? "savanna" : "amber"} dot>{next.status === "booked" ? "Booked (simulated)" : stepLabel(next)}</Chip>
            {!isTravellerView(next) && <span className="list-row-amount"><Rand amount={next.totalZar}/></span>}
            <Icon name="chevron" size={14} color="var(--text-3)"/>
          </button>
        ) : (
          <HomeEmpty text="No upcoming trips. Describe where you need to go and Safiri prepares the options and approval." action="Plan a trip" onClick={() => onNavigate("hub")}/>
        )}
        {upcoming.length > 1 && <button type="button" className="btn btn--ghost home-more" onClick={() => onNavigate("trips")}>All upcoming trips ({upcoming.length})<Icon name="chevron" size={12}/></button>}
      </HomeSection>

      <HomeSection title="Your to-dos" icon="check" aside={<Chip tone={actionable.length + questions.length ? "amber" : "savanna"}>{actionable.length + questions.length}</Chip>}>
        {questions.length > 0 && (
          <div className="list-card home-list" data-testid="home-expense-questions" style={{ marginBottom: actionable.length || waiting.length ? 8 : 0 }}>
            {questions.map((item) => (
              <button key={item.receiptId} type="button" className="list-row list-row--compact" aria-label={`Answer finance about ${item.vendor}`} onClick={() => onNavigate("expense-review")}>
                <div className="list-row-main">
                  <div className="list-row-title">{item.vendor}</div>
                  <div className="list-row-sub">{item.infoRequest?.message ?? "Finance needs more about this receipt."}</div>
                </div>
                <div className="list-row-meta">
                  <Chip tone="amber" dot>Answer finance</Chip>
                  <Icon name="chevron" size={14} color="var(--text-3)"/>
                </div>
              </button>
            ))}
          </div>
        )}
        {actionable.length === 0 && waiting.length === 0 && questions.length === 0 && (
          <HomeEmpty text="You're all caught up. To-dos appear when a trip needs your confirmation, booking or expense reconciliation." action="Open My Trips" onClick={() => onNavigate("trips")}/>
        )}
        {(actionable.length > 0 || waiting.length > 0) && (
          <div className="list-card home-list" data-testid="home-todos">
            {[...actionable, ...waiting].map(({ trip, label, tone }) => (
              <button key={trip.id} type="button" className="list-row list-row--compact" aria-label={`Open ${trip.destination || "trip"} ${trip.id}`} onClick={() => onOpenTrip(trip.id)}>
                <div className="list-row-main">
                  <div className="list-row-title">{trip.destination || (trip.pipeline === "expense" ? "Expense claim" : "Trip")}</div>
                  <div className="list-row-sub mono">{trip.id}</div>
                </div>
                <div className="list-row-meta">
                  {tone === "muted" ? <span className="admin-muted">{label}</span> : <Chip tone={tone} dot>{label}</Chip>}
                  <Icon name="chevron" size={14} color="var(--text-3)"/>
                </div>
              </button>
            ))}
          </div>
        )}
      </HomeSection>

      <StartTripSection onOpenTrip={onOpenTrip} onNavigate={onNavigate}/>
    </>
  );
}

/** Ways to start a trip: the AI Hub, and in the scripted demo its three fixed workflows. */
function StartTripSection({ onOpenTrip, onNavigate }: { onOpenTrip: (id: string) => void; onNavigate: (id: string) => void }) {
  const { mode } = useDemoConfig();
  const [scenarios, setScenarios] = useState<ScenarioFixture[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "demo") return;
    let dead = false;
    apiJson<{ scenarios: ScenarioFixture[] }>("/api/scenarios").then((body) => { if (!dead) setScenarios(body.scenarios ?? []); }).catch(() => {});
    return () => { dead = true; };
  }, [mode]);

  const start = async (scenario: ScenarioFixture) => {
    if (busy) return;
    setBusy(scenario.id);
    setError(null);
    try {
      // Signed in: the session user owns the trip; no demo role is sent.
      const { trip } = await apiJson<{ trip: Trip }>("/api/trips/start", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: scenario.seedPrompt, pipeline: scenario.pipeline, tripSeed: scenario.seedTrip }),
      });
      onOpenTrip(trip.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not prepare your trip. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <HomeSection title="Start a trip" icon="sparkle">
      <div className="home-start">
        <p>Describe a trip in the AI Hub: Safiri prepares flights, a stay, the budget and the approval request for you to review.</p>
        <button type="button" className="btn btn--primary" onClick={() => onNavigate("hub")}><Icon name="arrow" size={13}/> Open AI Hub</button>
      </div>
      {mode === "demo" && (
        <div className="home-shortcuts" aria-label="Example trips">
          <span className="admin-muted">Or start an example trip (fixed responses, simulated inventory):</span>
          <div className="home-shortcut-row">
            {walkthroughs.map((demo) => {
              const scenario = scenarios.find((item) => item.id === demo.id);
              return (
                <button key={demo.id} type="button" className="btn btn--secondary" disabled={!!busy || !scenario} onClick={() => scenario && void start(scenario)} data-testid={demo.testId}>
                  {busy === demo.id ? <RunDot/> : <Icon name={demo.icon} size={13}/>}{demo.action}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {error && <div role="alert" className="hub-error" data-testid="plan-error">{error}</div>}
    </HomeSection>
  );
}

// ── Finance ─────────────────────────────────────────────────────────────

function FinanceSection({ trips, onOpenTrip, onNavigate }: { trips: Trip[]; onOpenTrip: (id: string) => void; onNavigate: (id: string) => void }) {
  const [expenses, setExpenses] = useState<Expenses | null>(null);
  const live = useLiveTick();
  const { businessMonth } = useBusinessCalendar();
  useEffect(() => {
    let dead = false;
    apiJson<Expenses>("/api/expenses").then((body) => { if (!dead) setExpenses(body); }).catch(() => { if (!dead) setExpenses((current) => current ?? {}); });
    return () => { dead = true; };
  }, [live]);

  const claims = trips.filter((trip) => trip.pipeline === "expense" && trip.status !== "cancelled" && trip.stage !== "cancelled");
  const queue = claims.filter((trip) => trip.stage !== "done").sort((a, b) => stageSince(a) - stageSince(b));
  // The business month: the demonstration's fixed calendar, else the real one.
  // In the demonstration every claim finished while it runs counts in that month.
  const now = new Date();
  const month = businessMonth ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const monthName = new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const doneThisMonth = claims.filter((trip) => trip.stage === "done" && (businessMonth ? true : trip.updatedAt.slice(0, 7) === month));
  // Receipts that matched an expense rule and wait for a finance decision.
  const flagged = expenses?.queue ? expenses.queue.counts.pending : (expenses?.receipts ?? []).filter((receipt) => receipt.status === "flag" && !receipt.resolution).length;
  const askedEmployee = expenses?.queue?.counts.awaitingEmployee ?? 0;
  // Month progress: finished this month against everything still open plus those.
  const total = doneThisMonth.length + queue.length;
  const pct = total ? Math.round((doneThisMonth.length / total) * 100) : 0;

  return (
    <HomeSection title="Expense reconciliation" icon="receipt" aside={<Chip tone={queue.length ? "amber" : "savanna"}>{queue.length} to finish</Chip>}>
      <div className="home-kpis">
        <div className="home-kpi"><span className="section-label">To finish</span><strong className="mono tnum">{queue.length}</strong></div>
        <button type="button" className="home-kpi home-kpi--link" onClick={() => onNavigate("expense-review")} aria-label={`Receipts to decide: ${expenses ? flagged : "loading"}. Open expense review`}>
          <span className="section-label">Receipts to decide</span>
          <strong className="mono tnum" style={{ color: flagged ? "var(--rose)" : undefined }}>{expenses ? flagged : "…"}</strong>
          {askedEmployee > 0 && <small>{askedEmployee} waiting on employees</small>}
        </button>
        <div className="home-kpi home-kpi--wide">
          <span className="section-label">Reconciled in {monthName}</span>
          <strong className="mono tnum">{doneThisMonth.length} of {total}</strong>
          <div className="home-progress" role="progressbar" aria-label={`Reconciled in ${monthName}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><span style={{ width: `${pct}%` }}/></div>
        </div>
      </div>
      {queue.length === 0 ? (
        <HomeEmpty text="Nothing to reconcile. A reconciliation starts when a traveller selects Reconcile expenses on a booked trip." action="Open Expenses" onClick={() => onNavigate("expenses")}/>
      ) : (
        <div className="list-card home-list" data-testid="home-finance-queue">
          {queue.slice(0, 6).map((trip) => (
            <button key={trip.id} type="button" className="list-row list-row--compact" aria-label={`Open ${trip.destination || "reconciliation"} ${trip.id}`} onClick={() => onOpenTrip(trip.id)}>
              <div className="list-row-main">
                <div className="list-row-title">{trip.destination || "Expense claim"}</div>
                <div className="list-row-sub mono">{trip.id}</div>
              </div>
              <div className="list-row-meta">
                <span className="home-waited"><Icon name="clock" size={12}/> Waiting {waitedFor(stageSince(trip))}</span>
                <Chip tone="amber" dot>{stepLabel(trip)}</Chip>
                <span className="list-row-amount"><Rand amount={trip.totalZar}/></span>
                <Icon name="chevron" size={14} color="var(--text-3)"/>
              </div>
            </button>
          ))}
        </div>
      )}
    </HomeSection>
  );
}

// ── Workspace setup (administrators) ────────────────────────────────────

type Policy = { noManagerApproverId: string | null; departmentHeadId: string | null; financeApproverId: string | null };
type Check = { key: string; label: string; detail: string; done: boolean | null; target: string; action: string };

function SetupSection({ onNavigate }: { onNavigate: (id: string) => void }) {
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false;
    (async () => {
      const [active, policyView] = await Promise.all([
        apiJson<{ total: number }>("/api/admin/users?status=active&pageSize=1"),
        apiJson<{ configured: boolean; policy: Policy | null }>("/api/admin/approval-policy"),
      ]);
      const policy = policyView.policy;
      const approverIds = policy ? [policy.noManagerApproverId, policy.departmentHeadId, policy.financeApproverId] : [];
      const allSet = !!policy && approverIds.every(Boolean);
      const people = await Promise.all(approverIds.filter((id): id is string => !!id).map((id) =>
        apiJson<{ user: { status: string } }>(`/api/admin/users/${encodeURIComponent(id)}`).then((body) => body.user.status === "active").catch(() => false)));
      const allActive = allSet && people.every(Boolean);
      const missing = policy ? [
        !policy.noManagerApproverId && "approver for travellers without a manager",
        !policy.departmentHeadId && "department head",
        !policy.financeApproverId && "finance approver",
      ].filter(Boolean).join(", ") : "";
      return [
        { key: "people", label: "Add the people who travel", detail: active.total > 1 ? `${active.total.toLocaleString("en-ZA")} active people in the workspace.` : "Only you are in the workspace so far.", done: active.total > 1, target: "admin-users", action: "Open Users" },
        { key: "policy", label: "Save the approval policy", detail: policyView.configured ? "Approval settings are saved." : "No approval settings yet: trips that need an approver are refused.", done: policyView.configured, target: "admin-policy", action: "Open approval policy" },
        { key: "approvers", label: "Name every approver", detail: allSet ? "Manager fallback, department head and finance approver are all set." : `Not set: ${missing || "all approvers"}.`, done: allSet, target: "admin-policy", action: "Choose approvers" },
        { key: "active", label: "Approvers can sign in", detail: !allSet ? "Name the approvers first." : allActive ? "Every named approver is active." : "A named approver is deactivated: their decisions are refused.", done: allSet ? allActive : null, target: "admin-policy", action: "Review approvers" },
      ] satisfies Check[];
    })().then((result) => { if (!dead) setChecks(result); }).catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; };
  }, []);

  const done = checks?.filter((check) => check.done).length ?? 0;
  return (
    <HomeSection title="Workspace setup" icon="settings" aside={checks && <Chip tone={done === checks.length ? "savanna" : "amber"}>{done} of {checks.length} done</Chip>}>
      {failed && <p className="finance-empty">Could not load the setup status. Open Users or Approval policy to check it.</p>}
      {!checks && !failed && <div role="status" className="page-loading"><RunDot/> Checking setup…</div>}
      {checks && (
        <ol className="home-checklist" data-testid="home-setup">
          {checks.map((check) => (
            <li key={check.key} className={check.done ? "is-done" : ""}>
              <button type="button" onClick={() => onNavigate(check.target)} aria-label={`${check.label}: ${check.done ? "done" : "to do"}. ${check.action}`}>
                <span className="home-check-mark" aria-hidden="true">{check.done ? <Icon name="check" size={12}/> : null}</span>
                <span className="home-check-text">
                  <strong>{check.label}</strong>
                  <span>{check.detail}</span>
                </span>
                <span className="home-check-action">{check.action}<Icon name="chevron" size={12}/></span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </HomeSection>
  );
}

