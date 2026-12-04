"use client";

/**
 * Administration → Notifications: the organisation's e-mail outbox
 * (GET /api/admin/notifications), newest first, filtered by delivery state,
 * with retry for failed or suppressed messages
 * (POST /api/admin/notifications/{id}/retry). Message bodies are not shown.
 */

import { useEffect, useState } from "react";
import { Chip, Icon, RunDot } from "./atoms";
import { apiJson } from "./demo-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { formatDateTime } from "./admin-shared";

type Status = "pending" | "sending" | "sent" | "failed" | "suppressed";
type Notification = {
  id: string; kind: string; status: Status; to: string; recipientId: string; tripId: string; auditId: string; subject: string;
  attempts: number; nextAttemptAt: string | null; lastError: string | null; transport: "smtp" | "log" | null; manualRetries: number;
  createdAt: string; updatedAt: string; sentAt: string | null;
};
type Page = { counts: Record<Status, number>; total: number; page: number; pageSize: number; notifications: Notification[] };

const PAGE_SIZE = 25;
const STATUS: Record<Status, { label: string; tone?: string; help: string }> = {
  pending: { label: "Queued", tone: "amber", help: "Waiting to be sent; failed attempts are retried automatically." },
  sending: { label: "Sending", tone: "brand", help: "Being handed to the mail server now." },
  sent: { label: "Sent", tone: "savanna", help: "Accepted by the mail server, or written to the server log when no mail server is set up." },
  failed: { label: "Failed", tone: "rose", help: "Every automatic attempt failed. Check the error, then retry." },
  suppressed: { label: "Not sent", help: "The address is not on this environment's allow-list, so nothing was sent." },
};
const KIND: Record<string, string> = {
  "approval-request": "Decision needed",
  "approval-result": "Decision made",
  "booking-confirmed": "Booking confirmed",
  "action-needed": "Action needed",
};
const FILTERS: Array<Status | "all"> = ["all", "pending", "failed", "suppressed", "sent", "sending"];

