"use client";

/**
 * Approvals — the reviewer's inbox (GET /api/approvals-inbox): requests that
 * wait on the signed-in person, with due times from the organisation's
 * setting, an overdue mark and filters; administrators can see the whole
 * organisation. Below it, requests the person can follow but not decide
 * (their own, waiting on someone else). Selecting a row opens the trip, where
 * the decision is made.
 */

import { PriceDecisions } from "./travel-desk";
import { useEffect, useMemo, useState } from "react";
import type { Trip } from "@/lib/db/schema";
import { Avatar, Chip, Icon, Rand } from "./atoms";
import { useLiveTick } from "./live-refresh";
import { apiJson } from "./demo-context";
import { currentReviewer, stageLabel, workflowLabel } from "@/lib/travel/workflow-display";
import { fmtDayRange, fmtWaiting } from "./format";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { useAuth } from "./auth-context";

const isAwaitingDecision = (t: Trip) =>
  !["done", "cancelled"].includes(t.stage ?? "") &&
  t.stage !== "self-confirm" &&
  !["cancelled", "completed", "booked"].includes(t.status) &&
  (t.status === "awaiting-approval" || ["approve", "finance-approve"].includes(t.stage ?? ""));

export type InboxItem = {
  tripId: string; stage: string; roleLabel: string; round: number;
  approverId: string; approverName: string; ownerId: string; ownerName: string; travellerIds: string[];
  origin: string | null; destination: string; startDate?: string; endDate?: string;
  routeType: "single" | "dual" | "self"; amountZar: number;
  waitingSince: string; workingHoursWaited: number; dueAt: string | null; overdue: boolean; overdueWorkingHours: number; reminderSentAt: string | null;
};
type Inbox = { items: InboxItem[]; counts: { total: number; overdue: number }; sla: { enabled: boolean; workingHours: number | null } | null; now: string };
type Filters = { overdue: "" | "true" | "false"; min: string; max: string; traveller: string; routeType: "" | "single" | "dual" | "self" };
const NO_FILTERS: Filters = { overdue: "", min: "", max: "", traveller: "", routeType: "" };

const hoursText = (h: number) => fmtWaiting(h);
const dueText = (iso: string) => new Date(iso).toLocaleString("en-ZA", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });
// The same words as the trip page's workflow label (workflowLabel), on every row and in the filter.
const ROUTE_TEXT: Record<string, string> = { single: "Manager approval", dual: "Two-step approval", self: "Self-service travel" };
/** Outside policy (a reason was given, or the cart is not within policy). */
const policyException = (trip?: Trip) => Boolean(trip && (trip.policyJustification || (trip.policy && trip.policy.outcome !== "within")));

function amountProblem(f: Filters): string | null {
  const bad = (v: string) => v.trim() !== "" && (!Number.isFinite(Number(v)) || Number(v) < 0);
  if (bad(f.min) || bad(f.max)) return "Amounts must be numbers of 0 or more, in rand.";
  if (f.min.trim() && f.max.trim() && Number(f.min) > Number(f.max)) return "The lowest amount must not be above the highest.";
  return null;
}

