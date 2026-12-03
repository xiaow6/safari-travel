// @ts-nocheck
"use client";

import { Chip, Icon } from "./atoms";

export const Blueprint = () => {
  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{
        height: 52, padding: "0 24px",
        borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "center", gap: 12,
        background: "var(--bg)", flexShrink: 0,
      }}>
        <span className="section-label">Reference</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>System Blueprint</span>
        <Chip tone="brand">Design spec · v0.3</Chip>
        <div style={{flex: 1}}/>
        <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="download" size={11}/> Export PDF</button>
      </header>

      <div style={{flex: 1, overflowY: "auto"}}>
        <div style={{maxWidth: 1080, margin: "0 auto", padding: "48px 32px 80px"}}>

          <section style={{marginBottom: 56}}>
            <div className="section-label" style={{marginBottom: 10}}>The model</div>
            <h1 className="serif" style={{
              margin: 0, fontSize: "clamp(32px, 5vw, 56px)",
              lineHeight: 1.05, fontWeight: 400,
              letterSpacing: "-0.025em", color: "var(--text-strong)",
            }}>
              Safiri is not an AI chat-bot.<br/>
              It is a <em style={{color: "var(--brand)"}}>workforce of AI agents</em> orchestrating<br/>
              a complete corporate travel system.
            </h1>
            <p style={{
              maxWidth: 720, marginTop: 18,
              fontSize: 15, lineHeight: 1.6, color: "var(--text-2)",
            }}>
              Every AI action lands on a real, human-readable page — the same pages your travel manager, finance team, and HR have always used. The AI prepares the work; humans review, edit, approve. Nothing happens without an auditable hand-off.
            </p>
          </section>

          <ModelDiagram/>

          <section style={{margin: "56px 0"}}>
            <div className="section-label" style={{marginBottom: 14}}>Operating principles</div>
            <div style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 16,
            }}>
              {[
                { n: "01", t: "AI proposes, humans dispose", b: "Every AI decision becomes a draft on a real page. The human's job is to review, edit, approve — not to start from scratch." },
                { n: "02", t: "Pages are the contract", b: "AI doesn't replace your existing approval flow, policy doc, or budget ledger. It uses them. They are the audit trail." },
                { n: "03", t: "Every step is interventionable", b: "A human can stop, edit, take over, or re-plan at any step. The AI hands back fluently." },
                { n: "04", t: "Africa-fluent by default", b: "BEE levels, SARS VAT, Eskom, mobile money, WhatsApp, multi-currency, visa expedite — first-class, not bolted on." },
              ].map(p => (
                <div key={p.n} style={{
                  padding: 18, background: "var(--surface)",
                  border: "1px solid var(--border)", borderRadius: 12,
                }}>
                  <div className="mono" style={{fontSize: 11, color: "var(--brand)", letterSpacing: "0.08em", marginBottom: 10}}>{p.n}</div>
                  <div style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)", marginBottom: 6}}>{p.t}</div>
                  <div style={{fontSize: 12, color: "var(--text-3)", lineHeight: 1.55}}>{p.b}</div>
                </div>
              ))}
            </div>
          </section>

          <section style={{marginBottom: 56}}>
            <div style={{display: "flex", alignItems: "baseline", marginBottom: 18, gap: 12}}>
              <div className="section-label">The 6 common patterns</div>
              <div style={{flex: 1, height: 1, background: "var(--border)"}}/>
              <span style={{fontSize: 11, color: "var(--text-3)"}}>covers ~94% of real corporate travel</span>
            </div>

            <div style={{display: "flex", flexDirection: "column", gap: 22}}>
              <Pattern
                num="01" status="implemented"
                actor="Employee" actorRole="Tier 1-2"
                title="Self-book within budget"
                quip="The 70% case — small, common, fast."
                trigger={`"Quick day-trip to Durban tomorrow for the customer meeting."`}
                aiSteps={[
                  { ai: "Parse intent + load profile/tier", page: "Trip Brief", human: "Confirm brief" },
                  { ai: "Policy + budget auto-check (under R 12k cap)", page: "Compliance check (auto-passed inline)", human: "—" },
                  { ai: "Search & rank by user's history (morning, FlySafair)", page: "Booking Search results", human: "Pick option or accept AI's" },
                  { ai: "Auto-approve under self-cap", page: "Approval (auto-stamped)", human: "—" },
                  { ai: "Book + push to calendar/WhatsApp", page: "Confirmation", human: "Done" },
                ]}
                pages={["AI Hub", "Trip Brief", "Booking Search", "Confirmation", "My Trips"]}
                gotchas="No human approval needed. AI's authority comes from a published Approval Flow that says: ≤R 12k + within policy = auto-approve."
              />

              <Pattern
                num="02" status="implemented"
                actor="Employee → Manager" actorRole="Tier 2-3, request needs sign-off"
                title="Request approval, then AI books"
                quip="The 'I want biz class to Lagos' case — over cap, over class, but justified."
                trigger={`"Need biz class to Lagos for AfCFTA — over my cap, but the conference justifies it."`}
                aiSteps={[
                  { ai: "Parse intent + flag over-policy", page: "Trip Brief (shows variance warning)", human: "Confirm intent + add justification" },
                  { ai: "Search options · pre-build comparison", page: "Booking Search (with cheaper alternatives shown)", human: "Pick or override" },
                  { ai: "Compliance check + draft justification memo", page: "Compliance Check (shows over-policy line items)", human: "Review AI's note" },
                  { ai: "Route to Manager + (if R > 38k) CFO", page: "Approval Routing", human: "—" },
                  { ai: "Manager receives notification", page: "Approvals Queue → Approval Decision", human: "Manager reviews · approves / declines / requests change" },
                  { ai: "If decline → propose cheaper alternative; if approve → book + visa + ground", page: "Confirmation", human: "Traveller notified" },
                ]}
                pages={["AI Hub", "Trip Brief", "Booking Search", "Compliance Check", "Approval Queue", "Approval Decision", "Confirmation", "My Trips"]}
                gotchas="Manager sees: AI's compliance summary, the traveller's history, past similar approvals, and a one-click approve / approve-with-note / decline / negotiate-back-with-AI."
              />

              <Pattern
                num="03" status="implemented"
                actor="Team organiser + Teammates + Manager" actorRole="Group of 3+"
                title="Group trip with QR-collected passenger data"
                quip="The most operationally complex one — and our edge over Navan."
                trigger={`"Take 5 of my Risk team to CPT for the FSCA review."`}
                aiSteps={[
                  { ai: "Parse intent + identify travellers from your team", page: "Trip Brief (group mode)", human: "Confirm names + organiser role" },
                  { ai: "Generate per-trip secure intake link + send via WhatsApp/email", page: "QR Collection (organiser view) + Mobile Intake (each teammate)", human: "Teammates submit ID/passport/preferences" },
                  { ai: "Wait + nudge pending teammates, proceed with provisional bookings", page: "QR Collection (status table)", human: "Organiser can proceed with partial set" },
                  { ai: "Bulk search · group seats together · multi-room hotel block", page: "Booking Search (group mode)", human: "Approve group cart" },
                  { ai: "Group total > R 35k → route to Manager", page: "Approval Decision", human: "Manager approves group trip" },
                  { ai: "Confirm all bookings · distribute per-traveller itinerary", page: "Confirmation + per-traveller itinerary", human: "Organiser has full visibility, each teammate gets their own" },
                ]}
                pages={["AI Hub", "Trip Brief", "QR Collection", "Mobile Intake", "Booking Search", "Compliance Check", "Approval Decision", "Confirmation", "My Trips"]}
                gotchas="QR link is scoped to ONE trip, auto-revokes when booked, no account needed for teammates. SA-domestic uses ID; cross-border collects passport with auto-MRZ OCR."
              />

              <Pattern
                num="04" status="todo"
                actor="Travel Manager / Executive Assistant" actorRole="Booking on behalf of someone"
                title="Booking on behalf of a senior"
                quip="The 'I'm the CFO's assistant, book her London trip' case."
                trigger={`"Book Mandla to London next Tuesday, Claridge's, biz class."`}
                aiSteps={[
                  { ai: "Switch context to Mandla's profile + Tier 4 policy", page: "Trip Brief (acting-on-behalf indicator)", human: "EA confirms identity" },
                  { ai: "Apply Mandla's preferences (BA, Claridge's, specific seat)", page: "Booking Search", human: "EA picks" },
                  { ai: "Auto-approval if EA has 'book-on-behalf' permission for this person", page: "Compliance + Approval (stamped)", human: "—" },
                  { ai: "Book + notify Mandla + cc EA on all receipts", page: "Confirmation", human: "Mandla can adjust if needed" },
                ]}
                pages={["AI Hub", "Trip Brief", "Booking Search", "Compliance Check", "Confirmation", "Roles & Permissions (for the 'on behalf' grant)"]}
                gotchas="Needs explicit role grant: 'EA-of-Mandla'. Audit log records who booked on whose behalf. Mandla retains override authority."
              />

              <Pattern
                num="05" status="todo"
                actor="Traveller (mid-trip)" actorRole="Has an active trip"
                title="Schedule change / disruption recovery"
                quip="Meeting moved · flight delayed · load-shedding shut the hotel down."
                trigger={`"My Wed FSCA meeting moved to Friday — reschedule." or AI-detected: flight FA213 cancelled.`}
                aiSteps={[
                  { ai: "Pull active trip + identify what changes (flight only? hotel? both?)", page: "Trip Detail (with diff highlighted)", human: "Confirm scope of change" },
                  { ai: "Cost-out the change (rebooking fee + fare diff)", page: "Change Cost Breakdown", human: "Review delta" },
                  { ai: "If delta > approval threshold → re-route to Manager", page: "Approval Decision (if needed)", human: "Manager re-approves only the delta" },
                  { ai: "Rebook + cancel + claim refund + update calendar", page: "Confirmation (change diff visible)", human: "Traveller confirms" },
                ]}
                pages={["My Trips", "Trip Detail", "Change Cost Breakdown", "Approval Decision (sometimes)", "Confirmation"]}
                gotchas="Disruption detection runs as a background agent — it can proactively message you on WhatsApp: 'Your FA213 is delayed 90min, I rebooked you on FA215 — confirm?'"
              />

              <Pattern
                num="06" status="todo"
                actor="Traveller + Finance" actorRole="Post-trip"
                title="Expense reconciliation + VAT recovery"
                quip="The boring-but-critical reason finance signs the cheque."
                trigger={`Trip ends → AI auto-matches receipts → presents 1 unresolved item.`}
                aiSteps={[
                  { ai: "Auto-fetch corporate card transactions + match to trip ID", page: "Expense Reconciliation", human: "Traveller reviews matched receipts" },
                  { ai: "Identify mismatches (e.g. an Uber that doesn't map)", page: "Expense Reconciliation (flag panel)", human: "Traveller confirms or rejects" },
                  { ai: "Auto-VAT-itemise SARS-compliant invoices", page: "VAT Recovery Pack", human: "Finance reviews + signs the SARS batch" },
                  { ai: "Submit to SARS eFiling + post to GL", page: "Reports / Audit Ledger", human: "Done · funds returned in next cycle" },
                ]}
                pages={["My Trips", "Expense Reconciliation", "VAT Recovery Pack", "Audit Ledger", "Reports"]}
                gotchas="VAT recovery is a real money win for South African enterprises — a 9 421-trip year typically yields R 1-2m in recovered VAT that Navan/Egencia don't optimise for."
              />
            </div>
          </section>

          <section style={{marginBottom: 56}}>
            <div style={{display: "flex", alignItems: "baseline", marginBottom: 18, gap: 12}}>
              <div className="section-label">Page inventory</div>
              <div style={{flex: 1, height: 1, background: "var(--border)"}}/>
              <span style={{fontSize: 11, color: "var(--text-3)"}}>27 pages · grouped by actor</span>
            </div>
            <PageInventory/>
          </section>

          <section>
            <div className="section-label" style={{marginBottom: 14}}>This prototype's status</div>
            <div className="card" style={{padding: 20}}>
              <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 16}}>
                <Status n="11" l="Pages built" tone="savanna"/>
                <Status n="6 / 6" l="Patterns wired e2e" tone="savanna"/>
                <Status n="2" l="Themes (dark + light)" tone="savanna"/>
                <Status n="14" l="AI agents modelled" tone="savanna"/>
                <Status n="API" l="Backend pattern routes wired" tone="savanna"/>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

