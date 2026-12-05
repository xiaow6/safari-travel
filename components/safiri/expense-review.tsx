"use client";

/**
 * Expense exception queue (GET /api/expenses → queue).
 *
 * Finance sees the receipts that matched an expense rule, grouped by the
 * rule, with why each was flagged and the rule's suggestion, and decides:
 * approve, reject, or send it back to the employee with a question
 * (POST /api/expenses/review). The employee answers on the same page
 * (POST /api/expenses/respond); the answer puts the item back in the queue.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Chip, Icon, Rand } from "./atoms";
import { useLiveTick } from "./live-refresh";
import { apiJson } from "./demo-context";
import { useAuth } from "./auth-context";
import { PageError, PageHeader, PageLoading } from "./page-chrome";
import { SimulatedBadge } from "./simulated";

type Severity = "high" | "medium" | "low";
type Suggested = "approve" | "reject" | "request-info";
type Hit = { ruleId: string; title: string; severity: Severity; action: Suggested; message: string };
export type QueueItem = {
  receiptId: string; tripId: string; ownerId: string | null; vendor: string; amountZar: number; vatZar: number; currency: string;
  date: string; category: string; state: "pending" | "awaiting-employee" | "auto-approved" | "approved" | "rejected";
  suggestedAction: Suggested | null; hits: Hit[]; basis: string | null;
  infoRequest: { message: string; requestedBy: string; requestedByName?: string | null; at: string; response?: { message: string; by: string; byName?: string | null; at: string } } | null;
  ownerName?: string | null; source?: "manual" | "allowance" | null; hasFile?: boolean;
  /** Round 8 queue fields: what the decision is worth and how long it has waited. */
  amountAtStakeZar?: number; vatAtStakeZar?: number; openedAt?: string | null; ageWorkingHours?: number | null;
  allowance?: { kind: "per-diem" | "mileage" } | null;
  decision: { action: "approve" | "reject"; by: string; byName?: string | null; note?: string; decidedAt: string; vatClaimed: boolean } | null;
};
type GroupKey = "pending" | "awaitingEmployee" | "autoApproved" | "handled";
export type QueuePayload = { queue?: { groups: Record<GroupKey, QueueItem[]>; counts: Record<GroupKey, number> } };

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const SEVERITY_TONE: Record<Severity, string> = { high: "rose", medium: "amber", low: "brand" };
const SUGGESTION: Record<Suggested, string> = { approve: "Suggested: approve", reject: "Suggested: reject", "request-info": "Suggested: ask the employee" };
const TABS: Array<{ key: GroupKey; label: string }> = [
  { key: "pending", label: "Needs a decision" },
  { key: "awaitingEmployee", label: "Waiting on employee" },
  { key: "autoApproved", label: "Passed automatically" },
  { key: "handled", label: "Decided" },
];
const date = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dateTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
type Order = "rule" | "stake" | "age";
const ORDERS: Array<{ key: Order; label: string }> = [
  { key: "rule", label: "By rule" },
  { key: "stake", label: "Most at stake first" },
  { key: "age", label: "Waiting longest first" },
];
const stakeOf = (item: QueueItem) => item.amountAtStakeZar ?? item.amountZar;
const sortItems = (items: QueueItem[], order: Order) => order === "stake"
  ? [...items].sort((a, b) => stakeOf(b) - stakeOf(a))
  : order === "age" ? [...items].sort((a, b) => (b.ageWorkingHours ?? -1) - (a.ageWorkingHours ?? -1)) : items;
const hoursText = (h: number) => h < 1 ? "under an hour" : `${Math.round(h * 10) / 10} working hour${h === 1 ? "" : "s"}`;
const primaryHit = (item: QueueItem) => [...item.hits].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])[0];