function query(f: Filters, orgScope: boolean): string {
  const q = new URLSearchParams();
  if (f.overdue) q.set("overdue", f.overdue);
  if (f.min.trim()) q.set("minAmount", String(Number(f.min)));
  if (f.max.trim()) q.set("maxAmount", String(Number(f.max)));
  if (f.traveller) q.set("traveller", f.traveller);
  if (f.routeType) q.set("routeType", f.routeType);
  if (orgScope) q.set("scope", "org");
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const LiveApprovalsQueue = ({ onOpenTrip, onNavigate }: { onOpenTrip: (id: string) => void; onNavigate?: (id: string) => void }) => {
  const [trips, setTrips] = useState<Trip[] | null>(null);
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [orgScope, setOrgScope] = useState(false);
  const [owners, setOwners] = useState<Array<{ id: string; name: string }>>([]);
  const { sessionRequired, isCurrentUser, user } = useAuth();
  const isAdmin = sessionRequired && user?.role === "admin";
  const live = useLiveTick();
  const problem = amountProblem(draft);
  const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);

  useEffect(() => {
    let dead = false;
    setError(null);
    Promise.all([
      apiJson<{ trips?: Trip[] }>("/api/trips"),
      apiJson<Inbox>(`/api/approvals-inbox${query(filters, isAdmin && orgScope)}`),
    ])
      .then(([j, box]) => {
        if (dead) return;
        setTrips((j.trips ?? []).filter(isAwaitingDecision));
        setInbox(box);
        if (!filtered) {
          const seen = new Map<string, string>();
          for (const item of box.items) seen.set(item.ownerId, item.ownerName);
          setOwners([...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)));
        }
      })
      .catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload, live, filters, orgScope, isAdmin, filtered]);

  const tripById = useMemo(() => new Map((trips ?? []).map((t) => [t.id, t])), [trips]);
  const inboxIds = new Set((inbox?.items ?? []).map((i) => i.tripId));
  // Requests the person can see but that wait on someone else (e.g. their own).
  const following = (trips ?? []).filter((t) => !inboxIds.has(t.id));
  const others = filtered ? [] : sessionRequired ? following.filter((t) => !isCurrentUser(currentReviewer(t)?.actorId)) : following;
  const loaded = trips != null && inbox != null;
  const awaiting = (inbox?.items.length ?? 0) + others.length;
  const mineCount = (inbox?.items ?? []).filter((i) => !sessionRequired || isCurrentUser(i.approverId)).length;

  const apply = () => { if (!problem) setFilters(draft); };
  // Filters apply as they change; typed amounts after a short pause, and only when they make sense.
  useEffect(() => {
    if (problem || JSON.stringify(draft) === JSON.stringify(filters)) return;
    const timer = window.setTimeout(() => setFilters(draft), draft.min !== filters.min || draft.max !== filters.max ? 500 : 0);
    return () => window.clearTimeout(timer);
  }, [draft, filters, problem]);
  const clear = () => { setDraft(NO_FILTERS); setFilters(NO_FILTERS); };

  return (
    <div className="page">
      <PageHeader section="Work" title="Approvals queue">
        {loaded && <Chip tone={awaiting > 0 ? "amber" : "savanna"}>{awaiting} awaiting</Chip>}
        {loaded && sessionRequired && mineCount > 0 && <Chip>{mineCount} yours to decide</Chip>}
        {loaded && (inbox?.counts.overdue ?? 0) > 0 && <Chip tone="rose" dot>{inbox!.counts.overdue} overdue</Chip>}
      </PageHeader>

      <div className="page-scroll">
        <div className="page-content">
          <PriceDecisions onOpenTrip={onOpenTrip}/>
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {!loaded && error == null && <PageLoading label="Loading queue…"/>}

          {loaded && (
            <form className="inbox-filters" aria-label="Filter approvals" onSubmit={(e) => { e.preventDefault(); apply(); }}>
              <label><span>Due</span>
                <select className="input" value={draft.overdue} onChange={(e) => setDraft({ ...draft, overdue: e.target.value as Filters["overdue"] })}>
                  <option value="">Any</option><option value="true">Overdue only</option><option value="false">Not overdue</option>
                </select>
              </label>
              <label><span>From (R)</span><input className="input" inputMode="decimal" value={draft.min} onChange={(e) => setDraft({ ...draft, min: e.target.value })} placeholder="0"/></label>
              <label><span>To (R)</span><input className="input" inputMode="decimal" value={draft.max} onChange={(e) => setDraft({ ...draft, max: e.target.value })} placeholder="Any"/></label>
              <label><span>Traveller or requester</span>
                <select className="input" value={draft.traveller} onChange={(e) => setDraft({ ...draft, traveller: e.target.value })}>
                  <option value="">Anyone</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
              </label>
              <label><span>Route</span>
                <select className="input" value={draft.routeType} onChange={(e) => setDraft({ ...draft, routeType: e.target.value as Filters["routeType"] })}>
                  <option value="">Any</option><option value="single">{ROUTE_TEXT.single}</option><option value="dual">{ROUTE_TEXT.dual}</option><option value="self">{ROUTE_TEXT.self}</option>
                </select>
              </label>
              {isAdmin && (
                <label className="inbox-scope"><input type="checkbox" checked={orgScope} onChange={(e) => setOrgScope(e.target.checked)}/> <span>Whole organisation</span></label>
              )}
              <div className="inbox-filter-actions">
                {(filtered || JSON.stringify(draft) !== JSON.stringify(NO_FILTERS)) && <button type="button" className="btn btn--ghost" onClick={clear}>Clear</button>}
              </div>
              {problem && <div className="admin-field-error inbox-filter-problem" role="alert">{problem}</div>}
            </form>
          )}

          {loaded && inbox && (!inbox.sla || !inbox.sla.enabled) && (
            <p className="inbox-sla-note" data-testid="inbox-sla-off">No due time is set for approvals{isAdmin ? "; set one under Administration → Approval policy." : "; your administrator can set one."} Requests are listed oldest first.</p>
          )}
          {loaded && inbox?.sla?.enabled && (
            <p className="inbox-sla-note">Due within {inbox.sla.workingHours} working hour{inbox.sla.workingHours === 1 ? "" : "s"} (weekdays, South African time, public holidays skipped). An overdue request gets one reminder e-mail; nothing is decided automatically.</p>
          )}

          {loaded && awaiting === 0 && !filtered && (
            <div className="page-empty">
              <Icon name="check" size={26} color="var(--savanna)"/>
              <p data-testid="empty-state">Nothing is waiting for a decision; new requests that need a manager or finance decision appear here.</p>
              {onNavigate && <button type="button" className="btn btn--secondary" onClick={() => onNavigate("trips")}>Open My Trips</button>}
            </div>
          )}
          {loaded && filtered && inbox!.items.length === 0 && (
            <div className="page-empty">
              <p data-testid="empty-state">No request matches these filters.</p>
              <button type="button" className="btn btn--secondary" onClick={clear}>Clear filters</button>
            </div>
          )}

          {loaded && inbox!.items.length > 0 && (
            <section aria-label={isAdmin && orgScope ? "Waiting across the organisation" : "Waiting for your decision"} data-testid="approvals-inbox">
              {sessionRequired && <h2 className="inbox-heading">{isAdmin && orgScope ? "Waiting across the organisation" : "Waiting for your decision"}</h2>}
              <div className="card list-card">
                {inbox!.items.map((item) => {
                  const trip = tripById.get(item.tripId);
                  const mine = !sessionRequired || isCurrentUser(item.approverId);
                  return (
                    <button key={`${item.tripId}-${item.stage}`} type="button" className={`list-row${item.overdue ? " is-overdue" : ""}`}
                      aria-label={`${mine ? "Review" : "Open"} ${item.destination || "trip"} ${item.tripId}`} onClick={() => onOpenTrip(item.tripId)}>
                      <div className="list-row-main">
                        <div className="list-row-eyebrow">
                          <span className="mono">{item.tripId}</span>
                          <Chip tone="brand">{ROUTE_TEXT[item.routeType] ?? (trip ? workflowLabel(trip) : item.routeType)}</Chip>
                          {policyException(trip) && <Chip tone="amber" dot>Outside policy</Chip>}
                          {item.overdue && <Chip tone="rose" dot>Overdue</Chip>}
                        </div>
                        <div className="list-row-title">{item.origin ? `${item.origin} → ` : ""}{item.destination || "—"}</div>
                        {trip && fmtDayRange(trip.startDate, trip.endDate) && <div className="list-row-dates">{fmtDayRange(trip.startDate, trip.endDate)}</div>}
                        {trip?.initialPrompt && <div className="list-row-sub list-row-clamp">{trip.initialPrompt}</div>}
                        <div className={`inbox-due${item.overdue ? " is-overdue" : ""}`} data-testid="inbox-due">
                          {item.dueAt
                            ? item.overdue ? <>Was due {dueText(item.dueAt)} · {hoursText(item.overdueWorkingHours)} late{item.reminderSentAt ? " · reminder sent" : ""}</> : <>Due {dueText(item.dueAt)}</>
                            : <>Waiting {hoursText(item.workingHoursWaited)}</>}
                          {" · "}requested by {item.ownerName}
                        </div>
                      </div>
                      <div className="list-row-meta">
                        <div className="list-row-person">
                          {!(sessionRequired && mine) && <Avatar name={item.approverName} size={28}/>}
                          <div>
                            <div className="list-row-person-name">{sessionRequired ? (mine ? "Your decision" : `Waiting on ${item.approverName}`) : item.approverName}</div>
                            <div className="list-row-sub">{item.roleLabel} · {item.travellerIds.length} traveller{item.travellerIds.length === 1 ? "" : "s"}</div>
                          </div>
                        </div>
                        <span className="list-row-amount"><Rand amount={item.amountZar}/></span>
                        <Icon name="chevron" size={14} color="var(--text-3)"/>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {loaded && others.length > 0 && (
            <section aria-label="Requests you are following" data-testid="approvals-following">
              {sessionRequired && <h2 className="inbox-heading">Waiting on someone else</h2>}
              <div className="card list-card">
                {others.map((trip) => {
                  const reviewer = currentReviewer(trip);
                  const travellers = trip.travellerIds?.length ?? 1;
                  const mine = sessionRequired && isCurrentUser(reviewer?.actorId);
                  return (
                    <button key={trip.id} type="button" className="list-row"
                      aria-label={`${sessionRequired && !mine ? "Open" : "Review"} ${trip.destination || "trip"} ${trip.id}`} onClick={() => onOpenTrip(trip.id)}>
                      <div className="list-row-main">
                        <div className="list-row-eyebrow"><span className="mono">{trip.id}</span><Chip tone="brand">{workflowLabel(trip)}</Chip>{policyException(trip) && <Chip tone="amber" dot>Outside policy</Chip>}</div>
                        <div className="list-row-title">{trip.origin ? `${trip.origin} → ` : ""}{trip.destination || "—"}</div>
                        {fmtDayRange(trip.startDate, trip.endDate) && <div className="list-row-dates">{fmtDayRange(trip.startDate, trip.endDate)}</div>}
                        {trip.initialPrompt && <div className="list-row-sub list-row-clamp">{trip.initialPrompt}</div>}
                      </div>
                      <div className="list-row-meta">
                        <div className="list-row-person">
                          {!mine && <Avatar name={reviewer?.actorName ?? trip.ownerId} size={28}/>}
                          <div>
                            <div className="list-row-person-name">{sessionRequired ? (mine ? "Your decision" : `Waiting on ${reviewer?.actorName ?? "the reviewer"}`) : reviewer?.actorName ?? "Manager review"}</div>
                            <div className="list-row-sub">{stageLabel(trip)} · {travellers} traveller{travellers === 1 ? "" : "s"}</div>
                          </div>
                        </div>
                        <span className="list-row-amount"><Rand amount={trip.totalZar}/></span>
                        <Icon name="chevron" size={14} color="var(--text-3)"/>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