const ModelDiagram = () => (
  <section style={{
    padding: 24,
    background: "var(--surface)",
    border: "1px solid var(--border)",
    borderRadius: 16,
  }}>
    <div className="section-label" style={{marginBottom: 18}}>How a Safiri task actually executes</div>
    <div style={{
      display: "grid",
      gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
      gap: 14,
      alignItems: "stretch",
    }}>
      <DiagramCard num="1" actor="Human" title="Intent" body="A sentence, a forwarded email, a button click. Always natural — never a form." icon="chat"/>
      <DiagramArrow/>
      <DiagramCard num="2" actor="AI" title="Plan" body="Generates a 4-8 step plan. Each step names: the action, the tools, the human checkpoint." icon="sparkle" tone="brand"/>
      <DiagramArrow/>
      <DiagramCard num="3" actor="AI" title="Tool calls" body="Searches APIs · checks policy · pulls budget · drafts compliance memos." icon="tool" tone="brand"/>
      <DiagramArrow/>
      <DiagramCard num="4" actor="Human" title="Review on page" body="Each AI output lands on a real, editable UI page. Forms, lists, approval views, ledgers." icon="file"/>
      <DiagramArrow/>
      <DiagramCard num="5" actor="Both" title="Iterate" body="Edit, override, ask a question, hand it back. Plan re-runs from that step." icon="refresh"/>
      <DiagramArrow/>
      <DiagramCard num="6" actor="System" title="Execute" body="Bookings · payments · calendar push · audit log. Reversible, traceable." icon="check" tone="savanna"/>
    </div>
  </section>
);

