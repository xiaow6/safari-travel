// @ts-nocheck
"use client";

import { Avatar, Chip, Icon, Rand, RunDot } from "./atoms";

export const ApprovalDecision = ({ onBack }) => (
  <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
    <header style={{
      height: 52, padding: "0 24px",
      borderBottom: "1px solid var(--border)",
      display: "flex", alignItems: "center", gap: 12,
      background: "var(--bg)", flexShrink: 0,
    }}>
      {onBack && (
        <button className="btn btn--ghost btn--icon" onClick={onBack}>
          <Icon name="arrowL" size={14}/>
        </button>
      )}
      <span className="section-label">Approvals</span>
      <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>#TRV-29481 · Lagos · M. Pieterse</span>
      <Chip tone="amber" dot>Step 2 of 3 · awaiting you</Chip>
      <div style={{flex: 1}}/>
      <span style={{fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>routed 47 min ago</span>
      <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="chat" size={11}/> Ask traveller</button>
    </header>

    <div style={{flex: 1, overflowY: "auto"}}>
      <div style={{maxWidth: 1100, margin: "0 auto", padding: "28px 32px"}}>
        <div style={{
          padding: 18, background: "var(--brand-tint)",
          border: "1px solid var(--brand-border)", borderRadius: 12,
          display: "flex", gap: 16, alignItems: "flex-start", marginBottom: 24,
        }}>
          <div style={{
            width: 40, height: 40, borderRadius: 10,
            background: "var(--brand)", color: "var(--bg)",
            display: "grid", placeItems: "center", flexShrink: 0,
          }}>
            <Icon name="sparkle" size={18}/>
          </div>
          <div style={{flex: 1, minWidth: 0}}>
            <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap"}}>
              <span className="mono" style={{fontSize: 10, color: "var(--brand)", letterSpacing: "0.08em", textTransform: "uppercase"}}>Safiri recommends</span>
              <Chip tone="savanna" dot>Approve with note</Chip>
              <span style={{fontSize: 11, color: "var(--text-3)"}}>confidence 87%</span>
            </div>
            <div style={{fontSize: 14, color: "var(--text-strong)", lineHeight: 1.55, marginBottom: 10}}>
              Trip is <strong>R 6 240 over Tier 3 policy cap</strong>, but the justification is sound. M. Pieterse has closed <strong>R 18m in fee revenue</strong> from the last two AfCFTA trips. The biz-class fare is the cheapest viable option (KQ economy adds a 6h stopover that would lose a working day). Visa expedite (+R 1 200) is genuinely needed — the 7-day standard window doesn&apos;t fit the conference date.
            </div>
            <div style={{display: "flex", gap: 6, flexWrap: "wrap"}}>
              {[
                ["Visa logistics handled", "savanna"],
                ["Hotel BEE Level 2", "savanna"],
                ["Cheapest viable biz fare", "savanna"],
                ["Class over T3 cap", "rose"],
                ["+18% over budget cap", "rose"],
              ].map(([l, t]) => (
                <Chip key={l} tone={t}>{l}</Chip>
              ))}
            </div>
          </div>
        </div>

        <div style={{
          padding: "14px 18px",
          background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12,
          display: "flex", gap: 10, alignItems: "center", marginBottom: 24, flexWrap: "wrap",
        }}>
          <div style={{flex: 1, minWidth: 220}}>
            <div style={{fontSize: 12, color: "var(--text-3)", marginBottom: 4}}>Your decision</div>
            <input className="input"
              placeholder="Optional note for the audit trail and the traveller…"
              defaultValue="AfCFTA strategically important. Biz class approved this once — please use diplomatic visa next time."/>
          </div>
          <button className="btn btn--ghost" style={{color: "var(--rose)"}}>
            <Icon name="x" size={12}/> Decline
          </button>
          <button className="btn btn--secondary">
            <Icon name="refresh" size={12}/> Negotiate with AI
          </button>
          <button data-testid="approve-decision" className="btn btn--primary" style={{padding: "8px 18px"}}>
            <Icon name="check" size={13}/> Approve · routes to CFO next
          </button>
        </div>

        <div style={{display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(280px, 320px)", gap: 20}}>
          <div style={{display: "flex", flexDirection: "column", gap: 20, minWidth: 0}}>
            <div className="card" style={{overflow: "hidden"}}>
              <div style={{padding: "14px 18px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap"}}>
                <h3 className="serif" style={{margin: 0, fontSize: "clamp(18px, 2.4vw, 22px)", fontWeight: 400, color: "var(--text-strong)"}}>Lagos · AfCFTA Summit</h3>
                <Chip tone="rose">Out of policy · R 6 240</Chip>
                <div style={{flex: 1}}/>
                <span className="mono" style={{fontSize: 11, color: "var(--text-3)"}}>20-22 May · 2 nights</span>
              </div>
              <div style={{padding: 18, display: "flex", flexDirection: "column", gap: 14}}>
                <Leg icon="plane2" cat="Flight · out" t="SAA SA60 · JNB → LOS" m="Wed 20 May · 14:55 · 4h 30m · Business" amount={29880} tags={[{t: "savanna", l: "BEE L1"}, {t: "amber", l: "Class exception"}]}/>
                <Leg icon="hotel" cat="Lodging" t="Lagos Continental · Executive Room" m="Wed → Fri · 2 nights · 5 min from venue" amount={8420} tags={[{t: "savanna", l: "Under cap"}]}/>
                <Leg icon="shield" cat="Visa" t="NG eVisa · 48h fast-track" m="Diplomatic channel · SA High Commission" amount={1200} tags={[{t: "amber", l: "Required · lead time"}]}/>
                <Leg icon="car" cat="Ground" t="Bolt corporate · 3 transfers" m="Estimated" amount={1740} tags={[]}/>
                <Leg icon="plane2" cat="Flight · return" t="SAA SA61 · LOS → JNB" m="Fri 22 May · 22:50 · Business" amount={0} tags={[]}/>

                <div style={{
                  padding: "14px 16px",
                  background: "var(--surface-2)", borderRadius: 10,
                  display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10,
                }}>
                  <div>
                    <div className="section-label">Total · all-in</div>
                    <div className="mono tnum" style={{fontSize: 24, color: "var(--text-strong)", marginTop: 2}}>
                      <Rand amount={41240}/>
                    </div>
                  </div>
                  <div style={{textAlign: "right"}}>
                    <div className="section-label">Tier 3 cap</div>
                    <div className="mono tnum" style={{fontSize: 16, color: "var(--text-3)", marginTop: 4}}>
                      <Rand amount={35000}/>
                    </div>
                    <div style={{fontSize: 11, color: "var(--rose)", marginTop: 4}}>+ <Rand amount={6240}/> · 18% over</div>
                  </div>
                </div>
              </div>
            </div>

            <div className="card" style={{padding: 18}}>
              <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 10}}>
                <Avatar name="Mandla Pieterse" size={24}/>
                <div>
                  <div style={{fontSize: 12, color: "var(--text-strong)", fontWeight: 500}}>Justification — from M. Pieterse</div>
                  <div style={{fontSize: 10, color: "var(--text-3)"}}>submitted 14:38</div>
                </div>
              </div>
              <p style={{
                fontSize: 13, color: "var(--text-2)", lineHeight: 1.6, margin: 0,
                borderLeft: "2px solid var(--brand)", paddingLeft: 14, fontStyle: "italic",
              }}>
                The AfCFTA Summit is the single most important annual gathering for Africa M&amp;A. Last two trips directly led to the Dangote Cement deal and the Stanbic IBTC partnership — combined R 18m in fee revenue. Biz class is genuinely required: I have 6 1-on-1s during travel and need to land able to function. Cheapest viable option after lots of searching.
              </p>
            </div>

            <div style={{
              padding: 16, background: "var(--surface-2)",
              border: "1px dashed var(--border-strong)", borderRadius: 12,
            }}>
              <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap"}}>
                <Icon name="sparkle" size={14} color="var(--brand)"/>
                <span className="mono" style={{fontSize: 11, color: "var(--brand)", letterSpacing: "0.06em", textTransform: "uppercase"}}>If you&apos;d rather decline · AI alternatives</span>
              </div>
              <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10}}>
                <Alternative title="KQ economy + 1 night Nairobi" save="R 18 400" cost="Loses 1 working day · landing tired"/>
                <Alternative title="Premium economy on SAA" save="R 9 200" cost="Within policy. M's history shows he pays the diff personally if forced."/>
                <Alternative title="Move trip 2 weeks → use diplomatic visa channel free" save="R 1 200" cost="Conference is fixed-date — not movable."/>
              </div>
            </div>
          </div>

          <div style={{display: "flex", flexDirection: "column", gap: 16}}>
            <div className="card" style={{padding: 16}}>
              <div className="section-label" style={{marginBottom: 12}}>Approval chain</div>
              <Chain steps={[
                { state: "done", role: "Direct manager", name: "L. Tshabalala", time: "approved 12m ago", note: "'Strategically important. Biz class fine.'" },
                { state: "active", role: "Dept head · IB", name: "You · S. Naidoo", time: "deciding now · 47m elapsed" },
                { state: "pending", role: "CFO", name: "Required if approved (over R 38k)", time: "auto-routes after you" },
              ]}/>
            </div>

            <div className="card" style={{padding: 16}}>
              <div className="section-label" style={{marginBottom: 12}}>Traveller — past 12 months</div>
              <div style={{display: "flex", gap: 10, marginBottom: 14}}>
                <Avatar name="Mandla Pieterse" size={40}/>
                <div style={{flex: 1, minWidth: 0}}>
                  <div style={{fontSize: 13, color: "var(--text-strong)", fontWeight: 500}}>M. Pieterse</div>
                  <div style={{fontSize: 11, color: "var(--text-3)"}}>Director M&amp;A · IB · Tier 3</div>
                </div>
              </div>
              <div style={{display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, fontSize: 11}}>
                <Stat l="Trips" v="22"/>
                <Stat l="Spend" v={<Rand amount={642100}/>}/>
                <Stat l="Compliance" v="94%"/>
                <Stat l="Variances" v="3" tone="amber"/>
              </div>
              <button className="btn btn--ghost" style={{marginTop: 12, fontSize: 11, width: "100%", justifyContent: "center"}}>See full history →</button>
            </div>

            <div className="card" style={{padding: 16}}>
              <div className="section-label" style={{marginBottom: 10}}>Budget impact</div>
              <div style={{fontSize: 12, color: "var(--text-2)", marginBottom: 6}}>
                Cost centre <span className="mono">IB-DEALS-2026</span>
              </div>
              <div style={{height: 6, background: "var(--surface-2)", borderRadius: 3, overflow: "hidden", marginBottom: 6, position: "relative"}}>
                <div style={{width: "74%", height: "100%", background: "var(--brand)"}}/>
                <div style={{position: "absolute", left: "74%", top: 0, bottom: 0, width: 2, background: "var(--rose)"}}/>
                <div style={{position: "absolute", left: "80%", top: 0, bottom: 0, width: 1, background: "var(--text-mute)"}}/>
              </div>
              <div style={{display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>
                <span>74% used today</span>
                <span>+0.5% if approved</span>
                <span>cap 100%</span>
              </div>
              <div style={{marginTop: 12, fontSize: 11, color: "var(--text-2)", lineHeight: 1.55}}>
                <Rand amount={2160000}/> remaining for the year · 7 months left
              </div>
            </div>

            <div className="card" style={{padding: 16}}>
              <div className="section-label" style={{marginBottom: 10}}>Audit trail</div>
              <div style={{display: "flex", flexDirection: "column", gap: 5, fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>
                <span><span style={{color: "var(--text-mute)"}}>06:38</span> · Composed by Booking-04A</span>
                <span><span style={{color: "var(--text-mute)"}}>06:43</span> · Policy-02 flagged class</span>
                <span><span style={{color: "var(--text-mute)"}}>06:48</span> · L. Tshabalala approved</span>
                <span><span style={{color: "var(--text-mute)"}}>06:52</span> · Routed to you</span>
                <span><span style={{color: "var(--text-mute)"}}>07:35</span> · You opened (1 of 3 times)</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
);

const Leg = ({ icon, cat, t, m, amount, tags = [] }) => (
  <div style={{
    display: "flex", gap: 14, alignItems: "flex-start",
    padding: "10px 0", borderBottom: "1px solid var(--divider)",
  }}>
    <div style={{
      width: 30, height: 30, borderRadius: 8,
      background: "var(--surface-2)", border: "1px solid var(--border)",
      display: "grid", placeItems: "center", color: "var(--text-2)", flexShrink: 0,
    }}>
      <Icon name={icon} size={13}/>
    </div>
    <div style={{flex: 1, minWidth: 0}}>
      <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)", marginBottom: 2}}>{cat}</div>
      <div style={{fontSize: 13, color: "var(--text-strong)"}}>{t}</div>
      <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>{m}</div>
      {tags.length > 0 && (
        <div style={{display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap"}}>
          {tags.map((tg, i) => <Chip key={i} tone={tg.t}>{tg.l}</Chip>)}
        </div>
      )}
    </div>
    <div className="mono tnum" style={{fontSize: 14, color: amount === 0 ? "var(--text-3)" : "var(--text-strong)", fontWeight: 500}}>
      {amount === 0 ? "incl." : <Rand amount={amount}/>}
    </div>
  </div>
);

const Chain = ({ steps }) => {
  const map = {
    done: { c: "var(--savanna)", bg: "var(--savanna-tint)", icon: "check" },
    active: { c: "var(--brand)", bg: "var(--brand-tint)", icon: "clock" },
    pending: { c: "var(--text-mute)", bg: "var(--surface-2)", icon: "user" },
  };
  return (
    <div>
      {steps.map((s, i) => {
        const m = map[s.state];
        const last = i === steps.length - 1;
        return (
          <div key={i} style={{display: "flex", gap: 10, alignItems: "flex-start", paddingBottom: last ? 0 : 14}}>
            <div style={{display: "flex", flexDirection: "column", alignItems: "center"}}>
              <div style={{
                width: 24, height: 24, borderRadius: 7,
                background: m.bg, color: m.c, border: `1px solid ${m.c}`,
                display: "grid", placeItems: "center",
              }}>
                <Icon name={m.icon} size={11}/>
              </div>
              {!last && <div style={{flex: 1, width: 1, background: "var(--border)", marginTop: 4, minHeight: 26}}/>}
            </div>
            <div style={{flex: 1, paddingTop: 2}}>
              <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>{s.role}</div>
              <div style={{fontSize: 12, fontWeight: 500, color: s.state === "pending" ? "var(--text-3)" : "var(--text-strong)", marginTop: 2}}>{s.name}</div>
              <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>{s.time}</div>
              {s.note && (
                <div style={{
                  marginTop: 6, padding: "5px 8px",
                  background: "var(--surface-2)", borderRadius: 5,
                  fontSize: 10, color: "var(--text-2)", fontStyle: "italic",
                  borderLeft: `2px solid ${m.c}`,
                }}>{s.note}</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const Stat = ({ l, v, tone }) => (
  <div>
    <div style={{fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>{l}</div>
    <div className="mono tnum" style={{fontSize: 16, color: tone === "amber" ? "var(--brand)" : "var(--text-strong)", marginTop: 2}}>{v}</div>
  </div>
);

const Alternative = ({ title, save, cost }) => (
  <div style={{padding: 12, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8}}>
    <div style={{fontSize: 12, color: "var(--text-strong)", fontWeight: 500, marginBottom: 4}}>{title}</div>
    <div style={{fontSize: 11, color: "var(--savanna)", fontFamily: "var(--font-mono)", marginBottom: 4}}>Saves {save}</div>
    <div style={{fontSize: 11, color: "var(--text-3)", lineHeight: 1.5}}>{cost}</div>
  </div>
);

export const ApprovalsQueue = ({ onOpen }) => {
  const items = [
    { id: "TRV-29481", who: "M. Pieterse", role: "Director · IB", title: "Lagos · AfCFTA biz class", amount: 41240, tone: "rose", rec: "Approve with note", recTone: "savanna", elapsed: "47m", flags: ["+18% over", "Class exception"] },
    { id: "TRV-29478", who: "Risk team × 5", role: "via S. v. Rooyen", title: "Cape Town · FSCA quarterly review", amount: 38240, tone: "amber", rec: "Approve", recTone: "savanna", elapsed: "12m", flags: ["Group · 5 pax"] },
    { id: "TRV-29477", who: "L. Mthembu", role: "Senior Manager", title: "Durban day-trip", amount: 1840, tone: "default", rec: "Auto-pass", recTone: "savanna", elapsed: "auto", flags: ["Within self-cap"] },
    { id: "TRV-29473", who: "K. Nkosi", role: "Engineer · Platform", title: "Cape Town · all-hands", amount: 8200, tone: "default", rec: "Approve", recTone: "savanna", elapsed: "2h", flags: ["Within policy"] },
    { id: "TRV-29470", who: "P. Steyn", role: "Analyst · Risk", title: "Pretoria · training course", amount: 4200, tone: "default", rec: "Approve", recTone: "savanna", elapsed: "3h", flags: ["Within policy"] },
    { id: "TRV-29469", who: "T. Khumalo", role: "M&A · IB", title: "London · D. Bank meetings (biz class)", amount: 84500, tone: "rose", rec: "Defer to CFO", recTone: "amber", elapsed: "5h", flags: ["+R 4 500 over class cap", "Needs CFO"] },
    { id: "TRV-29466", who: "N. Dlamini", role: "Engineer", title: "Stellenbosch site visit", amount: 1240, tone: "default", rec: "Auto-pass", recTone: "savanna", elapsed: "auto", flags: ["Within self-cap"] },
  ];

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{
        height: 52, padding: "0 24px",
        borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "center", gap: 12,
        background: "var(--bg)", flexShrink: 0,
      }}>
        <span className="section-label">Work</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Approvals</span>
        <Chip tone="rose">7 awaiting you</Chip>
        <div style={{flex: 1}}/>
        <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="filter" size={11}/> Filters</button>
      </header>

      <div style={{flex: 1, overflowY: "auto", padding: 24}}>
        <div style={{maxWidth: 1080, margin: "0 auto"}}>
          <div style={{
            padding: 14,
            background: "var(--brand-tint)",
            border: "1px solid var(--brand-border)", borderRadius: 10,
            display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 20,
          }}>
            <Icon name="sparkle" size={14} color="var(--brand)" style={{marginTop: 2, flexShrink: 0}}/>
            <div style={{flex: 1, fontSize: 13, color: "var(--text-2)", lineHeight: 1.55}}>
              <strong style={{color: "var(--text-strong)"}}>Safiri summary:</strong>{" "}
              5 of your 7 pending requests look routine (AI recommends approve). 2 need a closer look — both over budget cap. You can <strong>bulk-approve the 5</strong> with one click below.
            </div>
            <button className="btn btn--primary" style={{fontSize: 11, padding: "5px 12px", flexShrink: 0}}>
              Bulk approve 5
            </button>
          </div>

          <div className="card" style={{overflow: "hidden"}}>
            {items.map((r, i, arr) => (
              <div
                key={r.id}
                data-testid={`approval-${r.id}`}
                onClick={() => onOpen && onOpen(r.id)}
                style={{
                  padding: "16px 20px",
                  borderBottom: i < arr.length - 1 ? "1px solid var(--divider)" : "none",
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1.5fr) minmax(140px, 0.8fr) minmax(120px, 0.7fr) auto",
                  gap: 14, alignItems: "center",
                  cursor: "pointer", transition: "background 100ms",
                }}
                onMouseEnter={e => e.currentTarget.style.background = "var(--hover)"}
                onMouseLeave={e => e.currentTarget.style.background = "transparent"}
              >
                <div style={{minWidth: 0}}>
                  <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 4}}>
                    <span className="mono" style={{fontSize: 10, color: "var(--text-3)"}}>{r.id}</span>
                  </div>
                  <div style={{fontSize: 14, color: "var(--text-strong)", fontWeight: 500, marginBottom: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>{r.title}</div>
                  <div style={{display: "flex", gap: 4, flexWrap: "wrap"}}>
                    {r.flags.map(f => <Chip key={f} tone={r.tone === "rose" ? "rose" : r.tone === "amber" ? "amber" : undefined}>{f}</Chip>)}
                  </div>
                </div>
                <div style={{display: "flex", alignItems: "center", gap: 10, minWidth: 0}}>
                  <Avatar name={r.who} size={28}/>
                  <div style={{minWidth: 0}}>
                    <div style={{fontSize: 12, color: "var(--text-strong)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>{r.who}</div>
                    <div style={{fontSize: 10, color: "var(--text-3)"}}>{r.role}</div>
                  </div>
                </div>
                <div style={{display: "flex", alignItems: "center", gap: 6}}>
                  <Icon name="sparkle" size={10} color="var(--brand)"/>
                  <Chip tone={r.recTone}>{r.rec}</Chip>
                </div>
                <div className="mono tnum" style={{fontSize: 14, color: "var(--text-strong)", textAlign: "right"}}>
                  <Rand amount={r.amount}/>
                </div>
                <div style={{display: "flex", alignItems: "center", gap: 8}}>
                  <span style={{fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)", width: 36, textAlign: "right"}}>{r.elapsed}</span>
                  <Icon name="chevron" size={14} color="var(--text-3)"/>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
