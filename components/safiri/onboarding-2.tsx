// @ts-nocheck
"use client";

import { Fragment, useState } from "react";
import { Chip, Icon, Rand } from "./atoms";

export const OrgInference = ({ onBack, onNext }) => {
  const [activeTab, setActiveTab] = useState("approvals");

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
        <button className="btn btn--ghost btn--icon" onClick={onBack}><Icon name="arrowL" size={14}/></button>
        <span className="section-label">Onboarding · 02</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Confirm AI&apos;s org inference</span>
        <Chip tone="brand" dot>1 058 of 1 064 inferences ready</Chip>
        <div style={{flex: 1}}/>
        <button className="btn btn--ghost" style={{fontSize: 11}}>Methodology →</button>
      </header>

      <div style={{flex: 1, overflowY: "auto"}}>
        <div style={{maxWidth: 1120, margin: "0 auto", padding: "28px 32px"}}>
          <div style={{marginBottom: 24}}>
            <h2 className="serif" style={{margin: 0, fontSize: "clamp(28px, 4vw, 44px)", fontWeight: 400, letterSpacing: "-0.025em", color: "var(--text-strong)", lineHeight: 1.05}}>
              I drafted your travel org.<br/>Approve what&apos;s right, fix what&apos;s not.
            </h2>
            <p style={{maxWidth: 700, marginTop: 14, fontSize: 13, color: "var(--text-3)", lineHeight: 1.55}}>
              I analysed your manager chains, 12 months of Navan approval history, and your cost-centre structure from SAP. Here&apos;s what I think your travel program should look like.
            </p>
          </div>

          <div style={{padding: 18, marginBottom: 24, background: "var(--brand-tint)", border: "1px solid var(--brand-border)", borderRadius: 12, display: "flex", gap: 14, alignItems: "flex-start"}}>
            <div style={{width: 36, height: 36, borderRadius: 10, background: "var(--brand)", color: "var(--bg)", display: "grid", placeItems: "center", flexShrink: 0}}>
              <Icon name="sparkle" size={16}/>
            </div>
            <div style={{flex: 1, minWidth: 0}}>
              <div style={{fontSize: 11, color: "var(--brand)", fontFamily: "var(--font-mono)", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: 4}}>
                Safiri · what I learned from your data
              </div>
              <div style={{fontSize: 14, color: "var(--text-strong)", lineHeight: 1.55, marginBottom: 10}}>
                You had <strong>9 421 trips last year</strong> with an average approval time of <strong>3h 12m</strong>. <strong>84%</strong> of trips got rubber-stamped at the manager step. I&apos;m proposing <strong>4 approval flows</strong> that cover <strong>97% of trips</strong> automatically, dropping average approval time to ~12 min.
              </div>
              <div style={{display: "flex", gap: 6, flexWrap: "wrap"}}>
                <Chip tone="savanna">4 flows drafted</Chip>
                <Chip tone="savanna">23 cost-centre owners auto-detected</Chip>
                <Chip tone="amber">6 exceptions need you</Chip>
                <Chip>R 52m budget allocated</Chip>
              </div>
            </div>
          </div>

          <div style={{display: "flex", gap: 4, marginBottom: 18, borderBottom: "1px solid var(--border)"}}>
            {[
              { id: "approvals", l: "Approval flows", n: 4 },
              { id: "tiers", l: "Tiers & policies", n: 5 },
              { id: "budgets", l: "Budgets per CC", n: 23 },
              { id: "exceptions", l: "Exceptions", n: 6, tone: "rose" },
            ].map(t => (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className="btn btn--ghost"
                style={{
                  padding: "8px 14px", fontSize: 13, borderRadius: 0,
                  borderBottom: `2px solid ${activeTab === t.id ? "var(--brand)" : "transparent"}`,
                  color: activeTab === t.id ? "var(--text-strong)" : "var(--text-3)",
                  fontWeight: activeTab === t.id ? 500 : 400, marginBottom: -1,
                }}
              >
                {t.l} <Chip tone={t.tone}>{t.n}</Chip>
              </button>
            ))}
          </div>

          {activeTab === "approvals" && <ApprovalFlowsInference/>}
          {activeTab === "tiers" && <TiersInference/>}
          {activeTab === "budgets" && <BudgetsInference/>}
          {activeTab === "exceptions" && <ExceptionsInference/>}

          <div style={{marginTop: 28, display: "flex", gap: 10, alignItems: "center"}}>
            <button className="btn btn--ghost" onClick={onBack}><Icon name="arrowL" size={12}/> Back</button>
            <div style={{flex: 1}}/>
            <button className="btn btn--secondary">Tweak in Policy Studio</button>
            <button className="btn btn--primary" onClick={onNext}>
              Accept · continue to policy import <Icon name="arrow" size={12}/>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const ApprovalFlowsInference = () => (
  <div style={{display: "flex", flexDirection: "column", gap: 12}}>
    {[
      { n: "Domestic SA · self-cap", scope: "Tier 1-2 · ≤ R 12k · within policy", covers: "62% of trips", why: "84% of these got rubber-stamped historically — automating saves 47 min × 5 832 = 4 569 hours/year of manager time.", steps: ["Submitted", "AI compliance", "Auto-approve"], conf: 96 },
      { n: "Domestic SA · manager", scope: "Tier 2-3 · R 12k–R 35k OR out-of-policy", covers: "24% of trips", why: "Routes to direct_manager (from CSV manager_email). SLA 2h, auto-nudge at 1h, escalate to dept_head at 4h.", steps: ["Submitted", "AI compliance", "Direct manager", "Approve & book"], conf: 94 },
      { n: "International / regional", scope: "Cross-border · R 35k+ · biz class", covers: "11% of trips", why: "Direct manager → dept head → CFO co-sign over R 80k. Self-approval block at CFO (auto-routes to deputy).", steps: ["Submitted", "AI compliance", "Direct manager", "Dept head", "CFO (if >R80k)"], conf: 91 },
      { n: "Executive (T4+)", scope: "Director level + · any travel", covers: "3% of trips", why: "Self-cap up to R 100k. Above, only CEO + Board chair can sign. Built around your historical executive travel exception log.", steps: ["Submitted", "AI compliance", "Self-approve under R100k", "CEO over R 100k"], conf: 88 },
    ].map((f, i) => (
      <div key={i} style={{padding: 18, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 10, flexWrap: "wrap"}}>
          <Icon name="workflow" size={14} color="var(--brand)"/>
          <span style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)"}}>{f.n}</span>
          <Chip tone="brand">{f.covers}</Chip>
          <Chip>{f.scope}</Chip>
          <div style={{flex: 1}}/>
          <Chip tone={f.conf > 90 ? "savanna" : "amber"}>{f.conf}% confidence</Chip>
        </div>

        <div style={{display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", marginBottom: 10}}>
          {f.steps.map((s, j) => (
            <Fragment key={s}>
              <div style={{padding: "5px 10px", background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 6, fontSize: 11, color: "var(--text-2)"}}>{s}</div>
              {j < f.steps.length - 1 && <Icon name="arrow" size={10} color="var(--text-3)"/>}
            </Fragment>
          ))}
        </div>

        <div style={{fontSize: 12, color: "var(--text-3)", lineHeight: 1.55, marginBottom: 10}}>
          <Icon name="sparkle" size={10} color="var(--brand)" style={{verticalAlign: "middle", marginRight: 4}}/>
          {f.why}
        </div>

        <div style={{display: "flex", gap: 6}}>
          <button className="btn btn--primary" style={{fontSize: 11, padding: "4px 12px"}}><Icon name="check" size={11}/> Accept</button>
          <button className="btn btn--secondary" style={{fontSize: 11, padding: "4px 12px"}}><Icon name="edit" size={11}/> Tweak</button>
          <button className="btn btn--ghost" style={{fontSize: 11, padding: "4px 12px", color: "var(--text-3)"}}>See historical data →</button>
        </div>
      </div>
    ))}
  </div>
);

const TiersInference = () => (
  <div className="card" style={{padding: 18}}>
    <div style={{fontSize: 13, color: "var(--text-2)", lineHeight: 1.55, marginBottom: 14}}>
      Based on your salary bands + 12-month travel spend patterns, I&apos;m proposing these caps. Each is a starting point — edit any.
    </div>
    <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12}}>
      {[
        { t: "Tier 1", pop: 1248, dom: 8000, reg: 18000, intl: 0, class: "Eco only" },
        { t: "Tier 2", pop: 412, dom: 12000, reg: 25000, intl: 30000, class: "Eco · PE on 4h+" },
        { t: "Tier 3", pop: 87, dom: 18000, reg: 35000, intl: 60000, class: "Biz on 4h+" },
        { t: "Tier 4", pop: 11, dom: 35000, reg: 80000, intl: 180000, class: "Biz · First on 8h+" },
        { t: "Tier 5", pop: 6, dom: 0, reg: 0, intl: 0, class: "No cap" },
      ].map(tt => (
        <div key={tt.t} style={{padding: 14, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8}}>
          <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 10}}>
            <span style={{padding: "2px 8px", borderRadius: 999, background: "var(--brand-tint)", color: "var(--brand)", fontSize: 11, fontFamily: "var(--font-mono)", fontWeight: 600}}>{tt.t}</span>
            <span style={{fontSize: 11, color: "var(--text-3)"}}>{tt.pop} people</span>
          </div>
          <div style={{display: "flex", flexDirection: "column", gap: 6, fontSize: 11}}>
            <CapRow l="Domestic SA" v={tt.dom}/>
            <CapRow l="Regional Africa" v={tt.reg}/>
            <CapRow l="International" v={tt.intl}/>
            <div style={{padding: 6, background: "var(--surface)", borderRadius: 4, color: "var(--text-2)", fontSize: 11}}>
              Class · {tt.class}
            </div>
          </div>
        </div>
      ))}
    </div>
  </div>
);

