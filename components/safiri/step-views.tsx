// @ts-nocheck
"use client";

import { useState } from "react";
import { Avatar, Chip, Icon, Logo, Rand } from "./atoms";

const Step1_TripBrief = ({ task, onAdvance }) => (
  <div style={{padding: "24px 28px", maxWidth: 920, margin: "0 auto"}}>
    <div style={{display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 18}}>
      <div style={{flex: 1}}>
        <h2 className="serif" style={{margin: 0, fontSize: "clamp(20px, 3vw, 28px)", fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.15}}>
          I parsed your request into a trip brief.<br/>
          Please confirm before I plan the rest.
        </h2>
        <p style={{margin: "10px 0 0", fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, maxWidth: 540}}>
          Each field below is editable. If you change anything, I&apos;ll re-plan automatically.
        </p>
      </div>
      <Chip tone="brand" dot>Drafted by Safiri · 0.9s</Chip>
    </div>

    <div className="card card-shadow" style={{padding: 24}}>
      <div style={{display: "grid", gridTemplateColumns: "180px 1fr", gap: "20px 32px"}}>
        <BriefField label="Trip type">
          <Chip tone="brand">Group · business</Chip>
          <span style={{fontSize: 12, color: "var(--text-3)"}}>5 travellers · 1 organiser</span>
        </BriefField>

        <BriefField label="Purpose">
          <input className="input" defaultValue="FSCA quarterly review · Risk team workshop"/>
        </BriefField>

        <BriefField label="Destination">
          <div style={{display: "flex", gap: 10, alignItems: "center"}}>
            <input className="input" defaultValue="Cape Town" style={{maxWidth: 200}}/>
            <Chip>V&amp;A Waterfront preference</Chip>
          </div>
        </BriefField>

        <BriefField label="Dates">
          <div style={{display: "flex", gap: 10, alignItems: "center"}}>
            <div className="input" style={{maxWidth: 160, display: "flex", alignItems: "center", gap: 8}}>
              <Icon name="calendar" size={12} color="var(--text-3)"/>
              <span>Tue 19 May</span>
            </div>
            <span style={{color: "var(--text-3)"}}>→</span>
            <div className="input" style={{maxWidth: 160, display: "flex", alignItems: "center", gap: 8}}>
              <Icon name="calendar" size={12} color="var(--text-3)"/>
              <span>Thu 21 May</span>
            </div>
            <Chip>3 days · 2 nights</Chip>
          </div>
        </BriefField>

        <BriefField label="Travellers" hint="Tap to remove">
          <div style={{display: "flex", flexWrap: "wrap", gap: 6}}>
            {[
              { n: "Sipho van Rooyen", role: "Director (organiser)", you: true },
              { n: "Lerato Mthembu", role: "Senior Manager" },
              { n: "Thabo Sithole", role: "Risk Analyst" },
              { n: "Naledi Khumalo", role: "Risk Analyst" },
              { n: "Kgosi Nkosi", role: "Engineer · Platform" },
            ].map((p, i) => (
              <div key={i} style={{
                display: "inline-flex", alignItems: "center", gap: 8,
                padding: "4px 10px 4px 4px",
                background: p.you ? "var(--brand-tint)" : "var(--surface-2)",
                border: `1px solid ${p.you ? "var(--brand-border)" : "var(--border)"}`,
                borderRadius: 999,
                fontSize: 12,
              }}>
                <Avatar name={p.n} size={20}/>
                <span style={{color: "var(--text-strong)"}}>{p.n}</span>
                <span style={{color: "var(--text-3)", fontSize: 10}}>{p.role}</span>
                {!p.you && <Icon name="x" size={11} color="var(--text-3)" style={{cursor: "pointer"}}/>}
              </div>
            ))}
            <button className="btn btn--ghost" style={{fontSize: 11, padding: "4px 10px"}}>
              <Icon name="plus" size={11}/> Add
            </button>
          </div>
        </BriefField>

        <BriefField label="Estimated total" hint="AI estimate · refined after search">
          <div style={{display: "flex", alignItems: "baseline", gap: 12}}>
            <span className="mono tnum" style={{fontSize: 24, color: "var(--text-strong)"}}>
              <Rand amount={42500}/>
            </span>
            <span style={{fontSize: 11, color: "var(--text-3)"}}>≈ R 8 500 per person</span>
          </div>
        </BriefField>

        <BriefField label="Cost centre">
          <div style={{display: "flex", gap: 10, alignItems: "center"}}>
            <input className="input" defaultValue="RISK-OPS-2026" style={{maxWidth: 220}}/>
            <Chip tone="savanna" dot>Budget available · R 184k remaining</Chip>
          </div>
        </BriefField>

        <BriefField label="Special requests">
          <input className="input" placeholder="None" defaultValue="One vegetarian (Lerato). Late check-in Tuesday for Thabo."/>
        </BriefField>
      </div>

      <div style={{
        marginTop: 20, padding: 12,
        background: "var(--brand-tint)",
        border: "1px solid var(--brand-border)",
        borderRadius: 10,
        display: "flex", gap: 10, alignItems: "flex-start",
      }}>
        <Icon name="sparkle" size={14} color="var(--brand)" style={{marginTop: 2}}/>
        <div style={{flex: 1, fontSize: 12, color: "var(--text-2)", lineHeight: 1.5}}>
          <strong style={{color: "var(--text-strong)"}}>Note:</strong> Your direct budget covers your own travel, but a 5-person group at this estimate is <strong>over the Tier 3 self-approval threshold (R 35k)</strong>. I&apos;ll route this to your direct manager (L. Tshabalala) automatically after we finalise the booking. You&apos;ll see the approval step in this plan.
        </div>
      </div>
    </div>

    <div style={{marginTop: 18, display: "flex", alignItems: "center", gap: 10}}>
      <button className="btn btn--ghost" style={{color: "var(--text-3)"}}>
        <Icon name="x" size={12}/> Cancel task
      </button>
      <div style={{flex: 1}}/>
      <button className="btn btn--secondary">
        <Icon name="refresh" size={12}/> Re-plan with my changes
      </button>
      <button data-testid="confirm-brief" className="btn btn--primary" onClick={onAdvance}>
        Confirm brief · continue <Icon name="arrow" size={12}/>
      </button>
    </div>
  </div>
);

