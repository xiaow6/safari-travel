// @ts-nocheck
"use client";

import { useState } from "react";
import { Chip, Icon, Rand, RunDot } from "./atoms";

export const MyTripsList = ({ onOpenTrip }) => {
  const [tab, setTab] = useState("upcoming");

  const trips = {
    active: [
      { id: "SF-29481", city: "Cape Town", code: "CPT",
        start: "Today 13:20", end: "Thu 21 May · 21:00",
        status: "in-flight", statusLabel: "Boarding now · FA213",
        people: 1, total: 7800, next: "Boarding in 28 min · Gate B7", progress: 0.05 },
    ],
    upcoming: [
      { id: "SF-29485", city: "Lagos", code: "LOS", start: "Wed 20 May · 14:55", end: "Fri 22 May · 22:50", status: "awaiting-approval", statusLabel: "CFO sign-off pending", people: 1, total: 41240, next: "Awaiting approval · ETA today" },
      { id: "SF-29478", city: "Cape Town", code: "CPT", start: "Tue 19 May · 07:25", end: "Thu 21 May · 21:00", status: "confirmed", statusLabel: "All 5 booked", people: 5, total: 38240, next: "Itineraries sent to team" },
      { id: "SF-29490", city: "Durban", code: "DUR", start: "Mon 25 May · 06:00", end: "Mon 25 May · 19:30", status: "confirmed", statusLabel: "Self-approved", people: 1, total: 1840, next: "Day trip · packed" },
    ],
    past: [
      { id: "SF-29384", city: "Joburg", code: "JNB", start: "10 May", end: "11 May", status: "expense-pending", statusLabel: "Expenses ready to submit", people: 1, total: 4280, expense: 9184 },
      { id: "SF-29320", city: "Pretoria", code: "PRY", start: "28 Apr", end: "28 Apr", status: "completed", statusLabel: "Reconciled", people: 1, total: 720 },
      { id: "SF-29280", city: "Lagos", code: "LOS", start: "12 Apr", end: "14 Apr", status: "completed", statusLabel: "Reconciled", people: 1, total: 41240 },
      { id: "SF-29250", city: "Cape Town", code: "CPT", start: "28 Mar", end: "30 Mar", status: "completed", statusLabel: "Reconciled", people: 4, total: 28400 },
    ],
  };

  const list = trips[tab] || [];

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
        <span className="section-label">Work</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>My Trips</span>
        <div style={{flex: 1}}/>
        <button className="btn btn--primary" style={{fontSize: 11}}><Icon name="plus" size={11}/> New trip</button>
      </header>

      <div style={{padding: "16px 24px 0", borderBottom: "1px solid var(--border)", display: "flex", gap: 4}}>
        {[
          { id: "active", l: "Active", n: trips.active.length, hot: true },
          { id: "upcoming", l: "Upcoming", n: trips.upcoming.length },
          { id: "past", l: "Past", n: trips.past.length },
        ].map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className="btn btn--ghost"
            style={{
              padding: "8px 14px", fontSize: 13, borderRadius: 0,
              borderBottom: `2px solid ${tab === t.id ? "var(--brand)" : "transparent"}`,
              color: tab === t.id ? "var(--text-strong)" : "var(--text-3)",
              fontWeight: tab === t.id ? 500 : 400, marginBottom: -1,
            }}
          >
            {t.l} <Chip tone={t.hot ? "rose" : undefined} dot={t.hot}>{t.n}</Chip>
          </button>
        ))}
      </div>

      <div style={{flex: 1, overflowY: "auto", padding: 24}}>
        <div style={{maxWidth: 1080, margin: "0 auto"}}>
          {tab === "active" && trips.active.length > 0 && (
            <div style={{padding: 14, marginBottom: 18, background: "var(--brand-tint)", border: "1px solid var(--brand-border)", borderRadius: 10, display: "flex", gap: 12, alignItems: "flex-start"}}>
              <Icon name="sparkle" size={14} color="var(--brand)" style={{marginTop: 2}}/>
              <div style={{flex: 1, fontSize: 13, color: "var(--text-2)", lineHeight: 1.55}}>
                <strong style={{color: "var(--text-strong)"}}>Care-02 monitoring your trip:</strong> Your CPT flight is on time. Weather light rain Thu am. Hotel power backup confirmed (Eskom stage 2 tonight). Bolt confirmed for 11:42 pickup.
              </div>
            </div>
          )}
          {tab === "past" && (
            <div style={{padding: 14, marginBottom: 18, background: "var(--brand-tint)", border: "1px solid var(--brand-border)", borderRadius: 10, display: "flex", gap: 12, alignItems: "flex-start"}}>
              <Icon name="sparkle" size={14} color="var(--brand)" style={{marginTop: 2}}/>
              <div style={{flex: 1, fontSize: 13, color: "var(--text-2)", lineHeight: 1.55}}>
                <strong style={{color: "var(--text-strong)"}}>1 trip ready for expenses:</strong> The Joburg trip auto-reconciled. R 9 184 · R 1 198 VAT recoverable. <strong>Tap the trip below to review and submit.</strong>
              </div>
            </div>
          )}

          <div data-testid="trips-list" style={{display: "flex", flexDirection: "column", gap: 12}}>
            {list.map(t => <TripCard key={t.id} trip={t} onOpen={() => onOpenTrip(t)}/>)}
          </div>
        </div>
      </div>
    </div>
  );
};

