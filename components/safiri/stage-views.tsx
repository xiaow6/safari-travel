// @ts-nocheck
"use client";

/**
 * Human-operable stage views.
 *
 * Each view = one stage's primary UI. Reads `trip` + `operations` from props,
 * renders the canonical form/list/decision interface, and emits actions via
 * `onAdvance(opKey, note?)`. The flow is identical whether AI ran the stage
 * first (DSL narrative above) or not — the page itself is the contract.
 *
 * Design principle: AI just automates what a human can do here manually.
 */

import { useEffect, useState } from "react";
import { TripItinerary } from "./trip-itinerary";
import { FlightCard } from "./flight-card";
import { Avatar, Chip, Icon, Rand, RunDot, formatZarNumber } from "./atoms";
import { BookingSearchView, ConfirmationHeroView } from "./booking-views";
import { apiJson } from "./demo-context";
import { SimulatedBadge } from "./simulated";
import { currentReviewer } from "@/lib/travel/workflow-display";

/* ============================================================ */
/* Shared types                                                  */
/* ============================================================ */

type Operation = {
  key: string;
  label: string;
  tone: "primary" | "secondary" | "danger";
};

interface ViewProps {
  trip: any;
  operations: Operation[];
  onAdvance: (opKey: string, note?: string) => void;
  pending?: boolean;
  /** False when the current decision belongs to another signed-in user. */
  canAct?: boolean;
}

const OpButton = ({ op, onAdvance, pending }: { op: Operation; onAdvance: ViewProps["onAdvance"]; pending?: boolean }) => (
  <button
    data-testid={`op-${op.key}`}
    disabled={pending}
    onClick={() => onAdvance(op.key)}
    className={`btn ${op.tone === "primary" ? "btn--primary" : op.tone === "danger" ? "btn--ghost" : "btn--secondary"}`}
    style={op.tone === "danger" ? { color: "var(--rose)" } : undefined}
  >
    {pending ? <Icon name="refresh" size={12}/> : <Icon name={op.tone === "danger" ? "x" : "check"} size={12}/>}
    {op.label}
  </button>
);

const OperationsFooter = ({ operations, onAdvance, pending, hint }: ViewProps & { hint?: string }) => operations.length === 0 ? null : (
  <div style={{
    marginTop: 20,
    padding: "14px 18px",
    background: "var(--surface)",
    border: "1px solid var(--border)",
    borderRadius: 12,
    display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
  }}>
    {hint ? <div style={{fontSize: 12, color: "var(--text-3)"}}>{hint}</div> : <div className="section-label">Actions</div>}
    <div style={{flex: 1}}/>
    {operations.map((op) => <OpButton key={op.key} op={op} onAdvance={onAdvance} pending={pending}/>)}
  </div>
);

const Field = ({ label, value, mono, hint }: { label: string; value: any; mono?: boolean; hint?: string }) => (
  <div style={{display: "flex", flexDirection: "column", gap: 4}}>
    <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>{label}</div>
    <div className={mono ? "mono tnum" : undefined} style={{fontSize: 13, color: "var(--text-strong)"}}>{value ?? "—"}</div>
    {hint && <div style={{fontSize: 10, color: "var(--text-mute)"}}>{hint}</div>}
  </div>
);

const humanStatus = (status?: string) => status ? status.charAt(0).toUpperCase() + status.slice(1).replace(/-/g, " ") : "—";
const ownerName = (trip: any) => {
  const owner = trip.travellers?.find((u: any) => u.id === trip.ownerId);
  return owner ? `${owner.firstName} ${owner.lastName}` : trip.ownerId;
};

/* ============================================================ */
/* PLAN — Trip Brief form                                        */
/* ============================================================ */