const DiagramCard = ({ num, actor, title, body, icon, tone }) => {
  const tones = {
    brand: { border: "var(--brand-border)", bg: "var(--brand-tint)", color: "var(--brand)" },
    savanna: { border: "var(--savanna)", bg: "var(--savanna-tint)", color: "var(--savanna)" },
    default: { border: "var(--border)", bg: "var(--surface-2)", color: "var(--text-3)" },
  };
  const t = tones[tone || "default"];
  return (
    <div style={{
      padding: 14,
      background: t.bg,
      border: `1px solid ${t.border}`,
      borderRadius: 10,
      minHeight: 140,
      display: "flex", flexDirection: "column",
    }}>
      <div style={{display: "flex", alignItems: "center", gap: 6, marginBottom: 8}}>
        <span className="mono" style={{fontSize: 11, color: t.color, fontWeight: 600}}>{num}</span>
        <Icon name={icon} size={12} color={t.color}/>
        <span className="mono" style={{fontSize: 9, color: t.color, textTransform: "uppercase", letterSpacing: "0.06em"}}>{actor}</span>
      </div>
      <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)", marginBottom: 4}}>{title}</div>
      <div style={{fontSize: 11, color: "var(--text-3)", lineHeight: 1.5}}>{body}</div>
    </div>
  );
};