const TripCard = ({ trip, onOpen }) => {
  const statusTones = {
    "in-flight": { tone: "brand", dot: true },
    "awaiting-approval": { tone: "amber", dot: true },
    confirmed: { tone: "savanna" },
    "expense-pending": { tone: "rose", dot: true },
    completed: { tone: undefined },
  };
  const s = statusTones[trip.status];
  return (
    <div
      data-testid={`trip-${trip.id}`}
      onClick={onOpen}
      style={{
        padding: 18, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12,
        cursor: "pointer", transition: "all 120ms",
        display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr) minmax(180px, 0.8fr) auto",
        gap: 16, alignItems: "center",
      }}
      onMouseEnter={e => { e.currentTarget.style.borderColor = "var(--brand-border)"; e.currentTarget.style.background = "var(--hover)"; }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = "var(--border)"; e.currentTarget.style.background = "var(--surface)"; }}
    >
      <div style={{minWidth: 0}}>
        <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 4}}>
          <span className="mono" style={{fontSize: 10, color: "var(--text-3)", letterSpacing: "0.06em"}}>{trip.id}</span>
          {trip.people > 1 && <Chip><Icon name="users" size={9}/> {trip.people}</Chip>}
        </div>
        <div style={{display: "flex", alignItems: "center", gap: 8}}>
          <span className="serif" style={{fontSize: 22, fontWeight: 400, color: "var(--text-strong)", letterSpacing: "-0.01em"}}>{trip.city}</span>
          <span className="mono" style={{fontSize: 11, color: "var(--text-3)"}}>{trip.code}</span>
        </div>
        <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 4}}>{trip.start} → {trip.end}</div>
      </div>
      <div style={{minWidth: 0}}>
        <Chip tone={s.tone} dot={s.dot}>{trip.statusLabel}</Chip>
        {trip.next && <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 6, lineHeight: 1.4}}>{trip.next}</div>}
      </div>
      <div style={{textAlign: "right", minWidth: 0}}>
        <div className="mono tnum" style={{fontSize: 18, color: "var(--text-strong)"}}>
          <Rand amount={trip.total}/>
        </div>
        {trip.expense && (
          <div style={{fontSize: 10, color: "var(--rose)", marginTop: 2, fontFamily: "var(--font-mono)"}}>
            + <Rand amount={trip.expense - trip.total}/> expenses
          </div>
        )}
      </div>
      <Icon name="chevron" size={14} color="var(--text-3)"/>
    </div>
  );
};