export const AdminNotificationsPage = ({ onOpenTrip }: { onOpenTrip: (id: string) => void }) => {
  const [status, setStatus] = useState<Status | "all">("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let dead = false;
    setError(null);
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), ...(status === "all" ? {} : { status }) });
    apiJson<Page>(`/api/admin/notifications?${query}`).then((j) => { if (!dead) setData(j); }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [status, page, reload]);

  const retry = async (row: Notification) => {
    setRetrying(row.id);
    setNotice(null);
    try {
      await apiJson(`/api/admin/notifications/${encodeURIComponent(row.id)}/retry`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      setNotice({ ok: true, text: `Queued again: “${row.subject}” to ${row.to}. It is sent within a few seconds${row.status === "suppressed" ? ", unless the address is still outside the allow-list" : ""}.` });
      setReload((n) => n + 1);
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : "The message could not be queued again." });
    } finally {
      setRetrying(null);
    }
  };

  const total = data?.counts ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const first = data && data.total ? (data.page - 1) * PAGE_SIZE + 1 : 0;
  const last = data ? Math.min(data.total, data.page * PAGE_SIZE) : 0;

  return (
    <div className="page">
      <PageHeader section="Administration" title="Notifications">
        {data && (data.counts.failed > 0
          ? <Chip tone="rose" dot>{data.counts.failed} failed</Chip>
          : <Chip tone="savanna" dot>No failures</Chip>)}
      </PageHeader>
      <div className="page-scroll">
        <div className="page-content admin-content">
          <p className="admin-intro">
            E-mails Safiri sends when a decision is needed or made, a booking is confirmed, or a traveller has to act. Delivery is retried automatically; this page shows each message&apos;s state. Message text is not shown here.
          </p>
          <div className="admin-toolbar">
            <div className="admin-segmented" role="group" aria-label="Delivery state">
              {FILTERS.map((key) => (
                <button key={key} type="button" aria-pressed={status === key} className={status === key ? "is-active" : undefined} onClick={() => { setStatus(key); setPage(1); }}>
                  {key === "all" ? "All" : STATUS[key].label} <span className="review-count">{key === "all" ? total : data?.counts[key] ?? 0}</span>
                </button>
              ))}
            </div>
            <button type="button" className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}><Icon name="refresh" size={12}/> Refresh</button>
          </div>
          {status !== "all" && <p className="admin-help" style={{margin: "0 0 10px"}}>{STATUS[status].help}</p>}
          {notice && <div role={notice.ok ? "status" : "alert"} className={notice.ok ? "admin-saved" : "login-alert"} style={{marginBottom: 12}}><Icon name={notice.ok ? "check" : "alert"} size={14}/><div><strong>{notice.text}</strong></div></div>}
          {error != null && <PageError error={error} onRetry={() => setReload((n) => n + 1)}/>}
          {data == null && error == null && <PageLoading label="Loading notifications…"/>}
          {data && data.notifications.length === 0 && (
            <div className="card review-empty">
              <p>{status === "all"
                ? "No e-mails yet. One is queued when a trip needs a decision, a decision is made, or a booking is confirmed."
                : `No ${STATUS[status].label.toLowerCase()} e-mails.`}</p>
              {status !== "all"
                ? <button type="button" className="btn btn--secondary" onClick={() => { setStatus("all"); setPage(1); }}>Show all</button>
                : <a className="btn btn--secondary" href="#admin-users">Open Users</a>}
            </div>
          )}
          {data && data.notifications.length > 0 && (
            <div className="card admin-table notif-table">
              <div className="notif-row notif-row--head" aria-hidden="true">
                <span>Message</span><span>To</span><span>State</span><span>Attempts</span><span>Created</span><span/>
              </div>
              {data.notifications.map((row) => (
                <div key={row.id} className="notif-row" aria-label={`${row.subject}, to ${row.to}, ${STATUS[row.status].label}`}>
                  <span className="notif-main">
                    <strong>{row.subject}</strong>
                    <span>{KIND[row.kind] ?? row.kind} · <button type="button" className="notif-trip mono" onClick={() => onOpenTrip(row.tripId)} aria-label={`Open trip ${row.tripId}`}>{row.tripId}</button></span>
                    {row.lastError && row.status !== "sent" && <span className="notif-error">{row.lastError}</span>}
                  </span>
                  <span className="notif-to">{row.to}</span>
                  <span className="notif-state">
                    <Chip tone={STATUS[row.status].tone} dot={row.status === "pending" || row.status === "sending"}>{STATUS[row.status].label}</Chip>
                    {row.status === "pending" && row.nextAttemptAt && <small>Next try {formatDateTime(row.nextAttemptAt)}</small>}
                    {row.status === "sent" && row.sentAt && <small>{formatDateTime(row.sentAt)}{row.transport === "log" ? " · server log" : ""}</small>}
                  </span>
                  <span className="mono tnum">{row.attempts}{row.manualRetries ? <small> · retried {row.manualRetries}×</small> : null}</span>
                  <span>{formatDateTime(row.createdAt)}</span>
                  <span>
                    {(row.status === "failed" || row.status === "suppressed") && (
                      <button type="button" className="btn btn--secondary" disabled={retrying !== null} onClick={() => void retry(row)} aria-label={`Retry ${row.subject} to ${row.to}`}>
                        {retrying === row.id ? <RunDot color="currentColor"/> : <Icon name="refresh" size={12}/>} Retry
                      </button>
                    )}
                  </span>
                </div>
              ))}
              <div className="admin-pager">
                <span>{first}–{last} of {data.total.toLocaleString("en-ZA")}</span>
                <div style={{flex: 1}}/>
                <button type="button" className="btn btn--secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
                <span>Page {page} of {pages}</span>
                <button type="button" className="btn btn--secondary" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