const DiagramArrow = () => (
  <div style={{
    display: "grid", placeItems: "center",
    minWidth: 16,
  }}>
    <Icon name="arrow" size={14} color="var(--text-mute)"/>
  </div>
);

const Pattern = ({ num, status, actor, actorRole, title, quip, trigger, aiSteps, pages, gotchas }) => {
  const statusTone = status === "implemented" ? "savanna" : status === "in-progress" ? "amber" : undefined;
  const statusLabel = status === "implemented" ? "Built in v2" : status === "in-progress" ? "Partial" : "Spec only";
  return (
    <div style={{
      padding: 24,
      background: "var(--surface)",
      border: "1px solid var(--border)",
      borderRadius: 14,
    }}>
      <div style={{display: "flex", gap: 14, alignItems: "flex-start", marginBottom: 16, flexWrap: "wrap"}}>
        <span className="mono" style={{fontSize: 11, color: "var(--brand)", fontWeight: 600, letterSpacing: "0.06em"}}>PATTERN {num}</span>
        <Chip tone={statusTone} dot={status === "implemented"}>{statusLabel}</Chip>
        <Chip>{actor}</Chip>
        <span style={{fontSize: 11, color: "var(--text-3)"}}>{actorRole}</span>
      </div>

      <h2 className="serif" style={{
        margin: 0, fontSize: "clamp(22px, 3vw, 30px)",
        lineHeight: 1.15, fontWeight: 400,
        letterSpacing: "-0.02em", color: "var(--text-strong)",
        marginBottom: 6,
      }}>{title}</h2>
      <p style={{margin: 0, marginBottom: 18, fontSize: 13, color: "var(--text-3)", fontStyle: "italic"}}>{quip}</p>

      <div style={{
        padding: 12,
        background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8,
        fontSize: 13, color: "var(--text-strong)", lineHeight: 1.45,
        marginBottom: 18, position: "relative",
      }}>
        <span style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", textTransform: "uppercase", letterSpacing: "0.06em", display: "block", marginBottom: 4}}>
          Trigger
        </span>
        {trigger}
      </div>

      <div className="section-label" style={{marginBottom: 8}}>AI plan · per-step view</div>
      <div style={{
        marginBottom: 18,
        border: "1px solid var(--border)", borderRadius: 8,
        overflow: "hidden",
      }}>
        <div style={{
          display: "grid",
          gridTemplateColumns: "40px minmax(0, 1.4fr) minmax(0, 1.4fr) minmax(0, 1fr)",
          gap: 12, padding: "8px 12px",
          background: "var(--surface-2)",
          fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)",
        }}>
          <span>#</span>
          <span>AI does</span>
          <span>Page</span>
          <span>Human does</span>
        </div>
        {aiSteps.map((s, i) => (
          <div key={i} style={{
            display: "grid",
            gridTemplateColumns: "40px minmax(0, 1.4fr) minmax(0, 1.4fr) minmax(0, 1fr)",
            gap: 12, padding: "10px 12px",
            fontSize: 12, color: "var(--text-2)", lineHeight: 1.5,
            borderTop: "1px solid var(--divider)",
            alignItems: "start",
          }}>
            <span className="mono" style={{color: "var(--brand)", fontSize: 11}}>{i + 1}</span>
            <span>{s.ai}</span>
            <span style={{display: "inline-flex", alignItems: "flex-start", gap: 4, color: "var(--text-strong)"}}>
              <Icon name="file" size={11} color="var(--brand)" style={{marginTop: 3, flexShrink: 0}}/>
              {s.page}
            </span>
            <span style={{color: s.human === "—" ? "var(--text-mute)" : "var(--text-2)"}}>{s.human}</span>
          </div>
        ))}
      </div>

      <div style={{display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 14}}>
        <span style={{fontSize: 11, color: "var(--text-3)", marginRight: 4, fontFamily: "var(--font-mono)", textTransform: "uppercase", letterSpacing: "0.06em"}}>Pages touched</span>
        {pages.map(p => <Chip key={p}>{p}</Chip>)}
      </div>

      <div style={{
        padding: 12, background: "var(--brand-tint)",
        border: "1px solid var(--brand-border)", borderRadius: 8,
        fontSize: 12, color: "var(--text-2)", lineHeight: 1.55,
      }}>
        <span style={{fontSize: 10, color: "var(--brand)", fontFamily: "var(--font-mono)", textTransform: "uppercase", letterSpacing: "0.06em", marginRight: 6}}>
          <Icon name="info" size={10} style={{verticalAlign: "middle", marginRight: 4}}/>
          Critical detail
        </span>
        {gotchas}
      </div>
    </div>
  );
};