const TripBriefView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsClarification = trip.brief?.status === "needs-clarification";
  const conversation = trip.brief?.conversation ?? [];

  const sendReply = async () => {
    const text = reply.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      const r = await fetch(`/api/trips/${trip.id}/clarify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reply: text }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error || `HTTP ${r.status}`);
      } else if (j.trip) {
        setReply("");
        window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: j.trip }));
      }
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div>
      {/* Clarification panel — shown above the brief when waiting on user input */}
      {needsClarification && (
        <div className="card card-shadow" style={{padding: 20, marginBottom: 14, borderLeft: "3px solid var(--brand)"}}>
          <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
            <Icon name="sparkle" size={16} color="var(--brand)"/>
            <div className="section-label">Safiri needs more info</div>
            {(trip.brief?.missing ?? []).length > 0 && (
              <Chip tone="rose">missing: {(trip.brief?.missing ?? []).join(", ")}</Chip>
            )}
          </div>

          {/* Conversation history */}
          <div style={{display: "flex", flexDirection: "column", gap: 8, marginBottom: 14}}>
            {conversation.map((c: any, i: number) => (
              <div
                key={i}
                style={{
                  alignSelf: c.role === "user" ? "flex-end" : "flex-start",
                  maxWidth: "85%",
                  padding: "8px 12px",
                  background: c.role === "user" ? "var(--surface-2)" : "var(--brand-tint)",
                  border: `1px solid ${c.role === "user" ? "var(--border)" : "var(--brand-border)"}`,
                  borderRadius: 12,
                  fontSize: 13, color: "var(--text-strong)", lineHeight: 1.55,
                }}
              >
                <div style={{
                  fontSize: 9, color: "var(--text-3)", marginBottom: 4,
                  fontFamily: "var(--font-mono)", letterSpacing: "0.06em",
                  textTransform: "uppercase",
                }}>
                  {c.role === "user" ? "You" : "Safiri"}
                </div>
                {c.content}
              </div>
            ))}
          </div>

          {error && (
            <div style={{
              padding: 10, marginBottom: 10,
              background: "var(--rose-tint)", border: "1px solid var(--rose)",
              borderRadius: 6, fontSize: 12, color: "var(--rose)",
            }}>{error}</div>
          )}

          <div style={{display: "flex", gap: 8, alignItems: "stretch"}}>
            <textarea
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              placeholder="Your answer…"
              rows={1}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  sendReply();
                }
              }}
              disabled={sending}
              className="input"
              style={{flex: 1, resize: "none", fontFamily: "inherit", padding: 10}}
            />
            <button
              className="btn btn--primary"
              onClick={sendReply}
              disabled={sending || !reply.trim()}
              style={{padding: "0 16px"}}
            >
              {sending ? <Icon name="refresh" size={12}/> : <Icon name="arrow" size={12}/>}
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
          <div style={{marginTop: 8, fontSize: 11, color: "var(--text-3)"}}>
            Press <span className="mono">Enter</span> to send · <span className="mono">Shift+Enter</span> for newline
          </div>
        </div>
      )}

      <div className="card card-shadow" style={{padding: 20, opacity: needsClarification ? 0.6 : 1}}>
        <div className="section-label" style={{marginBottom: 14}}>Trip brief — Plan stage</div>

        <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 18, marginBottom: 18}}>
          <Field label="From" value={trip.origin || "—"}/>
          <Field label="Destination" value={trip.destination || "—"}/>
          <Field label="Travellers" value={`${trip.travellerIds?.length ?? 1} person(s)`}/>
          <Field label="Start" value={trip.startDate?.slice(0, 10)} mono/>
          <Field label="End" value={trip.endDate?.slice(0, 10)} mono/>
          <Field label="Cost centre" value={trip.costCentreId} mono/>
        </div>

        {trip.brief?.arriveByLocal && (
          <div style={{
            padding: "10px 14px", marginBottom: 14,
            background: "var(--brand-tint)", border: "1px solid var(--brand-border)",
            borderRadius: 8, display: "flex", alignItems: "center", gap: 8, fontSize: 12,
          }}>
            <Icon name="clock" size={13} color="var(--brand)"/>
            <span style={{color: "var(--text-strong)"}}>
              Must arrive by <strong>{trip.brief.arriveByLocal}</strong> destination local
            </span>
          </div>
        )}

        {trip.bookings?.length > 0 && (
          <>
            <div className="section-label" style={{marginBottom: 8}}>Estimated cart</div>
            <div style={{
              border: "1px solid var(--border)",
              borderRadius: 10,
              overflow: "hidden",
              marginBottom: 12,
            }}>
              {trip.bookings.map((b: any, i: number) => (
                <div key={i} style={{
                  padding: "10px 14px",
                  borderBottom: i < trip.bookings.length - 1 ? "1px solid var(--divider)" : "none",
                  display: "grid", gridTemplateColumns: "80px 1fr 1fr 140px", gap: 12, fontSize: 12,
                  alignItems: "center",
                }}>
                  <Chip>{b.kind}</Chip>
                  <span style={{color: "var(--text-strong)"}}>{b.vendor}</span>
                  <span style={{color: "var(--text-3)", fontFamily: "var(--font-mono)", fontSize: 10}}>
                    {Object.entries(b.metadata ?? {}).slice(0, 2).map(([k, v]) => `${k}=${v}`).join(" · ")}
                  </span>
                  <span className="mono tnum" style={{textAlign: "right"}}><Rand amount={b.amountZar}/></span>
                </div>
              ))}
            </div>
            <div style={{
              display: "flex", justifyContent: "space-between", alignItems: "center",
              padding: "12px 14px", background: "var(--surface-2)", borderRadius: 8,
            }}>
              <span className="section-label">All-in total</span>
              <span className="mono tnum" style={{fontSize: 20, color: "var(--text-strong)"}}>
                <Rand amount={trip.totalZar}/>
              </span>
            </div>
          </>
        )}

        <div style={{
          marginTop: 16, padding: 12,
          background: "var(--brand-tint)", border: "1px solid var(--brand-border)",
          borderRadius: 10, display: "flex", gap: 10, alignItems: "flex-start",
          fontSize: 12, color: "var(--text-2)",
        }}>
          <Icon name="info" size={14} color="var(--brand)" style={{marginTop: 2}}/>
          <div>
            {needsClarification
              ? "Once you've answered Safiri's question above, the brief and the cart estimate will fill in."
              : "The prepared request follows its selected approval route. Review the next decision before any simulated booking is made."}
          </div>
        </div>
      </div>
      {!needsClarification && (
        <div style={{display: "flex", alignItems: "center", gap: 10, marginTop: 14, flexWrap: "wrap"}}>
          <button
            className="btn btn--secondary"
            disabled={sending || pending}
            onClick={async () => {
              setError(null);
              setSending(true);
              try {
                const r = await fetch(`/api/trips/${trip.id}/edit-brief`, {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({}),
                });
                const j = await r.json();
                if (!r.ok) setError(j.error || `HTTP ${r.status}`);
                else if (j.trip) {
                  window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: j.trip }));
                }
              } catch (e: any) {
                setError(e?.message ?? String(e));
              } finally {
                setSending(false);
              }
            }}
            style={{fontSize: 12}}
          >
            <Icon name="sparkle" size={12}/> Edit brief
          </button>
          <span style={{fontSize: 11, color: "var(--text-3)"}}>
            Re-opens the chat so you can change destination, dates, or who&apos;s travelling.
          </span>
          <div style={{flex: 1}}/>
          <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
        </div>
      )}
    </div>
  );
};

/* ============================================================ */
/* APPROVE — Approval decision card                              */
/* ============================================================ */

const ApprovalCardView = ({ trip, operations, onAdvance, pending, canAct = true }: ViewProps) => {
  const [note, setNote] = useState("");
  const self = trip.stage === "self-confirm";
  const finance = trip.stage === "finance-approve";
  const dual = trip.approvalWorkflow?.kind === "dual";
  const reviewer = currentReviewer(trip);
  const title = self ? "Your trip is within the demo allowance" : finance ? "Finance review · 2 of 2" : dual ? "Department review · 1 of 2" : "Manager approval";
  const overCap = trip.dynamicReapprovalDeltaZar && trip.dynamicReapprovalDeltaZar > 0;
  const fmtDate = (iso?: string) =>
    iso ? new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "—";

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <Icon name="shield" size={16} color="var(--brand)"/>
          <div className="section-label">{title}</div>
        </div>

        <div className={`decision-explanation ${self ? "self-service" : ""}`} data-testid="decision-explanation">
          <div className="decision-explanation-row">
          <div className="decision-explanation-copy">
          <strong>{self ? "Policy cleared. You decide when to book." : finance ? "Department approved. Your final decision is needed." : dual ? "Review the business case before finance signs off." : "Review and approve the proposed budget."}</strong>
          <p>{self
            ? <>This trip is within the <Rand amount={trip.approvalWorkflow?.selfCapZar ?? 12000}/> demo allowance. No manager decision is required. Confirm the flights below to simulate reservations and payment.</>
            : finance
              ? "Reservations and payment are still pending. Finance approval releases this request for simulated booking; declining ends the request."
              : dual
                ? "This business-class request is a policy exception. Your approval sends it to the CFO. Seats will not be reserved and payment will not be made at this step."
                : "Approval releases this request for simulated reservations and company payment."}</p>
          </div>
          <div className="decision-amount">
            <span>{self ? "Trip total" : "Amount to approve"}</span>
            <strong><Rand amount={trip.totalZar}/></strong>
            {reviewer && <small>{self ? "Confirmed by" : "Decision by"} {reviewer.actorName} · {reviewer.roleLabel}</small>}
          </div>
          </div>
          <a className="decision-jump" href="#trip-decision" onClick={(e) => { e.preventDefault(); document.getElementById("trip-decision")?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>Go to decision ↓</a>
        </div>

        {overCap && (
          <div style={{
            padding: 14, marginBottom: 16,
            background: "var(--rose-tint)", border: "1px solid var(--rose)",
            borderRadius: 10, display: "flex", gap: 10, alignItems: "flex-start",
          }}>
            <Icon name="alert" size={16} color="var(--rose)" style={{marginTop: 2}}/>
            <div style={{flex: 1, fontSize: 13, color: "var(--text-strong)"}}>
              <strong>Dynamic re-approval needed.</strong> The current total is <Rand amount={trip.totalZar}/> — that&apos;s <Rand amount={trip.dynamicReapprovalDeltaZar}/> over the previously approved cap of <Rand amount={trip.approvedCapZar}/>.
            </div>
          </div>
        )}

        {/* Route summary banner */}
        <div style={{
          padding: "12px 14px", marginBottom: 16,
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          borderRadius: 10,
          display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap",
        }}>
          <div style={{display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1}}>
            <Icon name="plane2" size={16} color="var(--brand)"/>
            <div style={{minWidth: 0}}>
              <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)", overflowWrap: "anywhere"}}>
                {trip.origin || "—"} → {trip.destination || "—"}
              </div>
              <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>
                {fmtDate(trip.startDate)} → {fmtDate(trip.endDate)}
              </div>
            </div>
          </div>
          <Chip>{trip.travellerIds?.length ?? 1} traveller{(trip.travellerIds?.length ?? 1) === 1 ? "" : "s"}</Chip>
          {trip.brief?.arriveByLocal && (
            <Chip tone="brand" dot>arrive by {trip.brief.arriveByLocal}</Chip>
          )}
          {trip.brief?.departByLocal && (
            <Chip tone="brand">depart by {trip.brief.departByLocal}</Chip>
          )}
        </div>

        <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 18, marginBottom: 18}}>
          <Field label="From" value={trip.origin || "—"}/>
          <Field label="Destination" value={trip.destination || "—"}/>
          <Field label="Travellers" value={`${trip.travellerIds?.length ?? 1} person(s)`}/>
          <Field label="Start" value={fmtDate(trip.startDate)} mono/>
          <Field label="End" value={fmtDate(trip.endDate)} mono/>
          <Field label="Cost centre" value={trip.costCentreId} mono/>
          <Field label="Total" value={<Rand amount={trip.totalZar}/>} mono/>
          <Field label="Status" value={humanStatus(trip.status)}/>
          <Field label="Requested by" value={ownerName(trip)}/>
          {reviewer && <Field label={self ? "Traveller confirmation" : "Decision owner"} value={`${reviewer.actorName} · ${reviewer.roleLabel}`}/>}
        </div>

        {(trip.brief?.purpose || trip.brief?.notes || trip.initialPrompt) && (
          <div style={{
            padding: "12px 14px", marginBottom: 18,
            background: "var(--brand-tint)",
            border: "1px solid var(--brand-border)",
            borderRadius: 10,
          }}>
            <div className="section-label" style={{marginBottom: 6, color: "var(--brand)"}}>Why this trip</div>
            {trip.brief?.purpose && (
              <div style={{fontSize: 13, color: "var(--text-strong)", marginBottom: 4}}>{trip.brief.purpose}</div>
            )}
            {trip.brief?.notes && (
              <div style={{fontSize: 12, color: "var(--text-2)", marginBottom: 4}}>{trip.brief.notes}</div>
            )}
            {trip.initialPrompt && (
              <div style={{
                fontSize: 11, color: "var(--text-3)", marginTop: 6,
                fontStyle: "italic", borderLeft: "2px solid var(--brand)",
                paddingLeft: 8,
              }}>
                &ldquo;{trip.initialPrompt}&rdquo;
              </div>
            )}
          </div>
        )}

        <div className="section-label" style={{marginBottom: 8, display: "flex", alignItems: "center", gap: 8}}>Prepared travel options <SimulatedBadge detail="Simulated quotes: fixed example schedules and prices."/></div>
        <div style={{marginBottom: 20}}>
          {trip.bookings.map((leg, i) => leg.kind === "flight" ? <FlightCard key={i} leg={leg} travellers={trip.travellerIds.length}/> : <div key={i} style={{display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderBottom: "1px solid var(--divider)", fontSize: 12}}>
            <Icon name={leg.kind === "flight" ? "plane" : leg.kind === "hotel" ? "hotel" : "car"} size={14} color="var(--brand)"/>
            <span style={{flex: 1, color: "var(--text-strong)"}}>{leg.vendor}<span style={{color: "var(--text-3)", marginLeft: 8}}>{leg.kind}</span></span>
            <Rand amount={leg.amountZar}/>
          </div>)}
        </div>
        <p style={{fontSize: 11, color: "var(--text-3)", lineHeight: 1.6}}>This is a fixed demonstration. No real booking or charge will be made.</p>
        {!canAct && reviewer && (
          <div className="waiting-note" id="trip-decision" data-testid="waiting-on">
            <Icon name="clock" size={14} color="var(--amber)"/>
            <strong>Waiting on {reviewer.actorName} · {reviewer.roleLabel}</strong>
            <span>Only they can make this decision. You can follow its progress here.</span>
          </div>
        )}
        {canAct && !self && <>
        <div className="section-label" style={{marginBottom: 8}}>Decision note (optional)</div>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional rationale shown to the traveller + audit trail…"
          rows={2}
          className="input"
          style={{resize: "vertical", fontFamily: "inherit", padding: 10}}
        />
        </>}

        {canAct && <div id="trip-decision" style={{marginTop: 16, display: "flex", gap: 10, flexWrap: "wrap", scrollMarginTop: 24}}>
          {operations.map((op) => (
            <button
              key={op.key}
              data-testid={`op-${op.key}`}
              disabled={pending}
              onClick={() => onAdvance(op.key, note)}
              className={`btn ${op.tone === "primary" ? "btn--primary" : op.tone === "danger" ? "btn--ghost" : "btn--secondary"}`}
              style={op.tone === "danger" ? { color: "var(--rose)" } : undefined}
            >
              <Icon name={op.tone === "danger" ? "x" : "check"} size={12}/> {dual && !finance && op.key === "approve" ? "Approve as department head" : dual && !finance && op.key === "decline" ? "Decline as department head" : op.label}
            </button>
          ))}
        </div>}
      </div>
    </div>
  );
};

/* ============================================================ */
/* SEARCH — moved to ./booking-views.tsx (Addendum A redesign)   */
/* ============================================================ */

const cityCode = (s?: string) => {
  if (!s) return "";
  const m: Record<string, string> = {
    "cape town": "CPT",
    durban: "DUR",
    johannesburg: "JNB",
    joburg: "JNB",
    lagos: "LOS",
    london: "LHR",
  };
  return m[s.toLowerCase()] ?? s.toUpperCase().slice(0, 3);
};

const BookingSearchView_LEGACY = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [flights, setFlights] = useState<any[]>([]);
  const [hotels, setHotels] = useState<any[]>([]);
  const [loadingInv, setLoadingInv] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [tab, setTab] = useState<"flights" | "hotels">("flights");

  // What's the origin/destination? Derive from the first existing flight booking,
  // or default JNB → trip.destination.
  const firstFlight = trip.bookings?.find((b: any) => b.kind === "flight");
  const from = (firstFlight?.metadata?.from ?? "JNB") as string;
  const to = (firstFlight?.metadata?.to ?? cityCode(trip.destination)) as string;
  const pax = trip.travellerIds?.length ?? 1;
  const cityForHotel = cityCode(trip.destination);

  useEffect(() => {
    let dead = false;
    setLoadingInv(true);
    Promise.all([
      fetch(`/api/inventory/flights?from=${from}&to=${to}&pax=${pax}&cabin=eco`).then((r) => r.json()).catch(() => null),
      fetch(`/api/inventory/hotels?city=${cityForHotel}&nights=2&rooms=${Math.max(1, Math.ceil(pax / 2))}`).then((r) => r.json()).catch(() => null),
    ])
      .then(([f, h]) => {
        if (dead) return;
        setFlights(f?.fares ?? []);
        setHotels(h?.hotels ?? []);
      })
      .finally(() => !dead && setLoadingInv(false));
    return () => { dead = true; };
  }, [from, to, pax, cityForHotel]);

  const selectFlight = async (fare: any) => {
    if (replacing) return;
    setReplacing(true);
    try {
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "flight",
          booking: {
            vendor: fare.carrier,
            reference: fare.flightCode,
            amountZar: fare.totalForPaxZar,
            vatZar: Math.round(fare.totalForPaxZar * 0.13),
            metadata: { from: fare.from, to: fare.to, depTime: fare.depTime, class: fare.classCabin, bee: fare.bbeeLevel },
          },
        }),
      });
      // Reload trip from server.
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) {
        // Mutate in place — parent component owns `trip` via props but the
        // next /advance call will read the freshest. For now, force a refresh
        // by re-fetching via the parent's flow: we can't directly update it.
        // Simplest: dispatch a custom DOM event the parent listens to.
        window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
      }
    } finally {
      setReplacing(false);
    }
  };

  const selectHotel = async (hotel: any) => {
    if (replacing) return;
    setReplacing(true);
    try {
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "hotel",
          booking: {
            vendor: hotel.name,
            amountZar: hotel.totalForStayZar,
            vatZar: Math.round(hotel.totalForStayZar * 0.13),
            metadata: { area: hotel.area, nights: hotel.nights, rooms: hotel.rooms, rating: hotel.rating, bee: hotel.bbeeLevel },
          },
        }),
      });
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
    } finally {
      setReplacing(false);
    }
  };

  const selectedFlightRef = firstFlight?.reference;
  const firstHotel = trip.bookings?.find((b: any) => b.kind === "hotel");
  const selectedHotelName = firstHotel?.vendor;

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <div className="section-label">Search inventory — {from} → {to} · {pax} pax</div>
          <div style={{flex: 1}}/>
          <button
            onClick={() => setTab("flights")}
            className={`btn ${tab === "flights" ? "btn--primary" : "btn--secondary"}`}
            style={{fontSize: 12, padding: "5px 12px"}}
          >
            <Icon name="plane2" size={12}/> Flights ({flights.length})
          </button>
          <button
            onClick={() => setTab("hotels")}
            className={`btn ${tab === "hotels" ? "btn--primary" : "btn--secondary"}`}
            style={{fontSize: 12, padding: "5px 12px"}}
          >
            <Icon name="hotel" size={12}/> Hotels ({hotels.length})
          </button>
        </div>

        {loadingInv && (
          <div style={{display: "flex", alignItems: "center", gap: 8, padding: 14, color: "var(--text-3)"}}>
            <RunDot/> Loading inventory…
          </div>
        )}

        {!loadingInv && tab === "flights" && (
          <div style={{display: "flex", flexDirection: "column", gap: 8}}>
            {flights.length === 0 && <div style={{padding: 12, color: "var(--text-3)", fontSize: 12}}>No flights match for {from} → {to}.</div>}
            {flights.map((f, i) => {
              const isSelected = f.flightCode === selectedFlightRef;
              return (
                <div key={i} style={{
                  padding: 12,
                  background: isSelected ? "var(--brand-tint)" : "var(--surface)",
                  border: `1px solid ${isSelected ? "var(--brand-border)" : "var(--border)"}`,
                  borderLeft: isSelected ? "3px solid var(--brand)" : "1px solid var(--border)",
                  borderRadius: 10,
                  display: "grid", gridTemplateColumns: "auto 100px 1fr 120px 100px", gap: 12, alignItems: "center",
                }}>
                  <Icon name="plane2" size={14} color="var(--text-3)"/>
                  <div>
                    <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{f.carrier}</div>
                    <div className="mono" style={{fontSize: 10, color: "var(--text-3)"}}>{f.flightCode}</div>
                  </div>
                  <div style={{fontSize: 11, color: "var(--text-3)"}}>
                    {f.depTime} → {f.arrTime} · {f.from}→{f.to} · {f.durationMinutes}min
                    <div style={{display: "flex", gap: 4, marginTop: 4}}>
                      <Chip tone="savanna">BEE L{f.bbeeLevel}</Chip>
                      <Chip>{f.classCabin}</Chip>
                    </div>
                  </div>
                  <div className="mono tnum" style={{textAlign: "right", fontSize: 14, color: "var(--text-strong)"}}>
                    <Rand amount={f.totalForPaxZar}/>
                    <div style={{fontSize: 10, color: "var(--text-3)"}}>× {pax} pax</div>
                  </div>
                  <button
                    className={`btn ${isSelected ? "btn--ghost" : "btn--secondary"}`}
                    style={{fontSize: 11, padding: "5px 10px"}}
                    onClick={() => !isSelected && selectFlight(f)}
                    disabled={replacing || isSelected}
                  >
                    {isSelected ? "✓ Selected" : "Choose"}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {!loadingInv && tab === "hotels" && (
          <div style={{display: "flex", flexDirection: "column", gap: 8}}>
            {hotels.length === 0 && <div style={{padding: 12, color: "var(--text-3)", fontSize: 12}}>No hotels found in {cityForHotel}.</div>}
            {hotels.map((h, i) => {
              const isSelected = h.name === selectedHotelName;
              return (
                <div key={i} style={{
                  padding: 12,
                  background: isSelected ? "var(--brand-tint)" : "var(--surface)",
                  border: `1px solid ${isSelected ? "var(--brand-border)" : "var(--border)"}`,
                  borderLeft: isSelected ? "3px solid var(--brand)" : "1px solid var(--border)",
                  borderRadius: 10,
                  display: "grid", gridTemplateColumns: "auto 1fr 1fr 120px 100px", gap: 12, alignItems: "center",
                }}>
                  <Icon name="hotel" size={14} color="var(--text-3)"/>
                  <div>
                    <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{h.name}</div>
                    <div style={{fontSize: 11, color: "var(--text-3)"}}>{h.area} · ★ {h.rating}</div>
                  </div>
                  <div style={{fontSize: 11, color: "var(--text-3)"}}>
                    {h.rooms} rooms × {h.nights} nts
                    <div style={{display: "flex", gap: 4, marginTop: 4}}>
                      <Chip tone="savanna">BEE L{h.bbeeLevel}</Chip>
                      {h.eskomBackup && <Chip tone="savanna">Eskom backup</Chip>}
                    </div>
                  </div>
                  <div className="mono tnum" style={{textAlign: "right", fontSize: 14, color: "var(--text-strong)"}}>
                    <Rand amount={h.totalForStayZar}/>
                  </div>
                  <button
                    className={`btn ${isSelected ? "btn--ghost" : "btn--secondary"}`}
                    style={{fontSize: 11, padding: "5px 10px"}}
                    onClick={() => !isSelected && selectHotel(h)}
                    disabled={replacing || isSelected}
                  >
                    {isSelected ? "✓ Selected" : "Choose"}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <div style={{
          marginTop: 14, padding: "12px 14px",
          background: "var(--surface-2)", borderRadius: 8,
          display: "flex", justifyContent: "space-between", alignItems: "center",
        }}>
          <span className="section-label">Current cart total</span>
          <span className="mono tnum" style={{fontSize: 20, color: "var(--text-strong)"}}>
            <Rand amount={trip.totalZar}/>
          </span>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
    </div>
  );
};

/* ============================================================ */
/* Group passport collection (PRD §12 Q8) — organizer panel      */
/* ============================================================ */

const collectStatusChip = (status: string) => {
  switch (status) {
    case "collected": return <Chip tone="savanna">collected</Chip>;
    case "review":    return <Chip tone="indigo">reviewing</Chip>;
    case "scanning":  return <Chip tone="indigo">scanning…</Chip>;
    default:          return <Chip tone="amber">waiting</Chip>;
  }
};

const CollectPanel = ({ trip }: any) => {
  const [sessions, setSessions] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const start = async () => {
    setBusy(true);
    try {
      const r = await fetch(`/api/trips/${trip.id}/collect`, { method: "POST" }).then((r) => r.json());
      if (r.sessions) setSessions(r.sessions);
    } finally {
      setBusy(false);
    }
  };

  // Live poll while the panel is open and someone is still outstanding.
  useEffect(() => {
    if (!sessions) return;
    if (sessions.every((s) => s.status === "collected")) return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/trips/${trip.id}/collect`).then((r) => r.json());
      if (r.sessions) setSessions(r.sessions);
    }, 3000);
    return () => clearInterval(t);
  }, [sessions, trip.id]);

  const copy = (token: string, path: string) => {
    try { navigator.clipboard?.writeText(origin + path); } catch {}
    setCopied(token);
    setTimeout(() => setCopied((c) => (c === token ? null : c)), 1500);
  };

  const pending = sessions?.filter((s) => s.status !== "collected") ?? [];
  const done = (sessions?.length ?? 0) - pending.length;

  if (!sessions) {
    return (
      <div style={{
        marginTop: 8, padding: "12px 14px",
        background: "var(--brand-tint)", border: "1px solid var(--brand-border)",
        borderRadius: 10, display: "flex", alignItems: "center", gap: 12,
      }}>
        <Icon name="info" size={14} color="var(--brand)" />
        <span style={{ fontSize: 12, color: "var(--text-2)", flex: 1 }}>
          Some travellers still need to upload a passport. Send each a phone link — they snap a photo,
          OCR fills the rest, bookings stay held meanwhile.
        </span>
        <button
          onClick={start}
          disabled={busy}
          style={{
            padding: "8px 14px", border: "none", borderRadius: 8, whiteSpace: "nowrap",
            background: "var(--brand)", color: "#1a0f03", fontWeight: 600, fontSize: 12,
            cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1,
          }}
        >
          {busy ? "Opening…" : "📲 Send passport links"}
        </button>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 8, padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--text-strong)" }}>Passport collection</span>
        <SimulatedBadge detail="Simulated document reading: extracted passport details are fixed example data."/>
        <Chip tone={done === sessions.length ? "savanna" : "indigo"}>{done}/{sessions.length} done</Chip>
        <div style={{ flex: 1 }} />
        {done < sessions.length && <RunDot color="var(--brand)" />}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        {sessions.map((s) => (
          <div key={s.token} style={{
            display: "flex", alignItems: "center", gap: 10,
            padding: "8px 10px", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8,
          }}>
            <Avatar name={s.firstName || s.name} size={26} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12, color: "var(--text-strong)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</div>
              <div style={{ fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)" }}>{s.department || s.travellerId}</div>
            </div>
            {collectStatusChip(s.status)}
            {s.status !== "collected" && (
              <>
                <button onClick={() => copy(s.token, s.path)} style={miniBtn}>
                  {copied === s.token ? "Copied ✓" : "Copy link"}
                </button>
                <a href={s.path} target="_blank" rel="noreferrer" style={{ ...miniBtn, textDecoration: "none", display: "inline-flex", alignItems: "center" }}>
                  Open ↗
                </a>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

const miniBtn: any = {
  padding: "5px 9px", border: "1px solid var(--border-strong)", borderRadius: 6,
  background: "var(--surface-2)", color: "var(--text-2)", fontSize: 11, cursor: "pointer", whiteSpace: "nowrap",
};

/* ============================================================ */
/* BOOK — Booking cart status                                    */
/* ============================================================ */

const BookingCartView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [surging, setSurging] = useState(false);
  const fmtDate = (iso?: string) =>
    iso ? new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "—";
  const subtotal = (trip.bookings ?? []).reduce((s: number, b: any) => s + (b.amountZar ?? 0), 0);
  const vat = Math.round(subtotal * 0.13);
  const corpDiscount = Math.round(subtotal * 0.058);
  const grandTotal = subtotal + vat - corpDiscount;
  const approvedCap = trip.approvedCapZar ?? subtotal;

  const flightLegs = (trip.bookings ?? []).filter((b: any) => b.kind === "flight");
  const hotelLegs = (trip.bookings ?? []).filter((b: any) => b.kind === "hotel");
  const groundLegs = (trip.bookings ?? []).filter((b: any) => b.kind === "ground");
  const otherLegs = (trip.bookings ?? []).filter((b: any) => !["flight", "hotel", "ground"].includes(b.kind));

  const simulatePriceSurge = async () => {
    if (surging) return;
    const flight = trip.bookings?.find((b: any) => b.kind === "flight");
    if (!flight) return;
    setSurging(true);
    try {
      const newAmount = Math.round(flight.amountZar * 1.3);
      await fetch(`/api/trips/${trip.id}/cart`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "flight",
          booking: {
            vendor: flight.vendor,
            reference: flight.reference,
            amountZar: newAmount,
            vatZar: Math.round(newAmount * 0.13),
            metadata: { ...(flight.metadata ?? {}), surge: true },
          },
        }),
      });
      const r = await fetch(`/api/trips/${trip.id}`).then((r) => r.json());
      if (r.trip) window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: r.trip }));
    } finally {
      setSurging(false);
    }
  };

  const LegCard = ({ b, icon, title, lines, status }: any) => (
    <div style={{
      padding: 14, marginBottom: 10,
      background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10,
      display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 14, alignItems: "center",
    }}>
      <div style={{
        width: 36, height: 36, borderRadius: 8,
        background: "var(--surface-2)",
        display: "grid", placeItems: "center",
      }}>
        <Icon name={icon} size={16} color="var(--brand)"/>
      </div>
      <div>
        <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap"}}>
          <span style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)"}}>{title}</span>
          {b.reference && (
            <span className="mono" style={{
              fontSize: 10, color: "var(--text-3)",
              background: "var(--surface-2)", padding: "1px 6px", borderRadius: 3,
            }}>
              {b.reference}
            </span>
          )}
          {b.metadata?.surge && <Chip tone="rose">price surged +30%</Chip>}
        </div>
        <div style={{display: "flex", gap: 12, flexWrap: "wrap", fontSize: 11, color: "var(--text-3)"}}>
          {lines.map((l: string, i: number) => <span key={i}>{l}</span>)}
        </div>
      </div>
      <div style={{textAlign: "right"}}>
        <Chip tone={status === "confirmed" ? "savanna" : status === "held" ? "brand" : undefined} dot={status === "held"}>
          {status ?? "draft"}
        </Chip>
        <div className="mono tnum" style={{fontSize: 14, color: "var(--text-strong)", marginTop: 6}}>
          <Rand amount={b.amountZar}/>
        </div>
      </div>
    </div>
  );

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20, marginBottom: 16}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <Icon name="bookmark" size={16} color="var(--brand)"/>
          <div className="section-label">Order summary — Book stage</div>
          <div style={{flex: 1}}/>
          <Chip tone="brand" dot>holding inventory</Chip>
        </div>

        {/* Route + dates banner */}
        <div style={{
          padding: 14, marginBottom: 16,
          background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10,
          display: "grid", gridTemplateColumns: "1fr auto 1fr auto", gap: 14, alignItems: "center",
        }}>
          <div>
            <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>From</div>
            <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)", marginTop: 4}}>{trip.origin || "—"}</div>
            <div style={{fontSize: 11, color: "var(--text-3)"}}>{fmtDate(trip.startDate)}</div>
          </div>
          <Icon name="arrow" size={16} color="var(--text-3)"/>
          <div>
            <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>To</div>
            <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)", marginTop: 4}}>{trip.destination || "—"}</div>
            <div style={{fontSize: 11, color: "var(--text-3)"}}>{fmtDate(trip.endDate)}</div>
          </div>
          <div style={{textAlign: "right"}}>
            <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>Travellers</div>
            <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)", marginTop: 4}}>{trip.travellerIds?.length ?? 1}</div>
            <div style={{fontSize: 11, color: "var(--text-3)"}}>{trip.costCentreId}</div>
          </div>
        </div>

        {/* Legs */}
        {flightLegs.length > 0 && (
          <>
            <div className="section-label" style={{marginBottom: 8}}>Flights · {flightLegs.length}</div>
            {flightLegs.map((b: any, i: number) => (
              <LegCard
                key={`f${i}`}
                b={b}
                icon="plane2"
                title={b.vendor}
                status={b.status}
                lines={[
                  `${b.metadata?.from ?? "—"} → ${b.metadata?.to ?? "—"}`,
                  b.metadata?.depTime ? `dep ${b.metadata.depTime}` : null,
                  b.metadata?.class ? `cabin ${b.metadata.class}` : null,
                  b.metadata?.bee ? `BEE L${b.metadata.bee}` : null,
                ].filter(Boolean)}
              />
            ))}
          </>
        )}
        {hotelLegs.length > 0 && (
          <>
            <div className="section-label" style={{marginTop: 14, marginBottom: 8}}>Hotels · {hotelLegs.length}</div>
            {hotelLegs.map((b: any, i: number) => (
              <LegCard
                key={`h${i}`}
                b={b}
                icon="hotel"
                title={b.vendor}
                status={b.status}
                lines={[
                  b.metadata?.area ? `${b.metadata.area}` : null,
                  b.metadata?.rooms ? `${b.metadata.rooms} room${b.metadata.rooms > 1 ? "s" : ""}` : null,
                  b.metadata?.nights ? `${b.metadata.nights} night${b.metadata.nights > 1 ? "s" : ""}` : null,
                  b.metadata?.rating ? `★ ${b.metadata.rating}` : null,
                ].filter(Boolean)}
              />
            ))}
          </>
        )}
        {groundLegs.length > 0 && (
          <>
            <div className="section-label" style={{marginTop: 14, marginBottom: 8}}>Ground · {groundLegs.length}</div>
            {groundLegs.map((b: any, i: number) => (
              <LegCard
                key={`g${i}`}
                b={b}
                icon="car"
                title={b.vendor}
                status={b.status}
                lines={[
                  b.metadata?.transfers ? `${b.metadata.transfers} transfer${b.metadata.transfers > 1 ? "s" : ""}` : null,
                ].filter(Boolean)}
              />
            ))}
          </>
        )}
        {otherLegs.length > 0 && otherLegs.map((b: any, i: number) => (
          <LegCard key={`o${i}`} b={b} icon="file" title={`${b.vendor} · ${b.kind}`} status={b.status} lines={[]}/>
        ))}

        {(trip.bookings ?? []).length === 0 && (
          <div style={{padding: 24, textAlign: "center", color: "var(--text-3)", fontSize: 12}}>
            No inventory held yet — return to Search.
          </div>
        )}

        {/* Travellers / group info collection */}
        {(trip.travellerIds?.length ?? 0) > 0 && (() => {
          const tList: any[] = trip.travellers ?? trip.travellerIds.map((id: string) => ({ id, firstName: id, lastName: "", hasPassport: false }));
          const isGroup = tList.length > 1;
          const onFile = tList.filter((t) => t.hasPassport).length;
          return (
            <>
              <div style={{display: "flex", alignItems: "center", gap: 10, marginTop: 18, marginBottom: 8}}>
                <div className="section-label">
                  {isGroup ? `Group · ${tList.length} travellers` : "Traveller"}
                </div>
                {isGroup && (
                  <Chip tone={onFile === tList.length ? "savanna" : "rose"}>
                    {onFile}/{tList.length} passport on file
                  </Chip>
                )}
              </div>
              <div style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
                gap: 8,
              }}>
                {tList.map((t: any) => (
                  <div key={t.id} style={{
                    display: "flex", alignItems: "center", gap: 10,
                    padding: "8px 12px",
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)", borderRadius: 10,
                    fontSize: 12,
                  }}>
                    <Avatar name={t.firstName || t.id} size={28}/>
                    <div style={{flex: 1, minWidth: 0}}>
                      <div style={{color: "var(--text-strong)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>
                        {t.firstName || t.id} {t.lastName ?? ""}
                      </div>
                      <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>
                        {t.id}{t.department ? ` · ${t.department}` : ""}
                      </div>
                    </div>
                    {t.hasPassport
                      ? <Chip tone="savanna">passport</Chip>
                      : <Chip tone="rose">QR pending</Chip>}
                  </div>
                ))}
              </div>
              {onFile < tList.length && <CollectPanel trip={trip} />}
            </>
          );
        })()}

        {/* Totals breakdown */}
        <div style={{marginTop: 18, padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>Subtotal</span>
            <span className="mono tnum" style={{color: "var(--text-2)"}}><Rand amount={subtotal}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>VAT 15% (recoverable)</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>+ <Rand amount={vat}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 10}}>
            <span style={{color: "var(--text-3)"}}>Corporate discount</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>− <Rand amount={corpDiscount}/></span>
          </div>
          <div style={{borderTop: "1px solid var(--border)", paddingTop: 10, display: "flex", justifyContent: "space-between", alignItems: "baseline"}}>
            <span style={{fontSize: 13, fontWeight: 600, color: "var(--text-strong)"}}>Charge total</span>
            <span className="mono tnum" style={{fontSize: 22, fontWeight: 600, color: "var(--text-strong)"}}>
              <Rand amount={grandTotal}/>
            </span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--text-mute)", marginTop: 6, fontFamily: "var(--font-mono)"}}>
            <span>vs approved cap</span>
            <span style={{color: grandTotal > approvedCap * 1.05 ? "var(--rose)" : "var(--savanna)"}}>
              <Rand amount={approvedCap}/>
            </span>
          </div>
        </div>

        {/* Demo affordance */}
        <div style={{
          marginTop: 14, padding: 12,
          background: "var(--surface-2)",
          border: "1px dashed var(--border-strong)",
          borderRadius: 8,
          display: "flex", alignItems: "center", gap: 10,
        }}>
          <Icon name="zap" size={14} color="var(--rose)"/>
          <div style={{flex: 1, fontSize: 11, color: "var(--text-3)"}}>
            <strong style={{color: "var(--text-strong)"}}>Demo:</strong> simulate a 30% price surge to trigger the dynamic re-approval flow.
          </div>
          <button
            data-testid="simulate-surge"
            className="btn btn--secondary"
            style={{fontSize: 12, color: "var(--rose)"}}
            disabled={surging || !trip.bookings?.some((b: any) => b.kind === "flight")}
            onClick={simulatePriceSurge}
          >
            <Icon name="zap" size={11}/> {surging ? "Surging…" : "Simulate +30% surge"}
          </button>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
    </div>
  );
};

