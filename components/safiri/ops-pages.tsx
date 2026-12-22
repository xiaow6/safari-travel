"use client";

/**
 * Round 11:
 *   W2 WhoIsTravellingPage   GET /api/travelling (G3) — who is away, grouped by city
 *   W3 FeedbackButton        POST /api/feedback (G4) — a note from any page
 *      AdminFeedbackPage     GET /api/admin/feedback, PATCH /api/admin/feedback/{id}
 * Required sign-in only; the demonstration shows none of these.
 */

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Chip, Icon, RunDot } from "./atoms";
import { ApiError, apiJson } from "./demo-context";
import { useAuth } from "./auth-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { formatDateTime } from "./admin-shared";
import { fmtDay, fmtDayRange } from "./format";
import { mayUseTravelDesk } from "./travel-desk";

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/* ---------- W2: who is travelling ---------- */

const TRAVELLING_ROLES = new Set(["admin", "finance", "travel_manager", "manager", "director", "executive"]);
export const maySeeTravelling = (user: unknown) => {
  const u = user as { role?: string } | null | undefined;
  return Boolean(u && (TRAVELLING_ROLES.has(u.role ?? "") || mayUseTravelDesk(u)));
};

type Traveller = {
  userId: string; name: string; department: string | null; tripId: string; origin: string; originName: string | null;
  destination: string; destinationName: string | null; startDate: string; endDate: string;
  bookingStatus: "awaiting-approval" | "approved" | "booked" | "issued" | "completed"; isOwner: boolean; ownerName: string;
};
type Travelling = { from: string; to: string; scope: "organisation" | "reports"; people: number; trips: number; travellers: Traveller[] };
const STATUS: Record<Traveller["bookingStatus"], { label: string; tone: "amber" | "brand" | "savanna" | undefined }> = {
  "awaiting-approval": { label: "Waiting for approval", tone: "amber" },
  approved: { label: "Approved", tone: "brand" },
  booked: { label: "Booked", tone: "savanna" },
  issued: { label: "Tickets issued", tone: "savanna" },
  completed: { label: "Completed", tone: undefined },
};
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function WhoIsTravellingPage({ onOpenTrip }: { onOpenTrip: (id: string) => void }) {
  const { user } = useAuth();
  // "Today" is the server's business day (the demo calendar in a rehearsal), learnt from the first answer.
  const [today, setToday] = useState<string | null>(null);
  const [range, setRange] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [applied, setApplied] = useState<{ from: string; to: string } | null>(null);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | "booked">("all");
  const [data, setData] = useState<Travelling | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const problem = !today ? null : !range.from || !range.to ? "Choose both days." : range.from > range.to ? "The first day must be on or before the last day."
    : (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 > 92 ? "Choose a period of at most 92 days." : null;
  useEffect(() => {
    if (!today || problem || (applied && applied.from === range.from && applied.to === range.to)) return;
    const t = window.setTimeout(() => setApplied(range), 250);
    return () => window.clearTimeout(t);
  }, [range, problem, today, applied]);
  const [query, setQuery] = useState("");
  useEffect(() => { const t = window.setTimeout(() => setQuery(q.trim()), 350); return () => window.clearTimeout(t); }, [q]);

  useEffect(() => {
    let dead = false;
    setError(null);
    // First load: no dates, so the server answers for its own today.
    const params = new URLSearchParams({ ...(applied ? { from: applied.from, to: applied.to } : {}), status, ...(query ? { q: query } : {}) });
    apiJson<Travelling>(`/api/travelling?${params}`).then((j) => {
      if (dead) return;
      setData(j);
      if (!applied) {
        // Learn today from the server, then widen to a week.
        setToday(j.from);
        const week = { from: j.from, to: addDays(j.from, 7) };
        setRange(week);
        setApplied(week);
      }
    }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [applied, query, status, reload]);

  const groups = useMemo(() => {
    const by = new Map<string, Traveller[]>();
    for (const t of data?.travellers ?? []) {
      const city = t.destinationName ?? t.destination;
      by.set(city, [...(by.get(city) ?? []), t]);
    }
    return [...by.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  }, [data]);
  // Finance sees who is away (duty of care) but does not open booking trips; everyone else here may.
  const mayOpen = user?.role !== "finance" || mayUseTravelDesk(user);

  return (
    <div className="page">
      <PageHeader section="Work" title="Who is travelling">
        {data && <Chip>{data.people} {data.people === 1 ? "person" : "people"} · {data.trips} trip{data.trips === 1 ? "" : "s"}</Chip>}
        {data?.scope === "reports" && <Chip tone="brand">Your reporting line</Chip>}
      </PageHeader>
      <div className="page-scroll"><div className="page-content admin-content">
        <p className="admin-intro">People away in the period, by destination: approved, booked and waiting trips. No amounts and no personal profile details.</p>
        <form className="inbox-filters travelling-filters" aria-label="Period and filters" onSubmit={(e) => e.preventDefault()}>
          <label><span>From</span><input type="date" className="input" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })}/></label>
          <label><span>To</span><input type="date" className="input" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })}/></label>
          <div className="inbox-filter-actions">
            <button type="button" className="btn btn--ghost" disabled={!today} onClick={() => today && setRange({ from: today, to: today })}>Today</button>
            <button type="button" className="btn btn--ghost" disabled={!today} onClick={() => today && setRange({ from: today, to: addDays(today, 7) })}>Next 7 days</button>
            <button type="button" className="btn btn--ghost" disabled={!today} onClick={() => today && setRange({ from: today, to: addDays(today, 30) })}>Next 30 days</button>
          </div>
          <label><span>Show</span>
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value as "all" | "booked")}><option value="all">All trips</option><option value="booked">Booked only</option></select>
          </label>
          <label className="audit-search"><span>Search</span><input className="input" type="search" value={q} placeholder="Name, department or city" onChange={(e) => setQ(e.target.value)}/></label>
          {problem && <div className="admin-field-error inbox-filter-problem" role="alert">{problem}</div>}
        </form>
        {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
        {!data && error == null && <PageLoading label="Loading who is travelling…"/>}
        {data && groups.length === 0 && (
          <div className="card admin-card travelling-empty" data-testid="travelling-empty">
            <span className="admin-muted">No one is travelling {data.from === data.to ? `on ${fmtDay(data.from)}` : `between ${fmtDay(data.from)} and ${fmtDay(data.to)}`}.</span>
            {today && !(range.from === today && range.to === addDays(today, 30)) && (
              <button type="button" className="btn btn--secondary" onClick={() => setRange({ from: today, to: addDays(today, 30) })}>Show the next 30 days</button>
            )}
          </div>
        )}
        {data && groups.map(([city, people]) => (
          <section key={city} className="card admin-table travelling-city" aria-label={`In ${city}`} data-testid="travelling-city">
            <div className="admin-table-head"><h2 className="caps-title">{city}</h2><span className="admin-muted">{people.length} {people.length === 1 ? "person" : "people"}</span></div>
            <table className="admin-grid-table">
              <thead><tr><th scope="col">Person</th><th scope="col">Department</th><th scope="col">From</th><th scope="col">Dates</th><th scope="col">Status</th><th scope="col">Trip</th></tr></thead>
              <tbody>
                {people.map((t) => (
                  <tr key={`${t.tripId}:${t.userId}`}>
                    <th scope="row">{t.name}{!t.isOwner && <small className="admin-cell-sub">on {t.ownerName}&apos;s trip</small>}</th>
                    <td>{t.department ?? "—"}</td>
                    <td>{t.originName ?? t.origin}</td>
                    <td className="tnum">{fmtDayRange(t.startDate, t.endDate)}</td>
                    <td><Chip tone={STATUS[t.bookingStatus]?.tone} dot>{STATUS[t.bookingStatus]?.label ?? t.bookingStatus}</Chip></td>
                    <td>{mayOpen ? <button type="button" className="link-button mono" onClick={() => onOpenTrip(t.tripId)}>{t.tripId}</button> : <span className="mono admin-muted">{t.tripId}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div></div>
    </div>
  );
}

/* ---------- W3: feedback ---------- */

/** "Feedback" in the shell: a short note with the current page (and trip). */
export function FeedbackButton() {
  const { sessionRequired, user } = useAuth();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (open) ref.current?.focus(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!sessionRequired || !user) return null;
  const hash = typeof window === "undefined" ? "" : window.location.hash.slice(1);
  const page = hash || "home";
  const tripId = page.startsWith("trip/") ? decodeURIComponent(page.slice(5)) : null;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if ([...t].length < 3) { setResult({ ok: false, message: "Write at least a few words." }); return; }
    setBusy(true); setResult(null);
    try {
      await apiJson("/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page, text: t, ...(tripId ? { tripId } : {}) }) });
      setText("");
      setResult({ ok: true, message: "Thank you. Your note went to your administrator, with the page you were on." });
    } catch (err) {
      setResult({ ok: false, message: err instanceof ApiError && err.status === 429 ? "You have sent several notes in a short time. Please try again in a few minutes." : errText(err, "The note could not be sent.") });
    } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" className="shell-feedback" onClick={() => { setOpen((v) => !v); setResult(null); }} aria-expanded={open} data-testid="feedback-button">
        <Icon name="mail" size={13}/> <span>Feedback</span>
      </button>
      {open && (
        <div className="feedback-pop card" role="dialog" aria-label="Send feedback" data-testid="feedback-dialog">
          <form onSubmit={send}>
            <div className="feedback-head"><strong>Feedback about Safiri</strong><button type="button" className="btn btn--ghost" aria-label="Close" onClick={() => setOpen(false)}><Icon name="x" size={12}/></button></div>
            <label htmlFor="feedback-text" className="sr-only">Your note</label>
            <textarea id="feedback-text" ref={ref} className="input" rows={4} maxLength={2000} value={text} placeholder="What worked, what did not, what you expected…" onChange={(e) => { setText(e.target.value); setResult(null); }}/>
            <p className="admin-muted feedback-context">Sent with: this page ({tripId ? <span className="mono">{tripId}</span> : page.replace(/-/g, " ")}). Your administrator sees your name.</p>
            {result && <div role={result.ok ? "status" : "alert"} className={result.ok ? "admin-saved" : "login-alert"}><Icon name={result.ok ? "check" : "alert"} size={14}/><div>{result.message}</div></div>}
            <div className="admin-actions"><button type="submit" className="btn btn--primary" disabled={busy || !text.trim()}>{busy ? <RunDot color="currentColor"/> : null} Send note</button></div>
          </form>
        </div>
      )}
    </>
  );
}

type Note = {
  id: string; userId: string; userName: string; page: string; text: string; tripId: string | null; at: string;
  handled: boolean; handledAt: string | null; handledBy: string | null; handledByName: string | null; handledNote: string | null;
};
type NotePage = { notes: Note[]; page: number; pageSize: number; total: number; counts: { open: number; handled: number } };

export function AdminFeedbackPage({ onOpenTrip }: { onOpenTrip: (id: string) => void }) {
  const [state, setState] = useState<"open" | "handled" | "all">("open");
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [data, setData] = useState<NotePage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => { const t = window.setTimeout(() => { setQuery(q.trim()); setPage(1); }, 350); return () => window.clearTimeout(t); }, [q]);
  useEffect(() => {
    let dead = false;
    setError(null);
    const params = new URLSearchParams({ state, page: String(page), pageSize: "25", ...(query ? { q: query } : {}) });
    apiJson<NotePage>(`/api/admin/feedback?${params}`).then((j) => { if (!dead) setData(j); }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [state, page, query, reload]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <div className="page">
      <PageHeader section="Administration · System" title="Feedback">
        {data && data.counts.open > 0 && <Chip tone="amber" dot>{data.counts.open} open</Chip>}
      </PageHeader>
      <div className="page-scroll"><div className="page-content admin-content">
        <p className="admin-intro">Notes people sent with the Feedback button, with the page they were on. Mark a note handled once you have dealt with it.</p>
        <div className="desk-tools">
          <div className="admin-segmented" role="tablist" aria-label="Which notes">
            {(["open", "handled", "all"] as const).map((s) => (
              <button key={s} type="button" role="tab" aria-selected={state === s} className={state === s ? "is-active" : undefined} onClick={() => { setState(s); setPage(1); }}>
                {s === "open" ? "Open" : s === "handled" ? "Handled" : "All"}{data && s !== "all" ? ` (${data.counts[s]})` : ""}
              </button>
            ))}
          </div>
          <input className="input desk-search" type="search" aria-label="Search notes" placeholder="Name, page or words" value={q} onChange={(e) => setQ(e.target.value)}/>
        </div>
        {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
        {!data && error == null && <PageLoading label="Loading feedback…"/>}
        {data && (
          <section className="card admin-table" aria-label="Feedback notes" data-testid="feedback-notes">
            <ul className="feedback-list">
              {data.notes.map((n) => <FeedbackRow key={n.id} note={n} onOpenTrip={onOpenTrip} onChanged={() => setReload((x) => x + 1)}/>)}
              {data.notes.length === 0 && <li className="admin-muted">{state === "open" ? "No open notes." : "No notes."}</li>}
            </ul>
            <div className="admin-pager">
              <span>{data.total} note{data.total === 1 ? "" : "s"}</span>
              <button type="button" className="btn btn--secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <button type="button" className="btn btn--secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          </section>
        )}
      </div></div>
    </div>
  );
}

function FeedbackRow({ note: n, onOpenTrip, onChanged }: { note: Note; onOpenTrip: (id: string) => void; onChanged: () => void }) {
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const toggle = async () => {
    setBusy(true); setProblem(null);
    try {
      await apiJson(`/api/admin/feedback/${encodeURIComponent(n.id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ handled: !n.handled, ...(!n.handled && reply.trim() ? { note: reply.trim() } : {}) }) });
      onChanged();
    } catch (err) { setProblem(errText(err, "It could not be saved.")); } finally { setBusy(false); }
  };
  return (
    <li className={`feedback-note${n.handled ? " is-handled" : ""}`} data-testid="feedback-note">
      <div className="feedback-note-head">
        <strong>{n.userName}</strong>
        <span className="admin-muted">{formatDateTime(n.at)} · on {n.tripId ? <button type="button" className="link-button mono" onClick={() => onOpenTrip(n.tripId!)}>{n.tripId}</button> : <span className="mono">{n.page}</span>}</span>
        {n.handled && <Chip tone="savanna" dot>Handled{n.handledByName ? ` by ${n.handledByName}` : ""}</Chip>}
      </div>
      <p className="feedback-note-text">{n.text}</p>
      {n.handled && n.handledNote && <p className="admin-muted">Note: {n.handledNote}</p>}
      <div className="feedback-note-actions">
        {!n.handled && <input className="input" aria-label={`What was done about ${n.userName}'s note`} placeholder="What was done (optional)" value={reply} maxLength={500} onChange={(e) => setReply(e.target.value)}/>}
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void toggle()}>{n.handled ? "Mark as open again" : "Mark handled"}</button>
      </div>
      {problem && <div className="field-error" role="alert">{problem}</div>}
    </li>
  );
}

/* ---------- Round 12b: pilot readiness (GET /api/admin/pilot-readiness; org-admin.md "Round 12" O4) ---------- */

type ReadinessStatus = "ok" | "warning" | "action" | "unknown";
type ReadinessCheck = { id: string; title: string; status: ReadinessStatus; detail: string; action: string | null; people?: Array<{ id: string; name: string; reason: string }>; count?: number };
type PilotReadiness = { generatedAt: string; ready: boolean; counts: Record<ReadinessStatus, number>; checks: ReadinessCheck[] };

const STATUS_TEXT: Record<ReadinessStatus, string> = { ok: "Ready", warning: "Check", action: "Needs action", unknown: "Cannot check" };
const STATUS_TONE: Record<ReadinessStatus, string | undefined> = { ok: "savanna", warning: "amber", action: "rose", unknown: undefined };
/** Where an administrator fixes each line. */
const CHECK_PAGE: Record<string, { target: string; label: string }> = {
  "sign-in": { target: "admin-organisation", label: "Open Organisation" },
  mail: { target: "admin-notifications", label: "Open Notifications" },
  "privacy-notice": { target: "admin-users", label: "Open Users" },
  approvers: { target: "admin-users", label: "Open Users" },
  "base-city": { target: "admin-organisation", label: "Open Organisation" },
  "travel-desk": { target: "admin-users", label: "Open Users" },
};

export function AdminReadinessPage({ onNavigate }: { onNavigate: (id: string) => void }) {
  const [data, setData] = useState<PilotReadiness | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [mail, setMail] = useState<{ busy: boolean; text: string | null; failed: boolean }>({ busy: false, text: null, failed: false });
  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<PilotReadiness>("/api/admin/pilot-readiness").then((j) => { if (!dead) setData(j); }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload]);
  const sendTest = async () => {
    setMail({ busy: true, text: null, failed: false });
    try {
      const j = await apiJson<{ queued: boolean; to: string }>("/api/admin/pilot-readiness/test-email", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      setMail({ busy: false, failed: false, text: `A test message is queued for ${j.to}. The mail line below follows it: sent, or the reason it failed.` });
      setReload((n) => n + 1);
    } catch (e) {
      setMail({ busy: false, failed: true, text: e instanceof ApiError ? e.message : "The test message could not be queued." });
    }
  };
  return (
    <div className="page">
      <PageHeader section="Administration · System" title="Pilot readiness">
        {data && (data.ready ? <Chip tone="savanna" dot>Ready for the pilot</Chip> : <Chip tone="rose" dot>{data.counts.action} to fix</Chip>)}
      </PageHeader>
      <div className="page-scroll"><div className="page-content admin-content">
        <p className="admin-intro">What Safiri can check before real travellers use it. A line marked Needs action blocks the pilot; Check is worth a look. Nothing on this page changes a setting.</p>
        <div className="desk-tools">
          <button type="button" className="btn btn--secondary" onClick={() => void sendTest()} disabled={mail.busy} data-testid="readiness-test-email">
            <Icon name="mail" size={12}/> {mail.busy ? "Queuing…" : "Send me a test e-mail"}
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => setReload((n) => n + 1)}><Icon name="refresh" size={12}/> Check again</button>
          {data && <span className="admin-muted">Checked {formatDateTime(data.generatedAt)}</span>}
        </div>
        {mail.text && <div role={mail.failed ? "alert" : "status"} className={mail.failed ? "login-alert" : "admin-saved"} data-testid="readiness-test-email-result">{mail.text}</div>}
        {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
        {!data && error == null && <PageLoading label="Checking…"/>}
        {data && (
          <section className="card readiness-list" aria-label="Readiness checks" data-testid="readiness-checks">
            <ul>
              {data.checks.map((c) => (
                <li key={c.id} className={`is-${c.status}`} data-testid="readiness-check" data-check={c.id} data-status={c.status}>
                  <div className="readiness-line">
                    <Chip tone={STATUS_TONE[c.status]} dot>{STATUS_TEXT[c.status]}</Chip>
                    <strong>{c.title}</strong>
                    {CHECK_PAGE[c.id] && c.status !== "ok" && (
                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => onNavigate(CHECK_PAGE[c.id].target)}>{CHECK_PAGE[c.id].label}</button>
                    )}
                  </div>
                  <p>{c.detail}</p>
                  {c.action && <p className="readiness-action"><Icon name="arrow" size={11}/> {c.action}</p>}
                  {c.people && c.people.length > 0 && (
                    <details>
                      <summary>{(c.count ?? c.people.length) === 1 ? "1 person" : `${c.count ?? c.people.length} people`}{c.count && c.count > c.people.length ? ` (first ${c.people.length} shown)` : ""}</summary>
                      <ul className="readiness-people">{c.people.map((p) => <li key={p.id}><strong>{p.name}</strong> <span className="admin-muted">{p.reason}</span></li>)}</ul>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div></div>
    </div>
  );
}