const CapRow = ({ l, v }) => (
  <div style={{display: "flex", justifyContent: "space-between"}}>
    <span style={{color: "var(--text-3)"}}>{l}</span>
    <span className="mono tnum" style={{color: "var(--text-strong)"}}>
      {v === 0 ? "—" : <Rand amount={v}/>}
    </span>
  </div>
);

const BudgetsInference = () => (
  <div className="card" style={{padding: 18}}>
    <div style={{fontSize: 13, color: "var(--text-2)", lineHeight: 1.55, marginBottom: 14}}>
      I cross-referenced your SAP cost centres against the last 12 months of trip volume to suggest a baseline budget per CC. <strong>23 cost centres</strong> · <strong>23 budget owners auto-detected</strong> (highest-tier person in the CC&apos;s manager chain).
    </div>
    <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 10}}>
      {[
        { cc: "RISK-OPS-2026", own: "Sipho v. Rooyen", last: 2624000, suggest: 4200000, conf: 95 },
        { cc: "IB-DEALS-2026", own: "T. Mokoena", last: 6240000, suggest: 8400000, conf: 92 },
        { cc: "PB-RETAIL-2026", own: "L. Tshabalala", last: 8240000, suggest: 12000000, conf: 94 },
        { cc: "ENG-PLATFORM-2026", own: "M. Khoza", last: 1840000, suggest: 3000000, conf: 88 },
        { cc: "EXEC-OFFICE-2026", own: "M. Pieterse", last: 1420000, suggest: 1800000, conf: 90 },
        { cc: "MKT-BRAND-2026", own: "A. Adams", last: 308700, suggest: 1200000, conf: 64, sub: "Lower conf · low past volume" },
      ].map(b => (
        <div key={b.cc} style={{padding: 12, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8}}>
          <div style={{display: "flex", alignItems: "center", gap: 6, marginBottom: 6}}>
            <span className="mono" style={{fontSize: 11, color: "var(--text-strong)", fontWeight: 500}}>{b.cc}</span>
            <div style={{flex: 1}}/>
            <Chip tone={b.conf > 85 ? "savanna" : "amber"}>{b.conf}%</Chip>
          </div>
          <div style={{fontSize: 11, color: "var(--text-3)", marginBottom: 8}}>Owner: {b.own}</div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4}}>
            <span style={{color: "var(--text-3)"}}>Last 12mo spend</span>
            <span className="mono tnum" style={{color: "var(--text-2)"}}><Rand amount={b.last}/></span>
          </div>
          <div style={{display: "flex", justifyContent: "space-between", fontSize: 11}}>
            <span style={{color: "var(--brand)"}}>AI suggests</span>
            <span className="mono tnum" style={{color: "var(--text-strong)", fontWeight: 500}}><Rand amount={b.suggest}/></span>
          </div>
          {b.sub && <div style={{fontSize: 10, color: "var(--text-3)", marginTop: 6, fontStyle: "italic"}}>{b.sub}</div>}
        </div>
      ))}
    </div>
  </div>
);

