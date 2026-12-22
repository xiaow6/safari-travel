"use client";

/**
 * First sign-in checklist on Home (Navan study R10): three or four steps for
 * the person's role, each with an action that opens the right page. A step
 * is done when the data shows it (for example, the person owns a trip) or
 * once its action has been opened. The person can hide the list.
 *
 * Progress lives in this browser's localStorage for now (key
 * safiri.firstRun.v1.<userId>); it does not follow the person to another
 * browser until the profile has a field for it.
 */

import { useEffect, useState } from "react";
import type { Trip } from "@/lib/db/schema";
import { Chip, Icon } from "./atoms";
import { useAuth, type SessionUser } from "./auth-context";
import { apiJson } from "./demo-context";

type Step = { id: string; title: string; detail: string; action: string; target: string; auto?: boolean };
type Progress = { dismissed: boolean; opened: string[] };

const key = (userId: string) => `safiri.firstRun.v1.${userId}`;
const APPROVERS = new Set(["manager", "director", "executive"]);

function load(userId: string): Progress {
  try {
    const raw = window.localStorage.getItem(key(userId));
    const value = raw ? JSON.parse(raw) : null;
    if (value && typeof value === "object") return { dismissed: Boolean(value.dismissed), opened: Array.isArray(value.opened) ? value.opened.filter((x: unknown) => typeof x === "string") : [] };
  } catch { /* storage unavailable: start fresh */ }
  return { dismissed: false, opened: [] };
}
function save(userId: string, progress: Progress) {
  try { window.localStorage.setItem(key(userId), JSON.stringify(progress)); } catch { /* not saved; the list shows again next time */ }
}

export function stepsFor(user: SessionUser, trips: Trip[]): { title: string; steps: Step[] } {
  const mine = trips.filter((t) => t.ownerId === user.id);
  const ownsTrip = mine.some((t) => (t.pipeline ?? "booking") === "booking");
  const ownsClaim = mine.some((t) => t.pipeline === "expense");
  if (user.role === "admin") {
    return { title: "Set up Safiri for your organisation", steps: [
      { id: "people", title: "Add the people who travel and approve", detail: "Invite colleagues and set their managers.", action: "Open Users", target: "admin-users" },
      { id: "policy", title: "Save the approval policy", detail: "Who approves which trips, and up to what amount.", action: "Open Approval policy", target: "admin-policy" },
      { id: "limits", title: "Set hotel caps and restricted destinations", detail: "Nightly limits by city and season; places that are blocked or need an extra approval.", action: "Open Hotel caps", target: "admin-hotel-caps" },
      { id: "notify", title: "Check that notifications go out", detail: "See queued, sent and failed e-mails.", action: "Open Notifications", target: "admin-notifications" },
      { id: "readiness", title: "Check the organisation is ready for a pilot", detail: "Sign-in, mail, backups, approvers and the travel desk, with what to fix.", action: "Open Pilot readiness", target: "admin-readiness" },
    ] };
  }
  if (user.role === "finance") {
    const reconciled = trips.some((t) => t.pipeline === "expense" && t.stage === "done");
    return { title: "Your first week in finance", steps: [
      { id: "review", title: "Decide the receipts that need you", detail: "Receipts that match an expense rule wait for finance; the rest pass automatically.", action: "Open Expense review", target: "expense-review" },
      { id: "reconcile", title: "Take a claim through to the ledger", detail: "VAT summary, then the simulated journal.", action: "Open Expenses", target: "expenses", auto: reconciled },
      { id: "reports", title: "Look at spend and compliance", detail: "Spend by month, cost centre and supplier; B-BBEE share; claimable VAT.", action: "Open Reports", target: "reports" },
    ] };
  }
  if (APPROVERS.has(user.role)) {
    const decided = trips.some((t) => (t.approvals ?? []).some((a) => a.approverId === user.id));
    return { title: "Getting started as an approver", steps: [
      { id: "queue", title: "See what is waiting for you", detail: "Requests from your team, oldest first.", action: "Open Approvals", target: "approvals" },
      { id: "decide", title: "Decide a request", detail: "Approve, or decline with a note the traveller sees.", action: "Open Approvals", target: "approvals", auto: decided },
      { id: "plan", title: "Plan your own trip", detail: "Describe it; Safiri prepares the options and the approval.", action: "Plan a trip", target: "hub", auto: ownsTrip },
    ] };
  }
  return { title: "Getting started", steps: [
    { id: "plan", title: "Plan your first trip", detail: "Describe where and when; Safiri prepares the options and sends it for approval.", action: "Plan a trip", target: "hub", auto: ownsTrip },
    { id: "follow", title: "Follow it to booking", detail: "My Trips shows who it waits on and what happens next.", action: "Open My Trips", target: "trips" },
    { id: "reconcile", title: "Reconcile expenses after you travel", detail: "Open the booked trip and select Reconcile expenses.", action: "Open My Trips", target: "trips", auto: ownsClaim },
    { id: "answer", title: "Answer finance's questions", detail: "Finance may ask about a receipt; your answer goes straight back to them.", action: "Open Expense questions", target: "expense-review" },
  ] };
}