/* ============================================================ */
/* PAY — Payment confirmation                                    */
/* ============================================================ */

const PaymentCardView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const subtotal = (trip.bookings ?? []).reduce((s: number, b: any) => s + (b.amountZar ?? 0), 0);
  const vat = Math.round(subtotal * 0.13);
  const corpDiscount = Math.round(subtotal * 0.058);
  const grandTotal = subtotal + vat - corpDiscount;
  const approved = trip.approvedCapZar ?? subtotal;
  const delta = grandTotal - approved;
  const overTolerance = approved > 0 && delta / approved > 0.05;
  const settled = trip.paymentRecord;
  const fmtDate = (iso?: string) =>
    iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20, marginBottom: 16}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <Icon name="wallet" size={16} color={settled ? "var(--savanna)" : "var(--brand)"}/>
          <div className="section-label">{settled ? "Receipt" : "Payment authorisation"} — Pay stage</div>
          <SimulatedBadge detail="Simulated payment: no card is charged."/>
          <div style={{flex: 1}}/>
          {settled ? (
            <Chip tone="savanna" dot>settled</Chip>
          ) : overTolerance ? (
            <Chip tone="rose" dot>charge blocked</Chip>
          ) : (
            <Chip tone="brand" dot>ready to charge</Chip>
          )}
        </div>

        {/* Status banner */}
        {settled ? (
          <div style={{
            padding: 14, background: "var(--savanna-tint)",
            border: "1px solid var(--savanna)", borderRadius: 10, marginBottom: 16,
            display: "flex", gap: 12, alignItems: "center",
          }}>
            <Icon name="check" size={20} color="var(--savanna)"/>
            <div style={{flex: 1}}>
              <div style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)"}}>
                Charged <Rand amount={settled.chargedZar}/> to •••• {settled.cardLast4}
              </div>
              <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>
                Reference <span className="mono">{settled.reference}</span> · settled {fmtDate(settled.settledAt)}
              </div>
            </div>
          </div>
        ) : overTolerance ? (
          <div style={{
            padding: 14, background: "var(--rose-tint)",
            border: "1px solid var(--rose)", borderRadius: 10, marginBottom: 16,
            display: "flex", gap: 10, alignItems: "flex-start",
          }}>
            <Icon name="alert" size={16} color="var(--rose)" style={{marginTop: 2}}/>
            <div style={{flex: 1, fontSize: 13, color: "var(--text-strong)"}}>
              Total exceeds approved cap by more than 5%. Charge blocked — re-approval required before the card can be debited.
            </div>
          </div>
        ) : (
          <div style={{
            padding: 14, background: "var(--brand-tint)",
            border: "1px solid var(--brand-border)", borderRadius: 10, marginBottom: 16,
            display: "flex", gap: 10, alignItems: "flex-start",
          }}>
            <Icon name="lock" size={16} color="var(--brand)" style={{marginTop: 2}}/>
            <div style={{flex: 1, fontSize: 13, color: "var(--text-2)"}}>
              Within approved tolerance. Ready to charge the corporate card (•••• 4242) and confirm all held inventory.
            </div>
          </div>
        )}

        {/* Method + recipient */}
        <div style={{
          display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12,
          marginBottom: 16,
        }}>
          <div style={{padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
            <div className="section-label" style={{marginBottom: 6}}>Payment method</div>
            <div style={{display: "flex", alignItems: "center", gap: 10}}>
              <div style={{
                width: 36, height: 24, borderRadius: 4,
                background: "linear-gradient(135deg, #1E4F9E, #0067B8)",
                display: "grid", placeItems: "center",
              }}>
                <Icon name="wallet" size={11} color="#fff"/>
              </div>
              <div>
                <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>Corporate Visa •••• {settled?.cardLast4 ?? "4242"}</div>
                <div style={{fontSize: 10, color: "var(--text-3)"}}>Issued to {trip.costCentreId}</div>
              </div>
            </div>
          </div>
          <div style={{padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
            <div className="section-label" style={{marginBottom: 6}}>Billed to</div>
            <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{trip.costCentreId}</div>
            <div style={{fontSize: 10, color: "var(--text-3)", marginTop: 2}}>{trip.orgId} · auto-coded to GL</div>
          </div>
        </div>

        {/* What's being charged */}
        <div className="section-label" style={{marginBottom: 8}}>What&apos;s being charged</div>
        <div style={{border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden", marginBottom: 14}}>
          {(trip.bookings ?? []).map((b: any, i: number) => (
            <div key={i} style={{
              padding: "10px 14px",
              display: "grid", gridTemplateColumns: "auto 1fr auto", gap: 12, alignItems: "center",
              borderTop: i > 0 ? "1px solid var(--divider)" : "none",
              fontSize: 12,
            }}>
              <Icon name={b.kind === "flight" ? "plane2" : b.kind === "hotel" ? "hotel" : b.kind === "ground" ? "car" : "file"} size={13} color="var(--text-3)"/>
              <div>
                <div style={{color: "var(--text-strong)"}}>{b.vendor}{b.reference ? <span className="mono" style={{marginLeft: 6, fontSize: 10, color: "var(--text-3)"}}>{b.reference}</span> : null}</div>
                <div style={{fontSize: 10, color: "var(--text-3)"}}>{b.kind}</div>
              </div>
              <span className="mono tnum" style={{color: "var(--text-strong)"}}><Rand amount={b.amountZar}/></span>
            </div>
          ))}
          {(trip.bookings ?? []).length === 0 && (
            <div style={{padding: 14, color: "var(--text-3)", fontSize: 12, textAlign: "center"}}>No bookings.</div>
          )}
        </div>

        {/* Charge breakdown */}
        <div style={{padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10}}>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>Subtotal</span>
            <span className="mono tnum" style={{color: "var(--text-2)"}}><Rand amount={subtotal}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>VAT 15% (recoverable from SARS)</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>+ <Rand amount={vat}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 10}}>
            <span style={{color: "var(--text-3)"}}>Corporate discount</span>
            <span className="mono tnum" style={{color: "var(--savanna)"}}>− <Rand amount={corpDiscount}/></span>
          </div>
          <div style={{
            borderTop: "1px solid var(--border)", paddingTop: 10,
            display: "flex", justifyContent: "space-between", alignItems: "baseline",
          }}>
            <span style={{fontSize: 13, fontWeight: 600, color: "var(--text-strong)"}}>
              {settled ? "Total charged" : "To be charged"}
            </span>
            <span className="mono tnum" style={{fontSize: 24, fontWeight: 600, color: "var(--text-strong)"}}>
              <Rand amount={settled?.chargedZar ?? grandTotal}/>
            </span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--text-mute)", marginTop: 6, fontFamily: "var(--font-mono)"}}>
            <span>vs approved cap</span>
            <span style={{color: overTolerance ? "var(--rose)" : "var(--savanna)"}}>
              <Rand amount={approved}/>{delta !== 0 ? ` (${delta > 0 ? "+" : "−"}R\u00A0${formatZarNumber(Math.abs(delta))})` : ""}
            </span>
          </div>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
    </div>
  );
};

/* ============================================================ */
/* DISTRIBUTE — Confirmation                                     */
/* ============================================================ */

const DistributionCardView_LEGACY = ({ trip, operations, onAdvance, pending }: ViewProps) => (
  <div>
    <div className="card card-shadow" style={{padding: 20}}>
      <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
        <Icon name="check" size={16} color="var(--savanna)"/>
        <div className="section-label">Trip confirmed — Distribute stage</div>
      </div>

      <div style={{display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 18}}>
        <Field label="Trip" value={trip.id} mono/>
        <Field label="Destination" value={trip.destination}/>
        <Field label="Travellers" value={`${trip.travellerIds?.length ?? 1}`}/>
        <Field label="Total charged" value={<Rand amount={trip.paymentRecord?.chargedZar ?? trip.totalZar}/>} mono/>
      </div>

      <div className="section-label" style={{marginBottom: 8}}>Itinerary recipients</div>
      <div style={{display: "flex", flexDirection: "column", gap: 6}}>
        {(trip.travellerIds ?? []).map((id: string, i: number) => (
          <div key={i} style={{
            padding: "8px 12px",
            background: "var(--surface-2)",
            border: "1px solid var(--border)", borderRadius: 8,
            display: "flex", alignItems: "center", gap: 10,
          }}>
            <Avatar name={id} size={24}/>
            <span style={{flex: 1, fontSize: 12, color: "var(--text-strong)", fontFamily: "var(--font-mono)"}}>{id}</span>
            <Chip tone="savanna">WhatsApp</Chip>
            <Chip tone="savanna">Email</Chip>
            <Chip tone="savanna">Calendar</Chip>
          </div>
        ))}
      </div>
    </div>
    <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
  </div>
);

/* ============================================================ */
/* MATCH — Expense table (real receipts)                         */
/* ============================================================ */

const useReceiptsForTrip = (tripId: string) => {
  const [receipts, setReceipts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let dead = false;
    setLoading(true);
    fetch(`/api/expenses?tripId=${tripId}`)
      .then((r) => r.json())
      .then((j) => !dead && setReceipts((j.receipts ?? []).filter((r: any) => r.tripId === tripId)))
      .catch(() => !dead && setReceipts([]))
      .finally(() => !dead && setLoading(false));
    return () => { dead = true; };
  }, [tripId]);
  return { receipts, loading };
};