const ExceptionsInference = () => (
  <div className="card">
    <div style={{padding: "14px 18px", borderBottom: "1px solid var(--border)", fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>
      Edge cases I couldn&apos;t decide automatically · please pick
    </div>
    {[
      { e: "M. Pieterse (CFO) is the budget owner for EXEC-OFFICE-2026 — he can't self-approve his own travel under standard rules", fix: "Default to deputy CFO (J. Marais) for self-approval cases", choices: ["Use deputy CFO", "Use COO", "Allow self-approve"] },
      { e: "3 contractors with no manager_email, no tier, no historical trips", fix: "Mark as 'guest travellers' — limited to single trips with sponsor approval", choices: ["Guest mode", "Block from travel", "Assign sponsor"] },
      { e: "ENG-PLATFORM-2026 has 218 people but historical CC spend was only R 1.8m — looks under-budgeted for expected growth", fix: "I suggest R 3m based on team headcount × per-capita average", choices: ["Use R 3m", "Use R 1.8m", "Manual"] },
      { e: "B-BBEE Level not in HRIS — 184 employees missing classification", fix: "Auto-pull from DTI public registry by ID number", choices: ["Auto-pull", "Skip for now", "Manual review"] },
      { e: "Sage People shows 12 employees on 'extended leave' — should they keep travel privileges?", fix: "Suspend automatically, re-enable on return", choices: ["Suspend", "Keep active", "Per-person"] },
      { e: "Found 2 'Mandla Pieterse' records (CFO + a different person in PB) — confirm distinct identities", fix: "Use employee IDs to keep distinct, alert on travel collisions", choices: ["Keep distinct", "Merge", "Manual"] },
    ].map((ex, i, arr) => (
      <div key={i} style={{padding: "14px 18px", borderBottom: i < arr.length - 1 ? "1px solid var(--divider)" : "none"}}>
        <div style={{display: "flex", alignItems: "flex-start", gap: 10, marginBottom: 8}}>
          <Icon name="alert" size={12} color="var(--rose)" style={{marginTop: 3, flexShrink: 0}}/>
          <div style={{flex: 1, fontSize: 13, color: "var(--text-strong)", lineHeight: 1.55}}>{ex.e}</div>
        </div>
        <div style={{paddingLeft: 22, fontSize: 12, color: "var(--text-3)", marginBottom: 10, lineHeight: 1.55}}>
          <Icon name="sparkle" size={10} color="var(--brand)" style={{verticalAlign: "middle", marginRight: 4}}/>
          <strong style={{color: "var(--text-2)"}}>AI suggests:</strong> {ex.fix}
        </div>
        <div style={{paddingLeft: 22, display: "flex", gap: 6}}>
          {ex.choices.map((c, j) => (
            <button key={c} className={j === 0 ? "btn btn--primary" : "btn btn--secondary"} style={{fontSize: 11, padding: "4px 10px"}}>{c}</button>
          ))}
        </div>
      </div>
    ))}
  </div>
);

export const PolicyImporter = ({ onBack, onNext }) => (
  <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
    <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
      <button className="btn btn--ghost btn--icon" onClick={onBack}><Icon name="arrowL" size={14}/></button>
      <span className="section-label">Onboarding · 03</span>
      <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Import your travel policy</span>
      <Chip tone="brand" dot>PDF read · 47 rules extracted</Chip>
      <div style={{flex: 1}}/>
    </header>

    <div style={{flex: 1, overflow: "hidden", display: "grid", gridTemplateColumns: "minmax(0, 380px) minmax(0, 1fr)"}}>
      <div style={{borderRight: "1px solid var(--border)", padding: 16, overflow: "auto", background: "var(--surface-2)"}}>
        <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: 14}}>
          <Icon name="file" size={14} color="var(--text-3)"/>
          <div style={{flex: 1, fontSize: 13, color: "var(--text-strong)"}}>Travel-Policy-v3-Mar2026.pdf</div>
          <span style={{fontSize: 11, color: "var(--text-3)"}}>p. 8 of 72</span>
        </div>

        <div style={{
          background: "#fafaf7", color: "#1f1f1b",
          padding: "32px 28px", borderRadius: 6,
          border: "1px solid var(--border)",
          fontFamily: "Georgia, serif", fontSize: 11.5, lineHeight: 1.55,
          boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
          position: "relative",
        }}>
          <div style={{fontSize: 9, color: "#76746a", letterSpacing: "0.1em", textTransform: "uppercase", marginBottom: 14}}>STANDARD BANK GROUP — TRAVEL POLICY V3</div>
          <div style={{fontSize: 14, fontWeight: 600, marginBottom: 8}}>4. Air Travel</div>
          <div style={{fontSize: 12, color: "#3a3a33", marginBottom: 8, fontStyle: "italic"}}>4.1 Class of Service</div>
          <p style={{margin: 0, marginBottom: 10}}>
            Employees at Band A through C shall book economy class for all domestic and regional African flights. <span style={{background: "rgba(232,154,76,0.3)", padding: "0 2px"}}>Band C employees may book premium economy on flights exceeding 2 hours in duration.</span>
          </p>
          <p style={{margin: 0, marginBottom: 10}}>
            <span style={{background: "rgba(232,154,76,0.3)", padding: "0 2px"}}>Directors (Band D) and above are entitled to business class on intercontinental flights and on regional flights exceeding 4 hours duration.</span> Premium economy is the default for shorter sectors.
          </p>
          <p style={{margin: 0, marginBottom: 10}}>
            <span style={{background: "rgba(224,78,92,0.2)", padding: "0 2px"}}>Where a journey of unusual duration or complexity necessitates a higher class of service, prior approval must be obtained from the relevant Executive Committee member.</span>
          </p>
          <div style={{position: "absolute", top: 14, right: 14, background: "var(--brand)", color: "var(--bg)", padding: "2px 8px", borderRadius: 4, fontFamily: "var(--font-mono)", fontSize: 9, fontWeight: 700}}>5 RULES ON THIS PAGE</div>
        </div>
      </div>

      <div style={{overflowY: "auto", padding: 24}}>
        <div style={{padding: 18, marginBottom: 20, background: "var(--brand-tint)", border: "1px solid var(--brand-border)", borderRadius: 12, display: "flex", gap: 14, alignItems: "flex-start"}}>
          <Icon name="sparkle" size={20} color="var(--brand)" style={{marginTop: 2, flexShrink: 0}}/>
          <div style={{flex: 1, minWidth: 0}}>
            <div style={{fontSize: 11, color: "var(--brand)", fontFamily: "var(--font-mono)", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: 4}}>
              Safiri · PDF parsed
            </div>
            <div style={{fontSize: 14, color: "var(--text-strong)", lineHeight: 1.55, marginBottom: 8}}>
              Read all 72 pages. Extracted <strong>47 structured rules</strong>, <strong>9 caps</strong>, <strong>14 carrier preferences</strong>. <strong>4 sentences I couldn&apos;t convert</strong> (highlighted red in PDF). Reading time: 2.3 seconds.
            </div>
            <div style={{display: "flex", gap: 6, flexWrap: "wrap"}}>
              <Chip tone="savanna">43 ready</Chip>
              <Chip tone="rose">4 ambiguous</Chip>
              <Chip>2 conflict with org inference</Chip>
            </div>
          </div>
        </div>

        <div className="section-label" style={{marginBottom: 10}}>Rules extracted from page 8 (Air Travel)</div>

        <div style={{display: "flex", flexDirection: "column", gap: 10, marginBottom: 24}}>
          <PolicyRule quote={"Band C employees may book premium economy on flights exceeding 2 hours."} rule={"For Tier 2 (Band C → Tier 2 from your CSV), allow Premium Economy when flight duration > 2h"} tone="savanna" conf={98}/>
          <PolicyRule quote={"Directors (Band D) and above are entitled to business class on intercontinental flights and on regional flights exceeding 4 hours duration."} rule={"For Tier 3+ (Band D+), allow Business class when sector ≥ 4h OR intercontinental"} tone="savanna" conf={96}/>
          <PolicyRule quote={"Where a journey of unusual duration or complexity necessitates a higher class of service, prior approval must be obtained from the relevant Executive Committee member."} rule={"CAN'T CONVERT — 'unusual duration' is subjective"} tone="rose" conf={32} note="This is a human-judgment clause. I suggest: route ANY class-exception to ExCo member (auto-detected: Mandla Pieterse for IB, S. Naidoo for Risk). You confirm the routing per-department." needsHuman/>
        </div>

        <div style={{marginTop: 24, display: "flex", alignItems: "center", gap: 10}}>
          <button className="btn btn--ghost" onClick={onBack}><Icon name="arrowL" size={12}/> Back</button>
          <div style={{flex: 1}}/>
          <button className="btn btn--secondary">Open in Policy Studio</button>
          <button className="btn btn--primary" onClick={onNext}>
            Accept all · continue <Icon name="arrow" size={12}/>
          </button>
        </div>
      </div>
    </div>
  </div>
);