export const TripDetail = ({ trip, onBack, onChangeTrip, onFileExpense }) => (
  <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
    <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
      <button className="btn btn--ghost btn--icon" onClick={onBack}><Icon name="arrowL" size={14}/></button>
      <span className="section-label">My Trips</span>
      <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>{trip.id}</span>
      <Chip tone={trip.status === "completed" ? undefined : "brand"} dot={trip.status !== "completed"}>{trip.statusLabel}</Chip>
      <div style={{flex: 1}}/>
      <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="share" size={11}/> Share</button>
      <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="download" size={11}/> Pack</button>
    </header>

    <div style={{flex: 1, overflowY: "auto"}}>
      <div style={{maxWidth: 1080, margin: "0 auto", padding: "28px 32px"}}>
        <div style={{marginBottom: 24}}>
          <div className="section-label" style={{marginBottom: 8}}>{trip.start} → {trip.end}</div>
          <h1 className="serif" style={{margin: 0, fontSize: "clamp(32px, 4.5vw, 48px)", fontWeight: 400, letterSpacing: "-0.025em", color: "var(--text-strong)", lineHeight: 1.05}}>
            {trip.city}
          </h1>
          {trip.people > 1 && <div style={{fontSize: 13, color: "var(--text-3)", marginTop: 8}}>{trip.people} travellers · group trip</div>}
        </div>

        {trip.status !== "completed" && (
          <div style={{
            padding: 16, marginBottom: 20,
            background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12,
            display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap",
          }}>
            {trip.status === "expense-pending" && (
              <>
                <Icon name="sparkle" size={14} color="var(--brand)"/>
                <div style={{flex: 1, minWidth: 200, fontSize: 13, color: "var(--text-2)"}}>
                  <strong style={{color: "var(--text-strong)"}}>AI reconciled 14 receipts · R 9 184 total · R 1 198 VAT recoverable.</strong> One Truth Coffee receipt needs your review.
                </div>
                <button className="btn btn--secondary" style={{fontSize: 12}}><Icon name="eye" size={11}/> View AI&apos;s work</button>
                <button data-testid="file-expense" className="btn btn--primary" style={{fontSize: 12}} onClick={onFileExpense}>
                  Review &amp; submit · R 9 184
                </button>
              </>
            )}
            {trip.status === "confirmed" && (
              <>
                <div style={{flex: 1, fontSize: 13, color: "var(--text-2)"}}>
                  <strong style={{color: "var(--text-strong)"}}>All bookings confirmed.</strong> You can change dates, swap hotel, add a leg, or cancel.
                </div>
                <button className="btn btn--ghost" style={{fontSize: 12, color: "var(--rose)"}}><Icon name="x" size={11}/> Cancel</button>
                <button data-testid="change-trip" className="btn btn--secondary" style={{fontSize: 12}} onClick={onChangeTrip}>
                  <Icon name="edit" size={11}/> Request change
                </button>
              </>
            )}
            {trip.status === "in-flight" && (
              <>
                <RunDot/>
                <div style={{flex: 1, fontSize: 13, color: "var(--text-2)"}}>
                  <strong style={{color: "var(--text-strong)"}}>{trip.next}</strong>
                </div>
                <button className="btn btn--secondary" style={{fontSize: 12}}><Icon name="qr" size={11}/> Boarding pass</button>
                <button className="btn btn--primary" style={{fontSize: 12}}><Icon name="phone" size={11}/> Call Care-02</button>
              </>
            )}
            {trip.status === "awaiting-approval" && (
              <>
                <Icon name="clock" size={14} color="var(--brand)"/>
                <div style={{flex: 1, fontSize: 13, color: "var(--text-2)"}}>
                  <strong style={{color: "var(--text-strong)"}}>Awaiting S. Naidoo (Dept head) → then CFO co-sign.</strong> Avg response time: 47 min.
                </div>
                <button className="btn btn--secondary" style={{fontSize: 12}}><Icon name="bell" size={11}/> Nudge</button>
                <button className="btn btn--ghost" style={{fontSize: 12, color: "var(--rose)"}}>Withdraw</button>
              </>
            )}
          </div>
        )}

        <div style={{display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(260px, 320px)", gap: 20}}>
          <div style={{display: "flex", flexDirection: "column", gap: 20, minWidth: 0}}>
            <div className="card">
              <div style={{padding: "14px 18px", borderBottom: "1px solid var(--border)"}}>
                <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Itinerary</div>
              </div>
              <div style={{padding: 18}}>
                <Timeline trip={trip}/>
              </div>
            </div>

            <div className="card" style={{padding: 18}}>
              <div className="section-label" style={{marginBottom: 12}}>Documents</div>
              <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10}}>
                {[
                  { l: "Boarding pass · outbound", icon: "qr", code: "Y8N4PE" },
                  { l: "Boarding pass · return", icon: "qr", code: "K3MP21" },
                  { l: "Hotel confirmation", icon: "file", code: "RAD-1284" },
                  { l: "Ground · 4 vouchers", icon: "car", code: "BOLT corp" },
                ].map((d, i) => (
                  <div key={i} style={{padding: "10px 12px", background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8, display: "flex", alignItems: "center", gap: 10}}>
                    <Icon name={d.icon} size={14} color="var(--text-3)"/>
                    <div style={{flex: 1, minWidth: 0}}>
                      <div style={{fontSize: 12, color: "var(--text-strong)"}}>{d.l}</div>
                      <div className="mono" style={{fontSize: 10, color: "var(--text-3)"}}>{d.code}</div>
                    </div>
                    <Icon name="download" size={11} color="var(--text-3)"/>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div style={{display: "flex", flexDirection: "column", gap: 16}}>
            <div className="card" style={{padding: 16}}>
              <div className="section-label" style={{marginBottom: 10}}>Breakdown</div>
              {[
                { l: "Flights", v: 1480 },
                { l: "Hotel · 2 nts", v: 5800 },
                { l: "Ground · 3 transfers", v: 520 },
              ].map(r => (
                <div key={r.l} style={{display: "flex", justifyContent: "space-between", fontSize: 12, padding: "5px 0"}}>
                  <span style={{color: "var(--text-2)"}}>{r.l}</span>
                  <span className="mono tnum" style={{color: "var(--text-strong)"}}><Rand amount={r.v}/></span>
                </div>
              ))}
              <div style={{borderTop: "1px solid var(--border)", marginTop: 8, paddingTop: 8, display: "flex", justifyContent: "space-between", fontSize: 13}}>
                <span style={{color: "var(--text-strong)", fontWeight: 500}}>Total</span>
                <span className="mono tnum" style={{color: "var(--text-strong)", fontWeight: 500}}><Rand amount={trip.total}/></span>
              </div>
              <div style={{marginTop: 12, fontSize: 11, color: "var(--text-3)"}}>
                Charged to <span className="mono">RISK-OPS-2026</span> · VAT R 1 014 to recover
              </div>
            </div>

            <div className="card" style={{padding: 16}}>
              <div className="section-label" style={{marginBottom: 10}}>AI saved you</div>
              <div className="mono tnum" style={{fontSize: 22, color: "var(--savanna)"}}><Rand amount={1280}/></div>
              <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 4}}>vs. default sort</div>
              <div style={{marginTop: 10, fontSize: 11, color: "var(--text-2)", lineHeight: 1.55}}>
                Chose FlySafair over SAA (−R 840), V&amp;A Radisson over Westin (−R 420 per night), Bolt over Uber X (−R 60). All within your preferences.
              </div>
            </div>

            {(trip.status === "in-flight" || trip.status === "confirmed") && (
              <div className="card" style={{padding: 16}}>
                <div className="section-label" style={{marginBottom: 10}}>Care-02 watching for</div>
                <div style={{display: "flex", flexDirection: "column", gap: 8, fontSize: 11, color: "var(--text-2)"}}>
                  {[
                    "Flight delays · cancellations",
                    "Eskom stage 3+ in CPT",
                    "Hotel issues · power outages",
                    "Weather impact on transfers",
                  ].map((l) => (
                    <div key={l} style={{display: "flex", alignItems: "center", gap: 6}}>
                      <Icon name="check" size={11} color="var(--savanna)"/>
                      <span>{l}</span>
                    </div>
                  ))}
                </div>
                <button className="btn btn--ghost" style={{marginTop: 12, fontSize: 11, width: "100%", justifyContent: "center"}}>
                  <Icon name="chat" size={11}/> Message Care-02
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  </div>
);

const Timeline = ({ trip }) => {
  const events = trip.code === "CPT" && trip.id === "SF-29481" ? [
    { time: "Today 11:42", icon: "car", title: "Uber Comfort", sub: "Rosebank → OR Tambo · 38 min", code: "BK4-3X", state: "next" },
    { time: "Today 13:20", icon: "plane2", title: "FlySafair FA213", sub: "JNB → CPT · Seat 14F", code: "Y8N4PE", state: "upcoming" },
    { time: "Today 16:00", icon: "hotel", title: "Radisson Red V&A", sub: "2 nights · Deluxe Queen", code: "RAD-1284", state: "upcoming" },
    { time: "Today 18:30", icon: "coffee", title: "Test Kitchen · dinner", sub: "Reserved for 2 by Care-02", state: "ai" },
    { time: "Thu 21 · 18:50", icon: "plane2", title: "FlySafair FA216 return", sub: "CPT → JNB · Seat 12A", code: "K3MP21", state: "upcoming" },
  ] : trip.code === "JNB" ? [
    { time: "10 May · 13:20", icon: "plane2", title: "Mango JE173", sub: "CPT → JNB · economy", state: "done" },
    { time: "10 May · 16:00", icon: "hotel", title: "Radisson Sandton", sub: "1 night · breakfast incl", state: "done" },
    { time: "11 May · 18:30", icon: "plane2", title: "Mango JE176 return", sub: "JNB → CPT", state: "done" },
  ] : [
    { time: "TBD", icon: "plane2", title: "Itinerary will appear here after approval", sub: "", state: "pending" },
  ];

  return (
    <div>
      {events.map((e, i, arr) => (
        <div key={i} style={{display: "flex", gap: 14, marginBottom: i < arr.length - 1 ? 16 : 0, position: "relative"}}>
          <div style={{display: "flex", flexDirection: "column", alignItems: "center"}}>
            <div style={{
              width: 34, height: 34, borderRadius: 10,
              background: e.state === "next" ? "var(--brand)" : e.state === "ai" ? "var(--brand-tint)" : "var(--surface-2)",
              color: e.state === "next" ? "var(--bg)" : e.state === "ai" ? "var(--brand)" : e.state === "done" ? "var(--text-3)" : "var(--text-2)",
              display: "grid", placeItems: "center",
              border: `1px solid ${e.state === "next" ? "var(--brand)" : "var(--border)"}`,
            }}>
              <Icon name={e.icon} size={14}/>
            </div>
            {i < arr.length - 1 && <div style={{flex: 1, width: 1, background: "var(--border)", marginTop: 4, minHeight: 30}}/>}
          </div>
          <div style={{flex: 1, paddingTop: 4, minWidth: 0}}>
            <div style={{fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>{e.time}</div>
            <div style={{display: "flex", alignItems: "center", gap: 6, marginTop: 3}}>
              <span style={{fontSize: 13, fontWeight: 500, color: e.state === "done" ? "var(--text-3)" : "var(--text-strong)"}}>{e.title}</span>
              {e.state === "next" && <Chip tone="brand" dot>Next</Chip>}
              {e.state === "ai" && <Chip tone="brand">AI-added</Chip>}
              {e.state === "done" && <Icon name="check" size={11} color="var(--savanna)"/>}
            </div>
            {e.sub && <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>{e.sub}</div>}
            {e.code && (
              <div style={{marginTop: 6, display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 6px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--surface-2)", fontSize: 10, color: "var(--text-2)", fontFamily: "var(--font-mono)"}}>
                <Icon name="qr" size={9}/> {e.code}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
};

export const ChangeFlow = ({ trip, onBack, onConfirm }) => {
  const [step, setStep] = useState("intent");

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
        <button className="btn btn--ghost btn--icon" onClick={onBack}><Icon name="arrowL" size={14}/></button>
        <span className="section-label">{trip.id} · Change request</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>{trip.city}</span>
        <div style={{flex: 1}}/>
        <Chip tone="amber" dot>Change in progress</Chip>
      </header>

      <div style={{flex: 1, overflowY: "auto"}}>
        <div style={{maxWidth: 900, margin: "0 auto", padding: "32px 32px"}}>
          <div style={{display: "flex", gap: 8, marginBottom: 28, flexWrap: "wrap"}}>
            {[
              { id: "intent", l: "1. Tell AI what's changing" },
              { id: "options", l: "2. Review AI's options" },
              { id: "review", l: "3. Confirm" },
            ].map((s, i) => (
              <Chip key={s.id} tone={step === s.id ? "brand" : i < ["intent", "options", "review"].indexOf(step) ? "savanna" : undefined} dot={step === s.id}>
                {s.l}
              </Chip>
            ))}
          </div>

          {step === "intent" && <ChangeIntent onNext={() => setStep("options")}/>}
          {step === "options" && <ChangeOptions onNext={() => setStep("review")} onBack={() => setStep("intent")}/>}
          {step === "review" && <ChangeReview onConfirm={onConfirm} onBack={() => setStep("options")}/>}
        </div>
      </div>
    </div>
  );
};

const ChangeIntent = ({ onNext }) => (
  <>
    <h1 className="serif" style={{margin: 0, fontSize: "clamp(24px, 3.5vw, 36px)", fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.1}}>
      What&apos;s changing about this trip?
    </h1>
    <p style={{fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, marginTop: 10, marginBottom: 24}}>
      Describe the change in your own words. I&apos;ll figure out what needs to rebook.
    </p>

    <div style={{background: "var(--surface)", border: "1px solid var(--border-strong)", borderRadius: 14, padding: 4, marginBottom: 16, boxShadow: "var(--shadow-card)"}}>
      <textarea
        rows={3}
        defaultValue="My FSCA meeting moved from Wed to Fri. Push the return flight to Sat morning."
        style={{width: "100%", border: "none", outline: "none", background: "transparent", resize: "none", padding: "14px 16px", fontSize: 14, lineHeight: 1.5, color: "var(--text-strong)", fontFamily: "inherit"}}
      />
      <div style={{padding: "8px 14px 10px", display: "flex", gap: 6, alignItems: "center", borderTop: "1px solid var(--divider)"}}>
        <button className="btn btn--ghost" style={{fontSize: 11, padding: "4px 8px"}}><Icon name="calendar" size={11}/> Pick dates</button>
        <div style={{flex: 1}}/>
        <button className="btn btn--primary" style={{padding: "6px 14px"}} onClick={onNext}>
          Let AI plan the change <Icon name="arrow" size={12}/>
        </button>
      </div>
    </div>

    <div className="section-label" style={{marginBottom: 10}}>Or common changes</div>
    <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 8}}>
      {[
        { i: "calendar", l: "Change dates" },
        { i: "hotel", l: "Different hotel" },
        { i: "plane2", l: "Different flight" },
        { i: "plus", l: "Add another leg" },
        { i: "user", l: "Change traveller" },
        { i: "x", l: "Cancel trip" },
      ].map(o => (
        <button key={o.l} className="btn btn--secondary" style={{padding: "10px 12px", justifyContent: "flex-start", fontSize: 12}}>
          <Icon name={o.i} size={12}/> {o.l}
        </button>
      ))}
    </div>
  </>
);

const ChangeOptions = ({ onNext, onBack }) => (
  <>
    <div style={{display: "flex", alignItems: "flex-start", gap: 24, marginBottom: 20, flexWrap: "wrap"}}>
      <div style={{flex: 1, minWidth: 280}}>
        <h1 className="serif" style={{margin: 0, fontSize: "clamp(22px, 3vw, 32px)", fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.1}}>
          I found 3 ways to make this change.
        </h1>
        <p style={{fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, marginTop: 10}}>
          Same outbound flight kept (cheapest). Return swapped to Sat. Extra hotel night added.
        </p>
      </div>
      <Chip tone="brand" dot>3 options · ranked by cost</Chip>
    </div>

    <div style={{display: "flex", flexDirection: "column", gap: 10, marginBottom: 24}}>
      <ChangeOption rank="1" title="Same FlySafair return on Sat 22 · 14:25" diff="+1 night Radisson · same room" cost={3050} costLabel="change cost" tags={[{t: "brand", l: "AI pick"}, {t: "savanna", l: "Cheapest"}]} ok="Approved automatically (under R 5k delta cap)" rec/>
      <ChangeOption rank="2" title="Mango return on Sat 22 · 08:30" diff="+1 night Radisson · same room" cost={2940} costLabel="change cost" tags={[{t: "savanna", l: "Cheaper by R 110"}, {t: "amber", l: "Early morning"}]}/>
      <ChangeOption rank="3" title="Keep original Thu return, fly back Fri eve for meeting" diff="Re-route via half-day" cost={-840} costLabel="saves" tags={[{t: "savanna", l: "Refund"}, {t: "amber", l: "Tight schedule"}]}/>
    </div>

    <div style={{display: "flex", gap: 10, alignItems: "center"}}>
      <button className="btn btn--ghost" onClick={onBack}><Icon name="arrowL" size={12}/> Back</button>
      <div style={{flex: 1}}/>
      <button className="btn btn--primary" onClick={onNext}>
        Continue with Option 1 <Icon name="arrow" size={12}/>
      </button>
    </div>
  </>
);

const ChangeOption = ({ rank, title, diff, cost, costLabel, tags, ok, rec }) => (
  <div style={{
    padding: 16,
    background: "var(--surface)",
    border: `1px solid ${rec ? "var(--brand-border)" : "var(--border)"}`,
    borderLeft: rec ? "3px solid var(--brand)" : "1px solid var(--border)",
    borderRadius: 12,
    display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) auto", gap: 14, alignItems: "center",
  }}>
    <div style={{
      width: 28, height: 28, borderRadius: "50%",
      background: rec ? "var(--brand)" : "var(--surface-2)",
      color: rec ? "var(--bg)" : "var(--text-2)",
      display: "grid", placeItems: "center", fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700,
    }}>{rank}</div>
    <div style={{minWidth: 0}}>
      <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)", marginBottom: 4}}>{title}</div>
      <div style={{fontSize: 11, color: "var(--text-3)", marginBottom: 6}}>{diff}</div>
      <div style={{display: "flex", gap: 5, flexWrap: "wrap"}}>
        {tags.map((t, i) => <Chip key={i} tone={t.t}>{t.l}</Chip>)}
        {ok && <Chip tone="savanna" dot>{ok}</Chip>}
      </div>
    </div>
    <div style={{textAlign: "right"}}>
      <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>{costLabel}</div>
      <div className="mono tnum" style={{fontSize: 18, color: cost < 0 ? "var(--savanna)" : "var(--text-strong)", marginTop: 2}}>
        {cost < 0 ? "−" : "+"}<Rand amount={Math.abs(cost)}/>
      </div>
    </div>
  </div>
);

const ChangeReview = ({ onConfirm, onBack }) => (
  <>
    <h1 className="serif" style={{margin: 0, fontSize: "clamp(22px, 3vw, 32px)", fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.1}}>
      Confirm the change.
    </h1>
    <p style={{fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, marginTop: 10, marginBottom: 24}}>
      I&apos;ll execute everything in one go: cancel old return, book new, extend hotel, update calendar, notify dependents.
    </p>

    <div className="card" style={{padding: 20, marginBottom: 16}}>
      <div className="section-label" style={{marginBottom: 14}}>What changes</div>
      <div style={{display: "flex", flexDirection: "column", gap: 12}}>
        <DiffRow icon="plane2" cat="Return flight" before="FlySafair FA216 · Thu 21 May · 18:50" before2="seat 12A" after="FlySafair FA218 · Sat 22 May · 14:25" after2="seat 14C" delta={1420}/>
        <DiffRow icon="hotel" cat="Hotel" before="Radisson Red · 2 nights · Tue-Thu" before2="Deluxe Queen · R 5 800" after="Radisson Red · 3 nights · Tue-Fri" after2="same room · R 8 700" delta={1900}/>
        <DiffRow icon="car" cat="Ground transport" before="2 transfers" before2="CPT airport ↔ hotel" after="2 transfers · times shifted" after2="no extra cost" delta={0} neutral/>
      </div>

      <div style={{
        marginTop: 18, padding: "14px 16px",
        background: "var(--surface-2)", borderRadius: 10,
        display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10,
      }}>
        <div>
          <div className="section-label">Total change</div>
          <div className="mono tnum" style={{fontSize: 22, color: "var(--text-strong)", marginTop: 2}}>+<Rand amount={3320}/></div>
        </div>
        <Chip tone="savanna" dot>Under R 5k delta · auto-approved</Chip>
      </div>
    </div>

    <div className="card" style={{padding: 16, marginBottom: 24, display: "flex", gap: 12, alignItems: "flex-start"}}>
      <Icon name="info" size={14} color="var(--text-3)" style={{marginTop: 2}}/>
      <div style={{flex: 1, fontSize: 12, color: "var(--text-2)", lineHeight: 1.55}}>
        After confirming, I&apos;ll also: notify L. Mthembu (your dinner partner Wed), update your team calendar invite for Fri, and check if the meeting venue still has parking on Sat morning.
      </div>
    </div>

    <div style={{display: "flex", gap: 10, alignItems: "center"}}>
      <button className="btn btn--ghost" onClick={onBack}><Icon name="arrowL" size={12}/> Back</button>
      <div style={{flex: 1}}/>
      <button className="btn btn--secondary">Save as draft</button>
      <button data-testid="confirm-change" className="btn btn--primary" onClick={onConfirm}>
        <Icon name="check" size={12}/> Confirm change · execute
      </button>
    </div>
  </>
);

const DiffRow = ({ icon, cat, before, before2, after, after2, delta, neutral }) => (
  <div style={{display: "grid", gridTemplateColumns: "auto minmax(0, 1fr) minmax(0, 1fr) auto", gap: 14, alignItems: "center"}}>
    <div style={{
      width: 28, height: 28, borderRadius: 8,
      background: "var(--surface-2)", color: "var(--text-3)",
      display: "grid", placeItems: "center", border: "1px solid var(--border)",
    }}><Icon name={icon} size={13}/></div>
    <div style={{minWidth: 0}}>
      <div className="section-label" style={{marginBottom: 2}}>{cat} · before</div>
      <div style={{fontSize: 12, color: "var(--text-3)", textDecoration: neutral ? "none" : "line-through"}}>{before}</div>
      <div style={{fontSize: 11, color: "var(--text-mute)"}}>{before2}</div>
    </div>
    <div style={{minWidth: 0}}>
      <div className="section-label" style={{marginBottom: 2, color: "var(--brand)"}}>after</div>
      <div style={{fontSize: 12, color: "var(--text-strong)", fontWeight: 500}}>{after}</div>
      <div style={{fontSize: 11, color: "var(--text-3)"}}>{after2}</div>
    </div>
    <div className="mono tnum" style={{fontSize: 14, color: delta === 0 ? "var(--text-3)" : "var(--text-strong)"}}>
      {delta === 0 ? "—" : <>+<Rand amount={delta}/></>}
    </div>
  </div>
);