/**
 * U20: what the organisation's data already shows as done. The server's
 * progress (`gettingStarted.done` on GET /api/auth/me, organisation parcel O6)
 * wins when present; until then an administrator's steps are read from the
 * admin pages' own data.
 */
function useDoneFromData(user: SessionUser): Set<string> {
  const { me } = useAuth();
  const fromServer = (me as unknown as { gettingStarted?: { done?: unknown } }).gettingStarted?.done;
  const serverDone = Array.isArray(fromServer) ? fromServer.filter((x): x is string => typeof x === "string") : null;
  const [found, setFound] = useState<string[]>([]);
  useEffect(() => {
    if (serverDone || user.role !== "admin") return;
    let dead = false;
    const ok = <T,>(p: Promise<T>) => p.catch(() => null);
    Promise.all([
      ok(apiJson<{ total: number }>("/api/admin/users?status=active&pageSize=1")),
      ok(apiJson<{ configured: boolean }>("/api/admin/approval-policy")),
      ok(apiJson<{ configured?: boolean; defaultNightlyCapZar?: number | null; rows?: unknown[] }>("/api/admin/hotel-caps")),
      ok(apiJson<{ total?: number }>("/api/admin/notifications?page=1&pageSize=1")),
    ]).then(([users, policy, caps, notes]) => {
      if (dead) return;
      setFound([
        ...((users?.total ?? 0) > 1 ? ["people"] : []),
        ...(policy?.configured ? ["policy"] : []),
        ...(caps && (caps.configured || caps.defaultNightlyCapZar != null || (caps.rows?.length ?? 0) > 0) ? ["limits"] : []),
        ...((notes?.total ?? 0) > 0 ? ["notify"] : []),
      ]);
    });
    return () => { dead = true; };
    // serverDone is derived from me; its presence is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id, user.role, Boolean(serverDone)]);
  return new Set(serverDone ?? found);
}

export function FirstRunChecklist({ user, trips, onNavigate }: { user: SessionUser; trips: Trip[]; onNavigate: (id: string) => void }) {
  const [progress, setProgress] = useState<Progress | null>(null);
  useEffect(() => { setProgress(load(user.id)); }, [user.id]);
  const fromData = useDoneFromData(user);
  if (!progress || progress.dismissed) return null;
  const { title, steps } = stepsFor(user, trips);
  const isDone = (s: Step) => Boolean(s.auto) || fromData.has(s.id) || progress.opened.includes(s.id);
  const done = steps.filter(isDone).length;
  const update = (next: Progress) => { setProgress(next); save(user.id, next); };
  const open = (s: Step) => {
    if (!progress.opened.includes(s.id)) update({ ...progress, opened: [...progress.opened, s.id] });
    onNavigate(s.target);
  };

  return (
    <section className="card first-run" aria-labelledby="first-run-title" data-testid="first-run-checklist">
      <div className="first-run-head">
        <h2 id="first-run-title">{title}</h2>
        <Chip tone={done === steps.length ? "savanna" : "brand"}>{done} of {steps.length} done</Chip>
        <div style={{ flex: 1 }}/>
        <button type="button" className="btn btn--ghost" onClick={() => update({ ...progress, dismissed: true })}>{done === steps.length ? "Close" : "Hide this checklist"}</button>
      </div>
      <ol className="first-run-steps">
        {steps.map((s, i) => {
          const complete = isDone(s);
          return (
            <li key={s.id} className={complete ? "is-done" : undefined}>
              <span className="first-run-mark" aria-hidden="true">{complete ? <Icon name="check" size={12}/> : i + 1}</span>
              <div className="first-run-text">
                <strong>{s.title}</strong>
                <span>{s.detail}</span>
              </div>
              <span className="sr-only">{complete ? "Done" : "Not done"}</span>
              <button type="button" className={complete ? "btn btn--ghost" : "btn btn--secondary"} onClick={() => open(s)} aria-label={`Step ${i + 1}: ${s.title}`}>{s.action}</button>
            </li>
          );
        })}
      </ol>
      <p className="first-run-note">This list remembers your progress in this browser only.</p>
    </section>
  );
}