const PolicyRule = ({ quote, rule, tone, conf, note, needsHuman }) => (
  <div style={{
    padding: 14,
    background: "var(--surface)",
    border: `1px solid ${tone === "rose" ? "var(--rose)" : "var(--border)"}`,
    borderLeft: `2px solid var(--${tone === "rose" ? "rose" : tone === "amber" ? "brand" : "savanna"})`,
    borderRadius: 10,
  }}>
    <div style={{
      padding: "8px 10px",
      background: "var(--surface-2)", border: "1px solid var(--border)",
      borderRadius: 6, fontSize: 11.5, color: "var(--text-2)",
      fontStyle: "italic", lineHeight: 1.5, marginBottom: 10,
    }}>
      <span style={{color: "var(--text-mute)", marginRight: 4, fontFamily: "var(--font-mono)"}}>p.8 · &ldquo;</span>
      {quote}
      <span style={{color: "var(--text-mute)", marginLeft: 4, fontFamily: "var(--font-mono)"}}>&rdquo;</span>
    </div>

    <div style={{display: "flex", alignItems: "flex-start", gap: 10}}>
      <Icon name={tone === "rose" ? "alert" : "sparkle"} size={12} color={`var(--${tone === "rose" ? "rose" : "brand"})`} style={{marginTop: 4}}/>
      <div style={{flex: 1}}>
        <div style={{fontSize: 12, color: "var(--text-strong)", lineHeight: 1.5, fontWeight: 500}}>{rule}</div>
        {note && <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 6, lineHeight: 1.55, fontStyle: "italic"}}>{note}</div>}
      </div>
      <Chip tone={tone}>{conf}%</Chip>
    </div>

    <div style={{marginTop: 10, display: "flex", gap: 6}}>
      {needsHuman ? (
        <>
          <button className="btn btn--primary" style={{fontSize: 10, padding: "3px 10px"}}>Use AI suggestion</button>
          <button className="btn btn--secondary" style={{fontSize: 10, padding: "3px 10px"}}>Edit manually</button>
          <button className="btn btn--ghost" style={{fontSize: 10, padding: "3px 10px", color: "var(--text-3)"}}>Skip</button>
        </>
      ) : (
        <>
          <button className="btn btn--secondary" style={{fontSize: 10, padding: "3px 10px"}}><Icon name="check" size={10}/> Accept</button>
          <button className="btn btn--ghost" style={{fontSize: 10, padding: "3px 10px"}}><Icon name="edit" size={10}/> Edit</button>
        </>
      )}
    </div>
  </div>
);