const ExpenseTableView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const { receipts, loading } = useReceiptsForTrip(trip.id);
  const totalSpend = receipts.reduce((s, r) => s + (r.amountZar ?? 0), 0);
  const totalVat = receipts.reduce((s, r) => s + (r.vatZar ?? 0), 0);
  const flaggedCount = receipts.filter((r) => r.status === "flag").length;

  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap"}}>
          <div className="section-label">Sample receipts — expense matching</div>
          <Chip>{receipts.length} receipts</Chip>
          {flaggedCount > 0 && <Chip tone="rose">{flaggedCount} flagged</Chip>}
          <div style={{flex: 1}}/>
          <span className="mono tnum" style={{fontSize: 13, color: "var(--text-strong)"}}>
            <Rand amount={totalSpend}/>
          </span>
        </div>

        {loading && (
          <div style={{padding: 14, color: "var(--text-3)"}}>
            <RunDot/> Loading receipts…
          </div>
        )}

        {!loading && receipts.length === 0 && (
          <div style={{padding: 14, color: "var(--text-3)", fontSize: 12}}>
            No receipts attached to this trip.
          </div>
        )}

        {!loading && receipts.length > 0 && (
          <div style={{
            border: "1px solid var(--border)", borderRadius: 8, overflow: "hidden",
          }}>
            <div style={{
              display: "grid", gridTemplateColumns: "minmax(0, 2fr) 90px 80px 100px 100px",
              padding: "8px 12px", background: "var(--surface-2)",
              fontSize: 10, color: "var(--text-3)",
              textTransform: "uppercase", letterSpacing: "0.06em",
              fontFamily: "var(--font-mono)",
            }}>
              <span>Vendor</span><span>Date</span><span style={{textAlign: "right"}}>VAT</span>
              <span style={{textAlign: "right"}}>Amount</span>
              <span style={{textAlign: "center"}}>Status</span>
            </div>
            {receipts.map((r, i) => {
              const tone = r.status === "flag" ? "rose" : r.status === "auto" ? "brand" : "savanna";
              return (
                <div key={i} style={{
                  display: "grid", gridTemplateColumns: "minmax(0, 2fr) 90px 80px 100px 100px",
                  padding: "10px 12px", alignItems: "center",
                  borderTop: "1px solid var(--divider)",
                  fontSize: 12,
                  background: r.status === "flag" ? "var(--rose-tint)" : "transparent",
                }}>
                  <div>
                    <div style={{color: "var(--text-strong)"}}>{r.vendor}</div>
                    <div style={{fontSize: 10, color: "var(--text-3)"}}>{r.category}</div>
                  </div>
                  <span className="mono" style={{fontSize: 11, color: "var(--text-3)"}}>{r.date}</span>
                  <span className="mono tnum" style={{fontSize: 11, color: "var(--text-3)", textAlign: "right"}}>
                    {r.vatZar > 0 ? <Rand amount={r.vatZar}/> : "—"}
                  </span>
                  <span className="mono tnum" style={{textAlign: "right", color: "var(--text-strong)"}}>
                    {r.amountZar > 0 ? <Rand amount={r.amountZar}/> : "incl."}
                  </span>
                  <div style={{display: "flex", justifyContent: "center"}}>
                    <Chip tone={tone} dot={r.status === "flag"}>{r.status}</Chip>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div style={{
          marginTop: 14, padding: "10px 12px",
          background: "var(--surface-2)", borderRadius: 8,
          display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 14,
        }}>
          <Field label="Total spend" value={<Rand amount={totalSpend}/>} mono/>
          <Field label="VAT (potential)" value={<Rand amount={totalVat}/>} mono/>
          <Field label="Flagged" value={`${flaggedCount}`}/>
        </div>
      </div>
      <OperationsFooter trip={trip} operations={operations} onAdvance={onAdvance} pending={pending}/>
    </div>
  );
};

/* ============================================================ */
/* RESOLVE — Loop over all flagged receipts                      */
/* ============================================================ */

const ReceiptResolveView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const { receipts, loading } = useReceiptsForTrip(trip.id);
  const [resolving, setResolving] = useState<string | null>(null);
  const [resolved, setResolved] = useState<Record<string, "business" | "personal">>({});
  const [resolveError, setResolveError] = useState<string | null>(null);

  const flagged = receipts.filter((r) => r.status === "flag" && !resolved[r.id]);
  const allResolved = !loading && flagged.length === 0;

  const resolveOne = async (receiptId: string, decision: "business" | "personal") => {
    setResolving(receiptId);
    setResolveError(null);
    try {
      await apiJson("/api/expenses/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ receiptId, decision }),
      });
      setResolved((prev) => ({ ...prev, [receiptId]: decision }));
      const updated = await apiJson(`/api/trips/${trip.id}`);
      window.dispatchEvent(new CustomEvent("safiri:trip-updated", { detail: updated.trip }));
    } catch (error) {
      setResolveError(error instanceof Error ? error.message : "Could not save this decision. Please try again.");
    } finally {
      setResolving(null);
    }
  };

  if (loading) {
    return (
      <div className="card card-shadow" style={{padding: 20}}>
        <RunDot/> Loading flagged receipts…
      </div>
    );
  }

  return (
    <div>
      {resolveError && <div role="alert" style={{padding: 12, marginBottom: 12, color: "var(--rose)"}}>{resolveError}</div>}
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <Icon name="alert" size={16} color={flagged.length > 0 ? "var(--rose)" : "var(--savanna)"}/>
          <div className="section-label">
            {flagged.length > 0
              ? `${flagged.length} receipt${flagged.length === 1 ? " needs" : "s need"} your decision`
              : "All flagged receipts resolved"}
          </div>
        </div>

        {flagged.length === 0 && Object.keys(resolved).length === 0 && (
          <div style={{padding: 14, color: "var(--text-3)", fontSize: 12}}>
            No flagged receipts on this trip.
          </div>
        )}

        {flagged.map((r) => (
          <div key={r.id} style={{
            padding: 14, marginBottom: 12,
            background: "var(--rose-tint)", border: "1px solid var(--rose)",
            borderRadius: 10,
          }}>
            <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap"}}>
              <Icon name="receipt" size={14} color="var(--rose)"/>
              <span style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{r.vendor}</span>
              <Chip tone="rose">{r.category}</Chip>
              <div style={{flex: 1}}/>
              <span className="mono tnum" style={{fontSize: 14, color: "var(--text-strong)"}}>
                <Rand amount={r.amountZar}/>
              </span>
            </div>
            <div style={{fontSize: 11, color: "var(--text-3)", marginBottom: 12}}>
              {r.date} · VAT <Rand amount={r.vatZar}/> · no matched calendar event
            </div>
            <div style={{fontSize: 12, color: "var(--text-2)", marginBottom: 10}}>Was this a business expense?</div>
            <div style={{display: "flex", gap: 8, flexWrap: "wrap"}}>
              <button
                className="btn btn--secondary"
                style={{fontSize: 12}}
                disabled={Boolean(resolving) || pending}
                onClick={() => resolveOne(r.id, "business")}
              >
                <Icon name="check" size={12}/> Business
              </button>
              <button
                className="btn btn--secondary"
                style={{fontSize: 12}}
                disabled={Boolean(resolving) || pending}
                onClick={() => resolveOne(r.id, "personal")}
              >
                <Icon name="x" size={12}/> Personal
              </button>
            </div>
          </div>
        ))}

        {Object.entries(resolved).length > 0 && (
          <div style={{marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--divider)"}}>
            <div className="section-label" style={{marginBottom: 8}}>Resolved this session</div>
            <div style={{display: "flex", flexDirection: "column", gap: 6}}>
              {Object.entries(resolved).map(([id, dec]) => {
                const r = receipts.find((x) => x.id === id);
                if (!r) return null;
                return (
                  <div key={id} style={{display: "flex", alignItems: "center", gap: 8, fontSize: 12}}>
                    <Icon name="check" size={11} color="var(--savanna)"/>
                    <span style={{color: "var(--text-strong)"}}>{r.vendor}</span>
                    <span className="mono tnum" style={{color: "var(--text-3)"}}><Rand amount={r.amountZar}/></span>
                    <Chip tone={dec === "business" ? "savanna" : undefined}>{dec}</Chip>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <OperationsFooter trip={trip} operations={operations.filter((op) => op.key === "flag-business").map((op) => ({...op, label: "Continue to VAT summary"}))} onAdvance={onAdvance} pending={pending || Boolean(resolving) || !allResolved} hint={allResolved ? undefined : "Classify each flagged receipt to continue."}/>
    </div>
  );
};

/* ============================================================ */
/* VAT-BATCH / POST-GL                                           */
/* ============================================================ */

const VatBatchView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let dead = false;
    setData(null);
    setError(null);
    apiJson("/api/expenses")
      .then((result) => !dead && setData(result))
      .catch((e) => !dead && setError(e.message || "Unable to load VAT summary."));
    return () => { dead = true; };
  }, [trip.id, trip.updatedAt, reload]);
  const receipts = (data?.receipts ?? []).filter((r) => r.tripId === trip.id);
  const invoices = (data?.vatInvoices ?? []).filter((v) => v.tripId === trip.id && v.sarsValid);
  const amount = receipts.reduce((total, receipt) => total + receipt.amountZar, 0);
  const vat = invoices.reduce((total, invoice) => total + invoice.vatZar, 0);
  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <div className="section-label">VAT summary — this trip</div>
          <SimulatedBadge detail="Simulated VAT: demonstration rules only. Nothing is filed with SARS."/>
        </div>
        {error ? <div role="alert" style={{color: "var(--rose)", fontSize: 12}}>{error} <button className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}>Retry</button></div> : !data ? <div style={{fontSize: 12, color: "var(--text-3)"}}><RunDot/> Loading receipts and VAT…</div> : <>
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 16, marginBottom: 14}}>
            <Field label="Receipts on this trip" value={receipts.length} mono/>
            <Field label="Recorded receipt total" value={<Rand amount={amount}/>} mono/>
            <Field label="Simulated eligible VAT" value={<Rand amount={vat}/>} mono/>
          </div>
          <div style={{fontSize: 12, color: "var(--text-3)", lineHeight: 1.6}}>
            {invoices.length} eligible demo invoice{invoices.length === 1 ? "" : "s"} from the saved receipts. This summary has not been submitted to SARS.
          </div>
        </>}
      </div>
      <OperationsFooter trip={trip} operations={operations.map((op) => op.key === "post-gl" ? { ...op, label: "Review simulated journal" } : op)} onAdvance={onAdvance} pending={pending || !data}/>
    </div>
  );
};

const PostGlView = ({ trip, operations, onAdvance, pending }: ViewProps) => {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let dead = false;
    setData(null);
    setError(null);
    apiJson("/api/expenses")
      .then((result) => !dead && setData(result))
      .catch((e) => !dead && setError(e.message || "Unable to load journal summary."));
    return () => { dead = true; };
  }, [trip.id, trip.updatedAt, reload]);
  const ledgerCall = (trip.stageOutputs ?? []).flatMap((output) => output.toolCalls ?? []).find((call) => call.fn === "post_to_ledger" && call.ok && call.result?.journalEntry);
  const posted = trip.stage === "done" || Boolean(ledgerCall);
  const receipts = (data?.receipts ?? []).filter((r) => r.tripId === trip.id);
  const invoices = (data?.vatInvoices ?? []).filter((v) => v.tripId === trip.id && v.sarsValid);
  const amount = receipts.reduce((total, receipt) => total + receipt.amountZar, 0);
  const vat = invoices.reduce((total, invoice) => total + invoice.vatZar, 0);
  return (
    <div>
      <div className="card card-shadow" style={{padding: 20}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <Icon name={posted ? "check" : "file"} size={16} color={posted ? "var(--savanna)" : "var(--brand)"}/>
          <div className="section-label">{posted ? "Simulated journal posted" : "Simulated journal — pending posting"}</div>
          <SimulatedBadge detail="Simulated journal entry: nothing is posted to an external ledger."/>
          <Chip tone={posted ? "savanna" : "amber"}>{posted ? "Posted" : "Pending"}</Chip>
        </div>
        {error ? <div role="alert" style={{color: "var(--rose)", fontSize: 12}}>{error} <button className="btn btn--secondary" onClick={() => setReload((n) => n + 1)}>Retry</button></div> : !data ? <div style={{fontSize: 12, color: "var(--text-3)"}}><RunDot/> Loading journal summary…</div> : <>
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 16, marginBottom: 14}}>
            <Field label="Recorded receipt total" value={<Rand amount={amount}/>} mono/>
            <Field label="Simulated eligible VAT" value={<Rand amount={vat}/>} mono/>
            <Field label="Journal reference" value={ledgerCall?.result?.journalEntry || (posted ? "Demo completion recorded" : "Not posted")} mono/>
          </div>
          <div style={{padding: 12, background: "var(--surface-2)", borderRadius: 8, fontSize: 12, color: "var(--text-2)", lineHeight: 1.6}}>
            {posted ? "The simulated posting is recorded for this trip." : "Review this trip's receipt and VAT totals, then confirm the simulated posting."} {trip.stage === "done" ? "Reconciliation is complete." : "Reconciliation remains open until you finish."} No external ledger or SARS submission is made.
          </div>
        </>}
      </div>
      <OperationsFooter trip={trip} operations={operations.map((op) => op.key === "finish-expense" ? { ...op, label: posted ? "Finish reconciliation" : "Post simulated journal & finish" } : op)} onAdvance={onAdvance} pending={pending || !data}/>
    </div>
  );
};

/* ============================================================ */
/* Registry                                                      */
/* ============================================================ */

export const STAGE_VIEWS = {
  "trip-brief": TripBriefView,
  "approval-card": ApprovalCardView,
  "booking-search": BookingSearchView,
  "booking-cart": BookingCartView,
  "payment-card": PaymentCardView,
  "distribution-card": TripItinerary,
  "expense-table": ExpenseTableView,
  "receipt-resolve": ReceiptResolveView,
  "vat-batch-card": VatBatchView,
  "post-gl-card": PostGlView,
} as const;