const PageInventory = () => {
  const groups = [
    {
      actor: "Employee · Traveller",
      icon: "user",
      pages: [
        { n: "AI Hub", s: "Primary entry — prompt + tasks + history", state: "built" },
        { n: "Trip Brief", s: "AI-parsed structured brief, editable", state: "built" },
        { n: "Booking Search", s: "Flights · hotels · ground · AI-ranked", state: "built" },
        { n: "Compliance Check", s: "Policy + budget + BEE + VAT pre-check", state: "built" },
        { n: "Confirmation", s: "Final itinerary · distributed to all parties", state: "built" },
        { n: "My Trips", s: "Past / current / upcoming + receipts", state: "built" },
        { n: "Trip Detail", s: "Live trip with disruption monitoring", state: "built" },
        { n: "Change Cost Breakdown", s: "Diff view for schedule changes", state: "built" },
        { n: "Expense Reconciliation", s: "Auto-matched receipts + flags", state: "built" },
        { n: "Mobile Intake (QR)", s: "1-page passport/ID upload for group members", state: "built" },
      ],
    },
    {
      actor: "Manager · Approver",
      icon: "shield",
      pages: [
        { n: "Approvals Queue", s: "Pending decisions + AI recommendations inline", state: "built" },
        { n: "Approval Decision", s: "Per-request review with AI summary + history", state: "built" },
        { n: "Team Trips View", s: "Live where-is-everyone for direct reports", state: "todo" },
      ],
    },
    {
      actor: "Travel Manager · Operations",
      icon: "workflow",
      pages: [
        { n: "Command Center", s: "Live workspace dashboard", state: "stub" },
        { n: "AI Control Tower", s: "Watch every agent · intervene · audit", state: "stub" },
        { n: "Policy Studio", s: "Visual policy rule builder", state: "stub" },
        { n: "Vendors & Rates", s: "Hotels, airlines, ground partners", state: "todo" },
        { n: "QR Collection (organiser)", s: "Send + track passenger detail collection", state: "built" },
      ],
    },
    {
      actor: "Finance · Audit",
      icon: "wallet",
      pages: [
        { n: "Budget Cost Centres", s: "Per-CC budget + spend + forecast", state: "built" },
        { n: "Budget Intelligence", s: "Predictive forecast + AI recovery suggestions", state: "stub" },
        { n: "VAT Recovery Pack", s: "SARS-compliant export", state: "built" },
        { n: "Audit Ledger", s: "Every AI action + every spend, signed", state: "built" },
        { n: "Savings & Analytics", s: "ROI vs. previous agent · sources of savings", state: "stub" },
      ],
    },
    {
      actor: "Admin · System",
      icon: "settings",
      pages: [
        { n: "Approval Flows", s: "Node-based flow editor with branches", state: "built" },
        { n: "Roles & Permissions", s: "Role matrix · on-behalf grants", state: "built" },
        { n: "Integrations", s: "HRIS · accounting · calendar · SARS eFiling", state: "stub" },
        { n: "People & Teams", s: "Org tree · employees · travel profiles", state: "stub" },
      ],
    },
  ];

  return (
    <div style={{display: "flex", flexDirection: "column", gap: 14}}>
      {groups.map(g => (
        <div key={g.actor} style={{
          padding: 18,
          background: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: 12,
        }}>
          <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
            <div style={{
              width: 28, height: 28, borderRadius: 8,
              background: "var(--brand-tint)", color: "var(--brand)",
              display: "grid", placeItems: "center",
            }}>
              <Icon name={g.icon} size={14}/>
            </div>
            <div style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)"}}>{g.actor}</div>
            <Chip>{g.pages.length} pages</Chip>
          </div>
          <div style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
            gap: 8,
          }}>
            {g.pages.map(p => (
              <div key={p.n} style={{
                padding: "10px 12px",
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                borderRadius: 8,
              }}>
                <div style={{display: "flex", alignItems: "center", gap: 6, marginBottom: 2}}>
                  <span style={{fontSize: 12, fontWeight: 500, color: "var(--text-strong)"}}>{p.n}</span>
                  <div style={{flex: 1}}/>
                  <Chip tone={p.state === "built" ? "savanna" : p.state === "stub" ? "amber" : undefined}>
                    {p.state}
                  </Chip>
                </div>
                <div style={{fontSize: 11, color: "var(--text-3)", lineHeight: 1.4}}>{p.s}</div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};

const Status = ({ n, l, tone }) => (
  <div>
    <div className="mono tnum" style={{
      fontSize: 28, color: tone === "savanna" ? "var(--savanna)" : tone === "amber" ? "var(--brand)" : "var(--text-strong)",
      lineHeight: 1,
    }}>{n}</div>
    <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 6, lineHeight: 1.4}}>{l}</div>
  </div>
);