export const ExpenseReviewPage = ({ onOpenTrip }: { onOpenTrip: (id: string) => void }) => {
  const { sessionRequired, user, isCurrentUser } = useAuth();
  const reviewer = !sessionRequired || user?.role === "finance" || user?.role === "admin";
  const [data, setData] = useState<QueuePayload["queue"] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState<GroupKey | null>(null);
  const [reload, setReload] = useState(0);
  const [order, setOrder] = useState<Order>("rule");
  const live = useLiveTick();

  useEffect(() => {
    let dead = false;
    setError(null);
    apiJson<QueuePayload>("/api/expenses").then((j) => {
      if (dead) return;
      const queue = j.queue ?? { groups: { pending: [], awaitingEmployee: [], autoApproved: [], handled: [] }, counts: { pending: 0, awaitingEmployee: 0, autoApproved: 0, handled: 0 } };
      setData(queue);
      // Open on the first group with something in it; an employee starts with finance's questions.
      const order = reviewer ? TABS : [TABS[1], TABS[0], TABS[2], TABS[3]];
      setTab((current) => current ?? (order.find((t) => queue.counts[t.key] > 0)?.key ?? order[0].key));
    }).catch((e) => { if (!dead) setError(e); });
    return () => { dead = true; };
  }, [reload, reviewer, live]);


  const refresh = useCallback(() => setReload((n) => n + 1), []);

  const header = (
    <PageHeader section="Finance" title={reviewer ? "Expense review" : "Expense questions"}>
      {data && <Chip tone={data.counts.pending ? "amber" : "savanna"} dot>{data.counts.pending} need{data.counts.pending === 1 ? "s" : ""} a decision</Chip>}
      <SimulatedBadge detail="Sample receipts and demonstration rules. Nothing is posted or filed."/>
    </PageHeader>
  );

  if (error != null || !data || !tab) {
    return (
      <div className="page">{header}<div className="page-scroll"><div className="page-content">
        {error != null ? <PageError error={error} onRetry={refresh}/> : <PageLoading label="Loading the expense queue…"/>}
      </div></div></div>
    );
  }

  const items = sortItems(data.groups[tab] ?? [], order);
  return (
    <div className="page">
      {header}
      <div className="page-scroll">
        <div className="page-content">
          <p className="review-intro">
            {reviewer
              ? "Receipts that pass every enabled rule are approved automatically. The ones below matched a rule and wait for you; each shows why."
              : "Finance asks here when a receipt needs more from you. Answer, and the receipt goes back to finance."}
          </p>
          <div className="admin-segmented review-tabs" role="group" aria-label="Queue">
            {TABS.map((t) => (
              <button key={t.key} type="button" aria-pressed={tab === t.key} className={tab === t.key ? "is-active" : undefined} onClick={() => setTab(t.key)}>
                {t.label} <span className="review-count">{data.counts[t.key]}</span>
              </button>
            ))}
          </div>
          {items.length > 1 && (
            <label className="review-order">
              <span>Order</span>
              <select className="input" value={order} onChange={(e) => setOrder(e.target.value as Order)} aria-label="Order receipts">
                {ORDERS.filter((o) => o.key !== "rule" || tab === "pending").map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </select>
            </label>
          )}

          {items.length === 0 && <EmptyGroup tab={tab} reviewer={reviewer} counts={data.counts} onTab={setTab}/>}

          {tab === "pending" && items.length > 0 && order !== "rule" && (
            <div className="review-list" data-testid="review-sorted">
              {items.map((item) => (
                <ReceiptCard key={item.receiptId} item={item} onOpenTrip={onOpenTrip}>
                  {reviewer && !(sessionRequired && item.ownerId && isCurrentUser(item.ownerId)) ? <Decision item={item} onDone={refresh}/> : (
                    <p className="review-basis">{reviewer ? "This is your own claim; another member of finance decides it." : "Waiting for finance to decide."}</p>
                  )}
                </ReceiptCard>
              ))}
            </div>
          )}

          {tab === "pending" && items.length > 0 && order === "rule" && <PendingByRule items={items} reviewer={reviewer} isMine={(item) => sessionRequired && Boolean(item.ownerId && isCurrentUser(item.ownerId))} onOpenTrip={onOpenTrip} onDone={refresh}/>}

          {tab !== "pending" && items.length > 0 && (
            <div className="review-list">
              {items.map((item) => (
                <ReceiptCard key={item.receiptId} item={item} onOpenTrip={onOpenTrip}>
                  {tab === "awaitingEmployee" && <EmployeeReply item={item} canReply={!sessionRequired || Boolean(item.ownerId && isCurrentUser(item.ownerId))} onDone={refresh}/>}
                  {tab === "autoApproved" && <p className="review-basis">{item.basis ?? "Passed automatically."}</p>}
                  {tab === "handled" && item.decision && (
                    <p className="review-basis">
                      <Chip tone={item.decision.action === "approve" ? "savanna" : "rose"}>{item.decision.action === "approve" ? "Approved" : "Rejected"}</Chip>
                      <span>{dateTime(item.decision.decidedAt)}{item.decision.by && sessionRequired && isCurrentUser(item.decision.by) ? " by you" : item.decision.byName ? ` by ${item.decision.byName}` : ""}</span>
                      {item.decision.action === "approve" && <span>{item.decision.vatClaimed ? "VAT included in the claim" : "No VAT claimed"}</span>}
                      {item.decision.note && <span>&ldquo;{item.decision.note}&rdquo;</span>}
                    </p>
                  )}
                </ReceiptCard>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

function EmptyGroup({ tab, reviewer, counts, onTab }: { tab: GroupKey; reviewer: boolean; counts: Record<GroupKey, number>; onTab: (k: GroupKey) => void }) {
  const text: Record<GroupKey, string> = {
    pending: reviewer ? "Nothing needs a decision. New exceptions appear here when an expense claim is screened." : "No receipts of yours are waiting on finance.",
    awaitingEmployee: reviewer ? "No questions are open with employees." : "Finance has no open questions for you.",
    autoApproved: "No receipts have passed automatically yet.",
    handled: "No receipts have been decided yet.",
  };
  const next = TABS.find((t) => t.key !== tab && counts[t.key] > 0);
  return (
    <div className="card review-empty" data-testid="empty-state">
      <p>{text[tab]}</p>
      {next
        ? <button type="button" className="btn btn--secondary" onClick={() => onTab(next.key)}>Show {next.label.toLowerCase()} ({counts[next.key]})</button>
        : <a className="btn btn--secondary" href={reviewer ? "#expenses" : "#trips"}>{reviewer ? "Open Expenses" : "Open My Trips"}</a>}
    </div>
  );
}

function PendingByRule({ items, reviewer, isMine, onOpenTrip, onDone }: {
  items: QueueItem[]; reviewer: boolean; isMine: (item: QueueItem) => boolean; onOpenTrip: (id: string) => void; onDone: () => void;
}) {
  const groups = useMemo(() => {
    const map = new Map<string, { hit: Hit; items: QueueItem[] }>();
    for (const item of items) {
      const hit = primaryHit(item) ?? { ruleId: "other", title: "Re-checked after the employee's answer", severity: "low" as Severity, action: "approve" as Suggested, message: "" };
      const entry = map.get(hit.ruleId) ?? { hit, items: [] };
      entry.items.push(item);
      map.set(hit.ruleId, entry);
    }
    return [...map.values()].sort((a, b) => SEVERITY_RANK[a.hit.severity] - SEVERITY_RANK[b.hit.severity] || b.items.length - a.items.length);
  }, [items]);
  return (
    <>
      {groups.map(({ hit, items: rows }) => (
        <section key={hit.ruleId} className="card review-group" aria-labelledby={`rule-${hit.ruleId}`}>
          <div className="review-group-head">
            <h2 id={`rule-${hit.ruleId}`}>{hit.title}</h2>
            <Chip tone={SEVERITY_TONE[hit.severity]}>{hit.severity} priority</Chip>
            <Chip>{rows.length} receipt{rows.length === 1 ? "" : "s"}</Chip>
          </div>
          <div className="review-list">
            {rows.map((item) => (
              <ReceiptCard key={item.receiptId} item={item} onOpenTrip={onOpenTrip}>
                {reviewer && !isMine(item) ? <Decision item={item} onDone={onDone}/> : (
                  <p className="review-basis">{reviewer ? "This is your own claim; another member of finance decides it." : "Waiting for finance to decide."}</p>
                )}
              </ReceiptCard>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

function ReceiptCard({ item, onOpenTrip, children }: { item: QueueItem; onOpenTrip: (id: string) => void; children?: React.ReactNode }) {
  return (
    <article className="review-item" aria-label={`${item.vendor}, ${date(item.date)}`}>
      <div className="review-item-head">
        <div className="review-item-title">
          <strong>{item.vendor}</strong>
          <span>{date(item.date)} · {item.category}{item.ownerName ? ` · ${item.ownerName}` : ""}</span>
          {(item.source === "manual" || item.source === "allowance" || item.hasFile === false) && (
            <span className="review-item-tags">
              {item.source === "manual" && <span className="entry-tag">Typed in</span>}
              {item.source === "allowance" && <span className="entry-tag">{item.allowance?.kind === "mileage" ? "Mileage" : "Per diem"} · no receipt needed</span>}
              {item.hasFile === false && item.source !== "allowance" && <span className="entry-tag">No document attached</span>}
            </span>
          )}
        </div>
        <button type="button" className="btn btn--ghost review-trip" onClick={() => onOpenTrip(item.tripId)} aria-label={`Open claim ${item.tripId}`}>
          <span className="mono">{item.tripId}</span> <Icon name="chevron" size={12}/>
        </button>
        <div className="review-item-amount">
          <span className="mono tnum"><Rand amount={item.amountZar}/></span>
          {item.currency !== "ZAR" && <small>Paid in {item.currency}</small>}
          {item.vatZar > 0 && <small>VAT <Rand amount={item.vatZar}/></small>}
          {item.state === "pending" && item.ageWorkingHours != null && <small data-testid="review-age">Waiting {hoursText(item.ageWorkingHours)}</small>}
        </div>
      </div>
      {item.hits.length > 0 && (
        <ul className="review-hits" aria-label="Why it was flagged">
          {item.hits.map((hit) => (
            <li key={hit.ruleId}><Chip tone={SEVERITY_TONE[hit.severity]}>{hit.title}</Chip><span>{hit.message}</span></li>
          ))}
        </ul>
      )}
      {item.state === "pending" && item.suggestedAction && <div className="review-suggestion"><Icon name="sparkle" size={12}/> {SUGGESTION[item.suggestedAction]} <span>· from the rules above</span></div>}
      {item.infoRequest && (
        <div className="review-thread">
          <div><span className="review-thread-who">Finance asked{item.infoRequest.requestedByName ? ` · ${item.infoRequest.requestedByName}` : ""}</span> <span className="review-thread-when">{dateTime(item.infoRequest.at)}</span><p>{item.infoRequest.message}</p></div>
          {item.infoRequest.response && <div><span className="review-thread-who">Employee answered{item.infoRequest.response.byName ? ` · ${item.infoRequest.response.byName}` : ""}</span> <span className="review-thread-when">{dateTime(item.infoRequest.response.at)}</span><p>{item.infoRequest.response.message}</p></div>}
        </div>
      )}
      {children}
    </article>
  );
}

function Decision({ item, onDone }: { item: QueueItem; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const id = `note-${item.receiptId}`;
  const act = async (action: "approve" | "reject" | "request-info") => {
    const text = note.trim();
    if (action === "request-info" && !text) { setMessage("Write what the employee should send or explain, then send it back."); document.getElementById(id)?.focus(); return; }
    setBusy(action);
    setMessage(null);
    try {
      await apiJson("/api/expenses/review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "request-info" ? { receiptId: item.receiptId, action, message: text } : { receiptId: item.receiptId, action, ...(text ? { note: text } : {}) }),
      });
      onDone();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "The decision could not be saved.");
      setBusy(null);
    }
  };
  return (
    <div className="review-decision">
      <label htmlFor={id} className="review-label">Note, or question for the employee</label>
      <textarea id={id} className="input" rows={1} value={note} maxLength={1000} onChange={(e) => { setNote(e.target.value); setMessage(null); }} placeholder="Required when sending back; optional otherwise."/>
      <div className="review-actions">
        <button type="button" className="btn btn--primary" disabled={Boolean(busy)} onClick={() => void act("approve")} aria-label={`Approve ${item.vendor}`}><Icon name="check" size={12}/> Approve</button>
        <button type="button" className="btn btn--secondary" disabled={Boolean(busy)} onClick={() => void act("request-info")} aria-label={`Send ${item.vendor} back to the employee`}><Icon name="arrowL" size={12}/> Send back</button>
        <button type="button" className="btn btn--ghost" style={{color: "var(--rose)"}} disabled={Boolean(busy)} onClick={() => void act("reject")} aria-label={`Reject ${item.vendor}`}><Icon name="x" size={12}/> Reject</button>
      </div>
      {message && <div className="field-error" role="alert">{message}</div>}
    </div>
  );
}

function EmployeeReply({ item, canReply, onDone }: { item: QueueItem; canReply: boolean; onDone: () => void }) {
  const [text, setText] = useState("");
  const [attached, setAttached] = useState(false);
  const [vatNumber, setVatNumber] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!canReply) return <p className="review-basis">Waiting for the employee to answer.</p>;
  const base = `reply-${item.receiptId}`;
  const send = async () => {
    if (!text.trim()) { setMessage("Write your answer for finance."); document.getElementById(base)?.focus(); return; }
    setBusy(true);
    setMessage(null);
    const invoice = { ...(vatNumber.trim() ? { supplierVatNumber: vatNumber.trim() } : {}), ...(invoiceNumber.trim() ? { invoiceNumber: invoiceNumber.trim() } : {}) };
    try {
      await apiJson("/api/expenses/respond", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ receiptId: item.receiptId, message: text.trim(), ...(attached ? { receiptAttached: true } : {}), ...(Object.keys(invoice).length ? { invoice } : {}) }),
      });
      onDone();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Your answer could not be sent.");
      setBusy(false);
    }
  };
  return (
    <div className="review-decision">
      <label htmlFor={base} className="review-label">Your answer</label>
      <textarea id={base} className="input" rows={2} value={text} maxLength={2000} onChange={(e) => { setText(e.target.value); setMessage(null); }} placeholder="Explain the expense, or say what you have added."/>
      <div className="review-reply-extra">
        <label className="review-check"><input type="checkbox" checked={attached} onChange={(e) => setAttached(e.target.checked)}/> The receipt is now attached</label>
        <label>Supplier VAT number <input className="input" value={vatNumber} maxLength={100} onChange={(e) => setVatNumber(e.target.value)}/></label>
        <label>Invoice number <input className="input" value={invoiceNumber} maxLength={100} onChange={(e) => setInvoiceNumber(e.target.value)}/></label>
      </div>
      <div className="review-actions">
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void send()}><Icon name="arrow" size={12}/> Send answer</button>
      </div>
      {message && <div className="field-error" role="alert">{message}</div>}
    </div>
  );
}