const BriefField = ({ label, hint, children }) => (
  <>
    <div>
      <div style={{fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)", textTransform: "uppercase", letterSpacing: "0.06em"}}>{label}</div>
      {hint && <div style={{fontSize: 10, color: "var(--text-mute)", marginTop: 2}}>{hint}</div>}
    </div>
    <div style={{display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start"}}>{children}</div>
  </>
);

const Step2_PassportCollect = ({ task, onAdvance }) => {
  const team = [
    { n: "Lerato Mthembu", role: "Senior Manager", status: "submitted", time: "12 min ago", docs: ["ID book", "Frequent flyer #"] },
    { n: "Thabo Sithole", role: "Risk Analyst", status: "submitted", time: "8 min ago", docs: ["ID book"] },
    { n: "Naledi Khumalo", role: "Risk Analyst", status: "viewed", time: "viewed 4m ago" },
    { n: "Kgosi Nkosi", role: "Engineer · Platform", status: "pending", time: "not opened" },
  ];

  return (
    <div style={{padding: "24px 32px", maxWidth: 1080}}>
      <div style={{display: "flex", alignItems: "flex-start", gap: 24, marginBottom: 24}}>
        <div style={{flex: 1}}>
          <h2 className="serif" style={{margin: 0, fontSize: "clamp(20px, 3vw, 28px)", fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.15}}>
            Collecting passenger details from your team.
          </h2>
          <p style={{margin: "10px 0 0", fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, maxWidth: 560}}>
            I sent each colleague a private one-time link via WhatsApp and email. They scan and fill in <strong>under 60 seconds</strong> — ID number for domestic, passport for international. Reminders auto-send every 2 hours.
          </p>
        </div>
        <Chip tone="brand" dot>2 of 4 received · ETA full set 35 min</Chip>
      </div>

      <div style={{display: "grid", gridTemplateColumns: "minmax(260px, 320px) minmax(0, 1fr)", gap: 20}}>
        <div className="card card-shadow" style={{padding: 20, display: "flex", flexDirection: "column", gap: 14}}>
          <div className="section-label">Share collection link</div>
          <div style={{
            aspectRatio: "1 / 1",
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            borderRadius: 12,
            padding: 16,
            display: "grid", placeItems: "center",
          }}>
            <FakeQR/>
          </div>
          <div style={{
            padding: 10,
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-2)",
            display: "flex", alignItems: "center", gap: 6,
          }}>
            <span style={{flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>
              safiri.ai/t/CPT-29481/join
            </span>
            <button className="btn btn--ghost" style={{padding: 4}}>
              <Icon name="copy" size={12}/>
            </button>
          </div>
          <div style={{display: "flex", gap: 6}}>
            <button className="btn btn--secondary" style={{flex: 1, justifyContent: "center", fontSize: 11}}>
              <Icon name="phone" size={11}/> WhatsApp
            </button>
            <button className="btn btn--secondary" style={{flex: 1, justifyContent: "center", fontSize: 11}}>
              <Icon name="mail" size={11}/> Email
            </button>
          </div>
          <div style={{fontSize: 11, color: "var(--text-3)", lineHeight: 1.5, padding: "10px 0", borderTop: "1px solid var(--border)"}}>
            <Icon name="lock" size={11} style={{verticalAlign: "middle", marginRight: 4}}/>
            Link valid for <strong style={{color: "var(--text-2)"}}>this task only</strong>. Auto-revokes after 48h or when this booking is confirmed.
          </div>
        </div>

        <div className="card" style={{overflow: "hidden"}}>
          <div style={{padding: "12px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 10}}>
            <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Team status</div>
            <div style={{flex: 1}}/>
            <button className="btn btn--ghost" style={{fontSize: 11}}>
              <Icon name="refresh" size={11}/> Re-send to pending
            </button>
          </div>

          <div style={{display: "grid", gridTemplateColumns: "2fr 1fr 1.4fr 80px", padding: "8px 16px", borderBottom: "1px solid var(--border)", fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>
            <span>Traveller</span>
            <span>Status</span>
            <span>Last activity</span>
            <span></span>
          </div>

          <div style={{display: "grid", gridTemplateColumns: "2fr 1fr 1.4fr 80px", padding: "12px 16px", alignItems: "center", borderBottom: "1px solid var(--divider)", fontSize: 12, background: "var(--surface-2)"}}>
            <div style={{display: "flex", alignItems: "center", gap: 10}}>
              <Avatar name="Sipho van Rooyen" size={28}/>
              <div>
                <div style={{color: "var(--text-strong)", fontWeight: 500, display: "flex", alignItems: "center", gap: 6}}>
                  Sipho van Rooyen <Chip>You</Chip>
                </div>
                <div style={{fontSize: 11, color: "var(--text-3)"}}>Director · organiser</div>
              </div>
            </div>
            <Chip tone="savanna" dot>On file</Chip>
            <span style={{fontSize: 11, color: "var(--text-3)"}}>Passport · ZA · expires 2031</span>
            <Icon name="check" size={14} color="var(--savanna)"/>
          </div>

          {team.map((p, i) => (
            <TeamRow key={i} {...p} last={i === team.length - 1}/>
          ))}
        </div>
      </div>

      <div style={{marginTop: 24, display: "flex", alignItems: "center", gap: 10}}>
        <button className="btn btn--ghost"><Icon name="arrowL" size={12}/> Back to brief</button>
        <div style={{flex: 1}}/>
        <button className="btn btn--secondary">Continue without Kgosi &amp; Naledi</button>
        <button className="btn btn--primary" onClick={onAdvance}>
          Continue to booking <Icon name="arrow" size={12}/>
        </button>
      </div>
    </div>
  );
};

const TeamRow = ({ n, role, status, time, docs, last }) => {
  const statusMap = {
    submitted: { tone: "savanna", label: "Submitted" },
    viewed: { tone: "amber", label: "Viewed" },
    pending: { tone: undefined, label: "Pending" },
  };
  const s = statusMap[status];
  return (
    <div style={{
      display: "grid", gridTemplateColumns: "2fr 1fr 1.4fr 80px",
      padding: "12px 16px", alignItems: "center",
      borderBottom: last ? "none" : "1px solid var(--divider)",
      fontSize: 12,
    }}>
      <div style={{display: "flex", alignItems: "center", gap: 10}}>
        <Avatar name={n} size={28}/>
        <div>
          <div style={{color: "var(--text-strong)", fontWeight: 500}}>{n}</div>
          <div style={{fontSize: 11, color: "var(--text-3)"}}>{role}</div>
        </div>
      </div>
      <Chip tone={s.tone} dot={status === "submitted"}>{s.label}</Chip>
      <div style={{fontSize: 11, color: "var(--text-3)"}}>
        <div>{time}</div>
        {docs && <div style={{fontSize: 10, color: "var(--text-mute)", marginTop: 2}}>{docs.join(" · ")}</div>}
      </div>
      <div style={{display: "flex", justifyContent: "flex-end", gap: 6}}>
        {status === "submitted" && <button className="btn btn--ghost" style={{padding: 4}}><Icon name="eye" size={12}/></button>}
        {status !== "submitted" && <button className="btn btn--ghost" style={{padding: "3px 8px", fontSize: 10}}>Nudge</button>}
      </div>
    </div>
  );
};

const FakeQR = () => {
  const N = 21;
  const cells = [];
  let seed = 7;
  const rand = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  for (let i = 0; i < N; i++) {
    const row = [];
    for (let j = 0; j < N; j++) {
      const inCorner = (i < 7 && j < 7) || (i < 7 && j > N - 8) || (i > N - 8 && j < 7);
      if (inCorner) {
        const li = i < 7 ? i : (N - 1 - i);
        const lj = j < 7 ? j : (N - 1 - j);
        const ring = li === 0 || lj === 0 || li === 6 || lj === 6;
        const inner = li >= 2 && li <= 4 && lj >= 2 && lj <= 4;
        row.push(ring || inner);
      } else {
        row.push(rand() > 0.52);
      }
    }
    cells.push(row);
  }
  return (
    <svg viewBox={`0 0 ${N} ${N}`} style={{width: "100%", height: "100%"}}>
      {cells.map((row, i) =>
        row.map((on, j) => on && <rect key={`${i}-${j}`} x={j} y={i} width="1" height="1" fill="var(--text-strong)"/>)
      )}
      <rect x={N/2 - 2.5} y={N/2 - 2.5} width="5" height="5" fill="var(--surface-2)"/>
      <rect x={N/2 - 1.5} y={N/2 - 1.5} width="3" height="3" fill="var(--brand-500)" rx="0.5"/>
    </svg>
  );
};

const Step3_BookingSearch = ({ task, onAdvance }) => {
  const [tab, setTab] = useState("flights");
  return (
    <div style={{padding: "24px 28px", maxWidth: 1200, margin: "0 auto"}}>
      <div style={{display: "flex", alignItems: "flex-start", gap: 24, marginBottom: 20}}>
        <div style={{flex: 1}}>
          <h2 className="serif" style={{margin: 0, fontSize: "clamp(20px, 3vw, 28px)", fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.15}}>
            I&apos;ve searched flights and lodging.<br/>
            Here are the AI-recommended options. Override any pick.
          </h2>
          <p style={{margin: "10px 0 0", fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, maxWidth: 580}}>
            All 5 travellers grouped where possible. I sorted by your team&apos;s revealed preferences: morning departure, BEE Level 1-2 carriers, V&amp;A proximity for the hotel.
          </p>
        </div>
        <div style={{display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6}}>
          <Chip tone="savanna" dot>Within budget · R 38 240 / R 42 500</Chip>
          <Chip tone="brand" dot>R 4 260 saved by AI vs default</Chip>
        </div>
      </div>

      <div style={{display: "flex", gap: 4, marginBottom: 16, borderBottom: "1px solid var(--border)"}}>
        {["flights", "hotel", "ground"].map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className="btn btn--ghost"
            style={{
              padding: "8px 14px", fontSize: 13,
              borderRadius: 0,
              borderBottom: `2px solid ${tab === t ? "var(--brand)" : "transparent"}`,
              color: tab === t ? "var(--text-strong)" : "var(--text-3)",
              fontWeight: tab === t ? 500 : 400,
            }}
          >
            {t === "flights" && <Icon name="plane2" size={13}/>}
            {t === "hotel" && <Icon name="hotel" size={13}/>}
            {t === "ground" && <Icon name="car" size={13}/>}
            {t === "flights" ? "Flights · 5 pax" : t === "hotel" ? "Lodging · 2 nts" : "Ground transport"}
            {t === "flights" && <Chip tone="brand">recommended</Chip>}
          </button>
        ))}
        <div style={{flex: 1}}/>
        <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="filter" size={11}/> Filters · 4</button>
        <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="sliders" size={11}/> Sort</button>
      </div>

      {tab === "flights" && <FlightResults/>}
      {tab === "hotel" && <HotelResults/>}
      {tab === "ground" && <GroundResults/>}

      <div style={{
        marginTop: 24, padding: "14px 18px",
        background: "var(--surface)", border: "1px solid var(--border)",
        borderRadius: 12, display: "flex", alignItems: "center", gap: 14,
      }}>
        <div style={{flex: 1}}>
          <div style={{fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>Cart total · 5 travellers</div>
          <div className="mono tnum" style={{fontSize: 22, color: "var(--text-strong)", marginTop: 2}}>
            <Rand amount={38240}/>
          </div>
          <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>2× FlySafair return · Radisson Red ×3 rooms · 4× Bolt corporate</div>
        </div>
        <button className="btn btn--ghost"><Icon name="refresh" size={12}/> Let AI re-optimise</button>
        <button data-testid="submit-for-approval" className="btn btn--primary" onClick={onAdvance}>
          Submit for approval <Icon name="arrow" size={12}/>
        </button>
      </div>
    </div>
  );
};

const FlightResults = () => {
  const flights = [
    { airline: "FlySafair", code: "FA213/FA216", out: { dep: "07:25", arr: "09:35", from: "JNB", to: "CPT", dur: "2h 10m" }, ret: { dep: "18:50", arr: "21:00", from: "CPT", to: "JNB", dur: "2h 10m" }, class: "Economy", bag: "Carry-on incl · 23kg +R 250", perSeat: 2484, total: 12420, tags: [{tone: "brand", l: "AI pick"}, {tone: "savanna", l: "BEE L1"}, {tone: undefined, l: "5 seats together"}], recommended: true },
    { airline: "Mango", code: "JE173/JE176", out: { dep: "08:00", arr: "10:15", from: "JNB", to: "CPT", dur: "2h 15m" }, ret: { dep: "17:30", arr: "19:40", from: "CPT", to: "JNB", dur: "2h 10m" }, class: "Economy", bag: "1× 20kg incl", perSeat: 2680, total: 13400, tags: [{tone: undefined, l: "Same-day refundable"}] },
    { airline: "SAA", code: "SA325/SA346", out: { dep: "09:00", arr: "11:10", from: "JNB", to: "CPT", dur: "2h 10m" }, ret: { dep: "19:30", arr: "21:40", from: "CPT", to: "JNB", dur: "2h 10m" }, class: "Economy", bag: "1× 23kg incl · lounge", perSeat: 3120, total: 15600, tags: [{tone: undefined, l: "Lounge access"}, {tone: "amber", l: "Over avg · +25%"}] },
  ];
  return (
    <div style={{display: "flex", flexDirection: "column", gap: 10}}>
      {flights.map((f, i) => (
        <div key={i} style={{
          padding: 16,
          background: "var(--surface)",
          border: `1px solid ${f.recommended ? "var(--brand-border)" : "var(--border)"}`,
          borderLeft: f.recommended ? "3px solid var(--brand)" : "1px solid var(--border)",
          borderRadius: 12,
          display: "grid", gridTemplateColumns: "1.2fr 1.5fr 1.5fr 1fr",
          gap: 16, alignItems: "center",
        }}>
          <div>
            <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 6}}>
              <div style={{
                width: 32, height: 32, borderRadius: 8,
                background: "var(--surface-2)", border: "1px solid var(--border)",
                display: "grid", placeItems: "center",
              }}>
                <Icon name="plane2" size={14} color="var(--text-2)"/>
              </div>
              <div>
                <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>{f.airline}</div>
                <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>{f.code}</div>
              </div>
            </div>
            <div style={{display: "flex", gap: 4, flexWrap: "wrap"}}>
              {f.tags.map((t, j) => <Chip key={j} tone={t.tone}>{t.l}</Chip>)}
            </div>
          </div>
          <FlightLeg leg={f.out} day="Tue 19"/>
          <FlightLeg leg={f.ret} day="Thu 21"/>
          <div style={{textAlign: "right"}}>
            <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>5 pax · all-in</div>
            <div className="mono tnum" style={{fontSize: 22, color: "var(--text-strong)", marginTop: 2}}>
              <Rand amount={f.total}/>
            </div>
            <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>
              <Rand amount={f.perSeat}/> per seat
            </div>
            <button className={`btn ${f.recommended ? "btn--primary" : "btn--secondary"}`} style={{marginTop: 8, fontSize: 12, padding: "5px 12px"}}>
              {f.recommended ? "✓ Selected" : "Choose"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

const FlightLeg = ({ leg, day }) => (
  <div>
    <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)", marginBottom: 4}}>{day}</div>
    <div style={{display: "flex", alignItems: "center", gap: 8}}>
      <div>
        <div className="mono tnum" style={{fontSize: 16, fontWeight: 500, color: "var(--text-strong)", lineHeight: 1}}>{leg.dep}</div>
        <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", marginTop: 2}}>{leg.from}</div>
      </div>
      <div style={{flex: 1, position: "relative", display: "flex", flexDirection: "column", alignItems: "center"}}>
        <div style={{fontSize: 9, color: "var(--text-3)", marginBottom: 2}}>{leg.dur}</div>
        <div style={{height: 1, background: "var(--border-strong)", width: "100%", position: "relative"}}>
          <div style={{position: "absolute", left: 0, top: -2, width: 4, height: 4, borderRadius: "50%", background: "var(--brand)"}}/>
          <div style={{position: "absolute", right: 0, top: -2, width: 4, height: 4, borderRadius: "50%", background: "var(--brand)"}}/>
        </div>
        <div style={{fontSize: 9, color: "var(--text-3)", marginTop: 2}}>direct</div>
      </div>
      <div style={{textAlign: "right"}}>
        <div className="mono tnum" style={{fontSize: 16, fontWeight: 500, color: "var(--text-strong)", lineHeight: 1}}>{leg.arr}</div>
        <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", marginTop: 2}}>{leg.to}</div>
      </div>
    </div>
  </div>
);

const HotelResults = () => {
  const hotels = [
    { n: "Radisson Red V&A", area: "V&A · 350m to office", nights: 2, perNight: 2680, total: 16080, rooms: 3, tags: [{tone: "brand", l: "AI pick"}, {tone: "savanna", l: "Under cap"}], rating: 4.6, rec: true },
    { n: "Protea Hotel Sea Point", area: "Sea Point · 4km", nights: 2, perNight: 2120, total: 12720, rooms: 3, tags: [{tone: "savanna", l: "Cheaper · −R 3 360"}, {tone: "amber", l: "Further from venue"}], rating: 4.3 },
    { n: "The Westin Cape Town", area: "Foreshore · 1.2km", nights: 2, perNight: 4280, total: 25680, rooms: 3, tags: [{tone: "rose", l: "Over cap · needs approval"}], rating: 4.7 },
  ];
  return (
    <div style={{display: "flex", flexDirection: "column", gap: 10}}>
      {hotels.map((h, i) => (
        <div key={i} style={{
          padding: 14,
          background: "var(--surface)",
          border: `1px solid ${h.rec ? "var(--brand-border)" : "var(--border)"}`,
          borderLeft: h.rec ? "3px solid var(--brand)" : "1px solid var(--border)",
          borderRadius: 12,
          display: "grid", gridTemplateColumns: "90px 1fr 200px 140px",
          gap: 16, alignItems: "center",
        }}>
          <div className="placeholder-img" style={{height: 70, borderRadius: 8}}>HOTEL</div>
          <div>
            <div style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)"}}>{h.n}</div>
            <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>{h.area}</div>
            <div style={{display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap"}}>
              {h.tags.map((t, j) => <Chip key={j} tone={t.tone}>{t.l}</Chip>)}
            </div>
          </div>
          <div style={{fontSize: 11, color: "var(--text-3)"}}>
            <div>{h.rooms} rooms × {h.nights} nights</div>
            <div className="mono tnum" style={{marginTop: 2}}><Rand amount={h.perNight}/> /room/night</div>
            <div style={{marginTop: 2, color: "var(--text-2)"}}>★ {h.rating} · breakfast incl.</div>
          </div>
          <div style={{textAlign: "right"}}>
            <div className="mono tnum" style={{fontSize: 18, color: "var(--text-strong)"}}>
              <Rand amount={h.total}/>
            </div>
            <button className={`btn ${h.rec ? "btn--primary" : "btn--secondary"}`} style={{marginTop: 6, fontSize: 12, padding: "4px 10px"}}>
              {h.rec ? "✓ Selected" : "Choose"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

const GroundResults = () => (
  <div style={{padding: 24, textAlign: "center", color: "var(--text-3)", fontSize: 13, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12}}>
    Ground transport pre-selected · Bolt Corporate for 4 airport transfers (R 1 360 total)
  </div>
);

const Step4_PolicyCheck = ({ task, onAdvance }) => (
  <div style={{padding: "24px 32px", maxWidth: 980}}>
    <div style={{marginBottom: 20}}>
      <h2 className="serif" style={{margin: 0, fontSize: 28, fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.15}}>
        Compliance check.
      </h2>
      <p style={{margin: "10px 0 0", fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, maxWidth: 560}}>
        I validated this booking against your company&apos;s travel policy, your team&apos;s budget, and BEE / VAT requirements.
      </p>
    </div>

    <div className="card card-shadow" style={{padding: 0, overflow: "hidden"}}>
      {[
        { l: "Within team budget", v: "R 38 240 of R 184k remaining", pass: true, sub: "Cost centre RISK-OPS-2026 · sufficient through Q3" },
        { l: "Travel policy — Domestic SA", v: "All Tier 1-2 caps met · economy class", pass: true, sub: "v2.4 · 24 rules evaluated" },
        { l: "Carrier BEE level", v: "FlySafair · Level 1", pass: true, sub: "Org preference: Level 1-2 → exceeded" },
        { l: "Approval routing", v: "Requires direct manager (Tier 3, group > R 35k)", pass: "info", sub: "Will route to L. Tshabalala next step" },
        { l: "VAT-recoverable", v: "R 4 982 across 5 invoices · auto-claimed", pass: true, sub: "SARS-compliant" },
        { l: "Passport / ID on file", v: "5 of 5 · domestic ID sufficient", pass: true, sub: "No visa needed for SA-domestic" },
      ].map((row, i, a) => (
        <div key={i} style={{
          display: "grid", gridTemplateColumns: "40px 1fr 1fr",
          gap: 14, padding: "14px 18px", alignItems: "center",
          borderBottom: i < a.length - 1 ? "1px solid var(--divider)" : "none",
        }}>
          <div style={{
            width: 26, height: 26, borderRadius: "50%",
            background: row.pass === true ? "var(--savanna-tint)" : "var(--indigo-tint)",
            color: row.pass === true ? "var(--savanna)" : "var(--indigo)",
            display: "grid", placeItems: "center",
          }}>
            <Icon name={row.pass === true ? "check" : "info"} size={14}/>
          </div>
          <div>
            <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>{row.l}</div>
            <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>{row.sub}</div>
          </div>
          <div style={{fontSize: 12, color: "var(--text-2)", textAlign: "right"}}>{row.v}</div>
        </div>
      ))}
    </div>

    <div style={{marginTop: 20, display: "flex", alignItems: "center", gap: 10}}>
      <button className="btn btn--ghost"><Icon name="arrowL" size={12}/> Back to booking</button>
      <div style={{flex: 1}}/>
      <button className="btn btn--primary" onClick={onAdvance}>
        Submit for approval <Icon name="arrow" size={12}/>
      </button>
    </div>
  </div>
);

const Step5_Approval = ({ task, onAdvance }) => (
  <div style={{padding: "24px 32px", maxWidth: 980}}>
    <div style={{display: "flex", alignItems: "flex-start", gap: 24, marginBottom: 20}}>
      <div style={{flex: 1}}>
        <h2 className="serif" style={{margin: 0, fontSize: 28, fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.15}}>
          Approval submitted to L. Tshabalala.
        </h2>
        <p style={{margin: "10px 0 0", fontSize: 13, color: "var(--text-3)", lineHeight: 1.5, maxWidth: 560}}>
          Your direct manager has all the context — I sent her a summary, the AI compliance report, and links to each booking. Average response time: 47 min.
        </p>
      </div>
      <Chip tone="indigo" dot>Waiting · 12 min</Chip>
    </div>

    <div style={{display: "grid", gridTemplateColumns: "1fr 320px", gap: 20}}>
      <div className="card card-shadow" style={{padding: 20}}>
        <div className="section-label" style={{marginBottom: 14}}>Approval chain</div>
        <div style={{display: "flex", flexDirection: "column", gap: 0}}>
          <ChainStep state="done" name="Sipho van Rooyen" role="Submitted by" sub="14 May · 14:32" last={false}/>
          <ChainStep state="done" name="Safiri AI · Compliance" role="Auto-validated" sub="14 May · 14:34 · all checks passed" last={false}/>
          <ChainStep state="active" name="L. Tshabalala" role="Direct Manager · Risk" sub="Notified · WhatsApp + email · 12 min ago" note="Last 5 group-trip approvals: avg 47 min response" last={false}/>
          <ChainStep state="pending" name="Auto-approve" role="If under R 80k after manager OK" sub="No further escalation needed" last={true}/>
        </div>
      </div>

      <div className="card" style={{padding: 14}}>
        <div style={{fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)", marginBottom: 8}}>
          What your manager sees
        </div>
        <div style={{padding: 12, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 10, fontSize: 12, color: "var(--text-2)", lineHeight: 1.6}}>
          <div style={{fontWeight: 500, color: "var(--text-strong)", marginBottom: 8}}>Group · CPT · R 38 240</div>
          <div style={{marginBottom: 6}}>5 travellers · FSCA review · 19-21 May</div>
          <div style={{marginBottom: 6}}>Within budget · within policy</div>
          <div style={{padding: "8px 0", borderTop: "1px solid var(--border)", marginTop: 8}}>
            <div style={{fontSize: 10, color: "var(--text-3)", marginBottom: 4}}>AI recommendation:</div>
            <Chip tone="savanna" dot>Approve · all checks passed</Chip>
          </div>
        </div>
        <button className="btn btn--ghost" style={{marginTop: 10, fontSize: 11, width: "100%", justifyContent: "center"}}>
          <Icon name="chat" size={11}/> Send a message to L. Tshabalala
        </button>
      </div>
    </div>

    <div style={{marginTop: 20, display: "flex", alignItems: "center", gap: 10}}>
      <button className="btn btn--ghost"><Icon name="arrowL" size={12}/> Edit booking</button>
      <div style={{flex: 1}}/>
      <button className="btn btn--secondary"><Icon name="bell" size={12}/> Nudge manager</button>
      <button className="btn btn--primary" onClick={onAdvance}>
        Simulate approval · continue <Icon name="arrow" size={12}/>
      </button>
    </div>
  </div>
);

const ChainStep = ({ state, name, role, sub, note, last }) => {
  const map = {
    done: { c: "var(--savanna)", bg: "var(--savanna-tint)", icon: "check" },
    active: { c: "var(--brand)", bg: "var(--brand-tint)", icon: "clock" },
    pending: { c: "var(--text-mute)", bg: "var(--surface-2)", icon: "user" },
  };
  const s = map[state];
  return (
    <div style={{display: "flex", gap: 12, alignItems: "flex-start", paddingBottom: last ? 0 : 14}}>
      <div style={{display: "flex", flexDirection: "column", alignItems: "center"}}>
        <div style={{
          width: 26, height: 26, borderRadius: 8,
          background: s.bg, color: s.c, border: `1px solid ${s.c}`,
          display: "grid", placeItems: "center",
        }}>
          <Icon name={s.icon} size={12}/>
        </div>
        {!last && <div style={{flex: 1, width: 1, background: "var(--border)", marginTop: 4, minHeight: 24}}/>}
      </div>
      <div style={{flex: 1, paddingTop: 2, paddingBottom: last ? 0 : 6}}>
        <div style={{fontSize: 11, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>{role}</div>
        <div style={{fontSize: 14, fontWeight: 500, color: state === "pending" ? "var(--text-3)" : "var(--text-strong)", marginTop: 2}}>{name}</div>
        <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>{sub}</div>
        {note && (
          <div style={{
            marginTop: 6, padding: "6px 10px",
            background: "var(--brand-tint)", borderRadius: 6,
            fontSize: 11, color: "var(--text-2)",
            borderLeft: "2px solid var(--brand)",
          }}>{note}</div>
        )}
      </div>
    </div>
  );
};

const Step6_Distributed = ({ task, onAdvance }) => (
  <div style={{padding: "24px 32px", maxWidth: 920}}>
    <div style={{marginBottom: 24}}>
      <h2 className="serif" style={{margin: 0, fontSize: 28, fontWeight: 400, letterSpacing: "-0.02em", color: "var(--text-strong)", lineHeight: 1.15}}>
        Approved. Bookings confirmed.<br/>
        Itineraries sent to all 5 travellers.
      </h2>
    </div>

    <div className="card card-shadow" style={{padding: 20, marginBottom: 16}}>
      <div style={{display: "flex", alignItems: "center", gap: 14, marginBottom: 14}}>
        <div style={{
          width: 40, height: 40, borderRadius: 10,
          background: "var(--savanna-tint)", color: "var(--savanna)",
          display: "grid", placeItems: "center",
        }}><Icon name="check" size={20}/></div>
        <div style={{flex: 1}}>
          <div style={{fontSize: 15, fontWeight: 500, color: "var(--text-strong)"}}>Trip confirmed · CPT-29481</div>
          <div style={{fontSize: 12, color: "var(--text-3)"}}>5 flights · 3 rooms · 4 transfers · 1 dinner reservation</div>
        </div>
        <div className="mono tnum" style={{fontSize: 22, color: "var(--text-strong)"}}>
          <Rand amount={38240}/>
        </div>
      </div>

      <div style={{display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10}}>
        {[
          { i: "plane2", l: "Outbound · Tue 19", v: "FlySafair FA213 · 07:25", code: "Y8N4PE" },
          { i: "hotel", l: "Lodging", v: "Radisson Red V&A · 3 rooms", code: "RAD-1284" },
          { i: "plane2", l: "Return · Thu 21", v: "FlySafair FA216 · 18:50", code: "K3MP21" },
        ].map((c, i) => (
          <div key={i} style={{padding: 12, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8}}>
            <div style={{display: "flex", alignItems: "center", gap: 6, marginBottom: 6}}>
              <Icon name={c.i} size={11} color="var(--text-3)"/>
              <span style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>{c.l}</span>
            </div>
            <div style={{fontSize: 12, color: "var(--text-strong)"}}>{c.v}</div>
            <div className="mono" style={{fontSize: 10, color: "var(--text-3)", marginTop: 4}}>conf · {c.code}</div>
          </div>
        ))}
      </div>
    </div>

    <div className="card" style={{padding: 16}}>
      <div className="section-label" style={{marginBottom: 10}}>Sent to your team</div>
      <div style={{display: "flex", flexDirection: "column", gap: 8}}>
        {[
          { n: "Sipho van Rooyen (you)", channels: ["Push", "Email", "Calendar"] },
          { n: "Lerato Mthembu", channels: ["WhatsApp", "Email", "Calendar"] },
          { n: "Thabo Sithole", channels: ["WhatsApp", "Email"] },
          { n: "Naledi Khumalo", channels: ["WhatsApp", "Email"] },
          { n: "Kgosi Nkosi", channels: ["WhatsApp", "Email", "Calendar"] },
        ].map((p, i) => (
          <div key={i} style={{display: "flex", alignItems: "center", gap: 10, padding: "6px 0"}}>
            <Avatar name={p.n} size={24}/>
            <span style={{flex: 1, fontSize: 12, color: "var(--text-strong)"}}>{p.n}</span>
            <div style={{display: "flex", gap: 4}}>
              {p.channels.map(c => <Chip key={c} tone="savanna">{c}</Chip>)}
            </div>
          </div>
        ))}
      </div>
    </div>

    <div style={{marginTop: 20, display: "flex", gap: 10}}>
      <button className="btn btn--ghost"><Icon name="download" size={12}/> Download itinerary pack</button>
      <div style={{flex: 1}}/>
      <button
        className="btn btn--secondary"
        onClick={() => {
          if (!task) return;
          alert(`Task ${task.id}\nSteps: ${task.totalSteps}\nStatus: ${task.status}\nTrip: ${task.tripId ?? "—"}`);
        }}
      >
        View task summary
      </button>
      <button className="btn btn--primary" onClick={onAdvance} data-testid="step-close-task">
        <Icon name="check" size={12}/> Close task
      </button>
    </div>
  </div>
);

export const stepViews = {
  Step1_TripBrief, Step2_PassportCollect, Step3_BookingSearch,
  Step4_PolicyCheck, Step5_Approval, Step6_Distributed,
};
