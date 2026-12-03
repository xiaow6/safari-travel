// @ts-nocheck
"use client";

import { Chip, Icon, Rand } from "./atoms";

export const ExpenseReconciliation = ({ trip, onBack, onSubmit }) => (
  <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
    <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
      <button className="btn btn--ghost btn--icon" onClick={onBack}><Icon name="arrowL" size={14}/></button>
      <span className="section-label">Expenses</span>
      <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Joburg trip · 10-11 May</span>
      <Chip tone="brand" dot>AI reconciled · 1 flag</Chip>
      <div style={{flex: 1}}/>
      <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="download" size={11}/> Export</button>
    </header>

    <div style={{flex: 1, overflowY: "auto"}}>
      <div style={{maxWidth: 1080, margin: "0 auto", padding: "28px 32px"}}>
        <div style={{display: "flex", alignItems: "flex-start", gap: 24, marginBottom: 24, flexWrap: "wrap"}}>
          <div style={{flex: 1, minWidth: 280}}>
            <h1 className="serif" style={{margin: 0, fontSize: "clamp(28px, 4.2vw, 44px)", fontWeight: 400, letterSpacing: "-0.025em", color: "var(--text-strong)", lineHeight: 1.05}}>
              <Rand amount={9184} big/>
            </h1>
            <p style={{fontSize: 13, color: "var(--text-3)", marginTop: 10, maxWidth: 520, lineHeight: 1.55}}>
              14 receipts. <strong style={{color: "var(--savanna)"}}>13 auto-matched.</strong> 1 needs your eyes. <strong style={{color: "var(--text-strong)"}}>R 1 198 VAT recoverable</strong> from SARS.
            </p>
          </div>
          <div style={{display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end"}}>
            <Chip tone="savanna" dot>R 380 under per-diem cap</Chip>
            <Chip tone="brand">Auto-charged · corporate card</Chip>
          </div>
        </div>

        <div style={{
          padding: 16, marginBottom: 20,
          background: "var(--brand-tint)", border: "1px solid var(--brand-border)",
          borderRadius: 12, display: "flex", gap: 14, alignItems: "flex-start",
        }}>
          <div style={{
            width: 32, height: 32, borderRadius: 8,
            background: "var(--brand)", color: "var(--bg)",
            display: "grid", placeItems: "center", flexShrink: 0,
          }}>
            <Icon name="sparkle" size={14}/>
          </div>
          <div style={{flex: 1, fontSize: 12, color: "var(--text-2)", lineHeight: 1.6, minWidth: 0}}>
            <div style={{fontSize: 10, color: "var(--brand)", letterSpacing: "0.08em", textTransform: "uppercase", fontFamily: "var(--font-mono)", marginBottom: 6}}>
              Reconcile-03 · 4m of work for you
            </div>
            <p style={{margin: 0}}>
              I matched 12 corporate-card transactions to this trip. Pulled 2 missing receipts via your linked accounts (Uber + Test Kitchen). Validated VAT on 11 SARS-compliant invoices. Found <strong>1 transaction I can&apos;t match</strong> — Truth Coffee R 76 — please confirm if this was business.
            </p>
          </div>
        </div>

        <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12, marginBottom: 24}}>
          {[
            { l: "Flights", v: 1480, icon: "plane2" },
            { l: "Lodging", v: 2900, icon: "hotel" },
            { l: "Ground", v: 580, icon: "car" },
            { l: "Meals", v: 4148, icon: "coffee" },
            { l: "Other", v: 76, icon: "more" },
          ].map(c => (
            <div key={c.l} style={{padding: 14, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10}}>
              <div style={{display: "flex", alignItems: "center", gap: 6, marginBottom: 8}}>
                <Icon name={c.icon} size={12} color="var(--text-3)"/>
                <span style={{fontSize: 11, color: "var(--text-3)"}}>{c.l}</span>
              </div>
              <div className="mono tnum" style={{fontSize: 16, color: "var(--text-strong)"}}><Rand amount={c.v}/></div>
            </div>
          ))}
        </div>

        <div className="card" style={{overflow: "hidden", marginBottom: 24}}>
          <div style={{padding: "12px 18px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 10}}>
            <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Receipts · 14</div>
            <Chip tone="rose">1 needs review</Chip>
            <div style={{flex: 1}}/>
            <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="plus" size={11}/> Add receipt</button>
          </div>

          <div style={{display: "grid", gridTemplateColumns: "40px minmax(0, 2fr) 80px 80px 90px 100px 30px", padding: "8px 18px", background: "var(--surface-2)", fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)", borderBottom: "1px solid var(--border)"}}>
            <span></span><span>Vendor</span><span>Date</span><span style={{textAlign: "right"}}>VAT</span><span style={{textAlign: "right"}}>Amount</span><span style={{textAlign: "center"}}>Status</span><span></span>
          </div>

          {[
            { v: "FlySafair · FA213", cat: "Flight", date: "10 May", vat: 192, amount: 1480, status: "matched" },
            { v: "Uber · airport → office", cat: "Ground", date: "10 May", vat: 53, amount: 412, status: "auto" },
            { v: "Radisson Sandton", cat: "Lodging", date: "10-11 May", vat: 378, amount: 2900, status: "matched" },
            { v: "Test Kitchen · dinner", cat: "Meals", date: "10 May", vat: 167, amount: 1290, status: "auto" },
            { v: "Uber · hotel → meeting", cat: "Ground", date: "11 May", vat: 11, amount: 84, status: "matched" },
            { v: "Truth Coffee", cat: "Meals", date: "11 May 08:42", vat: 10, amount: 76, status: "flag" },
            { v: "Hotel breakfast (extra guest)", cat: "Meals", date: "11 May", vat: 41, amount: 320, status: "matched" },
            { v: "Mango · JE176 return", cat: "Flight", date: "11 May", vat: 0, amount: 0, status: "matched", sub: "Included in outbound fare" },
            { v: "Uber · office → airport", cat: "Ground", date: "11 May", vat: 11, amount: 84, status: "matched" },
            { v: "Sandton City lunch", cat: "Meals", date: "11 May", vat: 92, amount: 712, status: "matched" },
            { v: "Airport coffee · OR Tambo", cat: "Meals", date: "11 May", vat: 7, amount: 54, status: "matched" },
            { v: "Spar groceries (snacks)", cat: "Meals", date: "11 May", vat: 26, amount: 198, status: "matched" },
            { v: "Cab tip", cat: "Ground", date: "10 May", vat: 0, amount: 60, status: "matched" },
            { v: "Vodacom data top-up", cat: "Other", date: "10 May", vat: 8, amount: 60, status: "matched" },
          ].map((r, i, arr) => (
            <ReceiptRow key={i} r={r} last={i === arr.length - 1}/>
          ))}
        </div>

        <div className="card" style={{padding: 18, marginBottom: 24}}>
          <div style={{display: "flex", alignItems: "baseline", gap: 12, marginBottom: 14, flexWrap: "wrap"}}>
            <div className="section-label">VAT recovery</div>
            <Chip tone="savanna">SARS-compliant · 11/14 invoices valid</Chip>
            <div style={{flex: 1}}/>
            <span style={{fontSize: 11, color: "var(--text-3)"}}>From Reconcile-03</span>
          </div>
          <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 14, marginBottom: 14}}>
            <KV2 l="Recoverable" v={<Rand amount={1198}/>} tone="savanna"/>
            <KV2 l="VAT rate" v="15%"/>
            <KV2 l="Valid tax invoices" v="11 / 14"/>
            <KV2 l="Next SARS batch" v="Sep eFiling"/>
          </div>
          <div style={{padding: 12, background: "var(--surface-2)", borderRadius: 8, fontSize: 11, color: "var(--text-2)", lineHeight: 1.55}}>
            3 receipts (Truth Coffee, cab tip, Spar) don&apos;t carry a VAT number — they&apos;re not eligible for recovery, but Reconcile-03 already removed them from the VAT batch. You&apos;re not losing anything; the system just won&apos;t waste finance&apos;s time on uncollectable amounts.
          </div>
        </div>

        <div style={{
          padding: 18, background: "var(--surface)",
          border: "1px solid var(--border)", borderRadius: 12,
          display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap",
        }}>
          <div style={{flex: 1, minWidth: 200}}>
            <div className="section-label">Total to submit</div>
            <div className="mono tnum" style={{fontSize: 22, color: "var(--text-strong)", marginTop: 2}}>
              <Rand amount={9184}/>
            </div>
            <div style={{fontSize: 11, color: "var(--text-3)", marginTop: 2}}>
              R 9 108 already on corporate card · R 76 personal · R 1 198 VAT will return next cycle
            </div>
          </div>
          <button className="btn btn--ghost" style={{color: "var(--rose)", fontSize: 12}}><Icon name="x" size={11}/> Dispute the Truth Coffee charge</button>
          <button className="btn btn--secondary"><Icon name="eye" size={11}/> Review flags first</button>
          <button data-testid="submit-expense" className="btn btn--primary" onClick={onSubmit}>
            <Icon name="check" size={13}/> Submit · R 9 184
          </button>
        </div>
      </div>
    </div>
  </div>
);

const ReceiptRow = ({ r, last }) => {
  const statusMap = {
    matched: { tone: "savanna", l: "matched", dot: false },
    auto: { tone: "brand", l: "AI-fetched", dot: false },
    flag: { tone: "rose", l: "review", dot: true },
  };
  const s = statusMap[r.status];
  return (
    <div style={{
      display: "grid", gridTemplateColumns: "40px minmax(0, 2fr) 80px 80px 90px 100px 30px",
      padding: "12px 18px", alignItems: "center",
      borderBottom: last ? "none" : "1px solid var(--divider)",
      fontSize: 12,
    }}>
      <div className="placeholder-img" style={{width: 24, height: 32, borderRadius: 4, fontSize: 7}}>R</div>
      <div style={{minWidth: 0}}>
        <div style={{color: "var(--text-strong)", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap"}}>{r.v}</div>
        <div style={{fontSize: 10, color: "var(--text-3)"}}>{r.cat}{r.sub ? ` · ${r.sub}` : ""}</div>
      </div>
      <span className="mono" style={{fontSize: 11, color: "var(--text-3)"}}>{r.date}</span>
      <span className="mono tnum" style={{fontSize: 11, color: r.vat === 0 ? "var(--text-mute)" : "var(--text-2)", textAlign: "right"}}>
        {r.vat === 0 ? "—" : <>R {r.vat}</>}
      </span>
      <span className="mono tnum" style={{color: r.amount === 0 ? "var(--text-mute)" : "var(--text-strong)", fontWeight: 500, textAlign: "right"}}>
        {r.amount === 0 ? "incl." : <Rand amount={r.amount}/>}
      </span>
      <div style={{display: "flex", justifyContent: "center"}}>
        <Chip tone={s.tone} dot={s.dot}>{s.l}</Chip>
      </div>
      <Icon name="moreV" size={12} color="var(--text-3)"/>
    </div>
  );
};

const KV2 = ({ l, v, tone }) => (
  <div>
    <div className="section-label">{l}</div>
    <div className="mono tnum" style={{fontSize: 18, color: tone === "savanna" ? "var(--savanna)" : "var(--text-strong)", marginTop: 4}}>{v}</div>
  </div>
);

export const VATRecoveryPack = ({ onBack }) => (
  <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
    <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
      {onBack && <button className="btn btn--ghost btn--icon" onClick={onBack}><Icon name="arrowL" size={14}/></button>}
      <span className="section-label">Finance</span>
      <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>VAT Recovery Pack · Q3 2026</span>
      <Chip tone="savanna" dot>Ready for SARS</Chip>
      <div style={{flex: 1}}/>
      <button className="btn btn--secondary"><Icon name="download" size={11}/> CSV</button>
      <button className="btn btn--primary"><Icon name="check" size={11}/> Submit to SARS eFiling</button>
    </header>

    <div style={{flex: 1, overflowY: "auto"}}>
      <div style={{maxWidth: 1080, margin: "0 auto", padding: "28px 32px"}}>

        <div style={{display: "flex", alignItems: "flex-start", gap: 24, marginBottom: 24, flexWrap: "wrap"}}>
          <div style={{flex: 1, minWidth: 280}}>
            <div className="section-label" style={{marginBottom: 6}}>Recoverable this quarter</div>
            <div className="serif" style={{fontSize: "clamp(36px, 5vw, 56px)", fontWeight: 400, color: "var(--text-strong)", letterSpacing: "-0.025em", lineHeight: 1}}>
              <Rand amount={412800} big/>
            </div>
            <div style={{fontSize: 13, color: "var(--text-3)", marginTop: 10}}>
              2 184 receipts · 99.7% match rate · R 412 800 expected back from SARS
            </div>
          </div>
          <div style={{display: "flex", flexDirection: "column", gap: 8}}>
            <Chip tone="savanna" dot>SARS VAT201 ready</Chip>
            <Chip tone="brand">AI-prepared · 6 mismatches</Chip>
            <Chip>Last quarter: R 384 200</Chip>
          </div>
        </div>

        <div className="card" style={{padding: 20, marginBottom: 20}}>
          <div style={{display: "flex", alignItems: "baseline", gap: 12, marginBottom: 14, flexWrap: "wrap"}}>
            <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>VAT recovery · last 4 quarters</div>
            <Chip tone="savanna">↗ 33% vs same quarter last year</Chip>
          </div>
          <VATTrend/>
        </div>

        <div style={{display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr)", gap: 20, marginBottom: 20}}>
          <div className="card" style={{padding: 20}}>
            <div className="section-label" style={{marginBottom: 14}}>By department</div>
            <div style={{display: "flex", flexDirection: "column", gap: 12}}>
              {[
                { d: "Investment Bank", trips: 412, vat: 142800 },
                { d: "Personal Banking", trips: 384, vat: 108400 },
                { d: "Engineering", trips: 218, vat: 62100 },
                { d: "Risk & Compliance", trips: 158, vat: 48200 },
                { d: "Regional · Africa", trips: 142, vat: 36400 },
                { d: "Other", trips: 84, vat: 14900 },
              ].map(d => (
                <div key={d.d}>
                  <div style={{display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4}}>
                    <span style={{color: "var(--text-strong)"}}>{d.d}</span>
                    <span className="mono tnum" style={{color: "var(--text-2)"}}>
                      <span style={{color: "var(--text-strong)"}}><Rand amount={d.vat}/></span>
                      <span style={{color: "var(--text-3)", marginLeft: 6}}>{d.trips} trips</span>
                    </span>
                  </div>
                  <div style={{height: 4, background: "var(--surface-2)", borderRadius: 2, overflow: "hidden"}}>
                    <div style={{width: `${(d.vat / 142800) * 100}%`, height: "100%", background: "var(--savanna)"}}/>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card" style={{padding: 20}}>
            <div className="section-label" style={{marginBottom: 14}}>Needs finance review · 6</div>
            <div style={{display: "flex", flexDirection: "column", gap: 10}}>
              {[
                { reason: "VAT number invalid", v: "Hotel Indaba CPT", amount: 184 },
                { reason: "Foreign invoice · no VAT", v: "Hilton Lagos", amount: 0 },
                { reason: "Receipt < R 50 (no claim)", v: "Various", amount: 240 },
                { reason: "Date mismatch", v: "Bolt trip · 12 Aug", amount: 38 },
                { reason: "Duplicate", v: "Westin Foreshore", amount: 612 },
                { reason: "Vendor missing reg #", v: "Truth Coffee", amount: 18 },
              ].map((m, i) => (
                <div key={i} style={{padding: 10, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8, display: "flex", alignItems: "center", gap: 8}}>
                  <Icon name="alert" size={10} color="var(--rose)"/>
                  <div style={{flex: 1, minWidth: 0}}>
                    <div style={{fontSize: 12, color: "var(--text-strong)"}}>{m.reason}</div>
                    <div style={{fontSize: 10, color: "var(--text-3)"}}>{m.v}</div>
                  </div>
                  <span className="mono tnum" style={{fontSize: 11, color: "var(--text-mute)"}}>
                    {m.amount === 0 ? "—" : <>R {m.amount}</>}
                  </span>
                </div>
              ))}
            </div>
            <button className="btn btn--secondary" style={{marginTop: 12, fontSize: 11, width: "100%", justifyContent: "center"}}>
              Review all 6 →
            </button>
          </div>
        </div>

        <div className="card" style={{padding: 20}}>
          <div style={{display: "flex", alignItems: "baseline", gap: 12, marginBottom: 14}}>
            <div style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>SARS submission checklist</div>
            <Chip tone="brand">5 of 6 done by AI</Chip>
          </div>
          <div style={{display: "flex", flexDirection: "column", gap: 8}}>
            {[
              ["Match every receipt to trip ID", true, "AI"],
              ["Validate SARS-format tax invoices", true, "AI"],
              ["Reconcile to corporate card statements", true, "AI"],
              ["Aggregate by VAT category (15% / 0%)", true, "AI"],
              ["Generate VAT201 form draft", true, "AI"],
              ["Final review & e-sign", false, "You · est. 15 min"],
            ].map(([l, done, who], i) => (
              <div key={i} style={{
                padding: "10px 12px",
                background: done ? "var(--savanna-tint)" : "var(--surface-2)",
                border: `1px solid ${done ? "var(--savanna)" : "var(--border)"}`,
                borderRadius: 8, display: "flex", alignItems: "center", gap: 10,
              }}>
                <Icon name={done ? "check" : "clock"} size={13} color={done ? "var(--savanna)" : "var(--brand)"}/>
                <span style={{flex: 1, fontSize: 12, color: "var(--text-strong)"}}>{l}</span>
                <Chip tone={who === "AI" ? "brand" : "amber"}>{who}</Chip>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  </div>
);

const VATTrend = () => {
  const data = [
    { q: "Q4 25", v: 248000 },
    { q: "Q1 26", v: 310000 },
    { q: "Q2 26", v: 384200 },
    { q: "Q3 26", v: 412800 },
  ];
  const max = 460000;
  const W = 600, H = 140, padL = 40, padR = 16, padT = 10, padB = 24;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const bw = innerW / data.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{width: "100%", height: 140}}>
      {[0, 200000, 400000].map(v => (
        <g key={v}>
          <line x1={padL} x2={W - padR} y1={padT + innerH - (v / max) * innerH} y2={padT + innerH - (v / max) * innerH} stroke="var(--border)" strokeDasharray="2 4"/>
          <text x={padL - 6} y={padT + innerH - (v / max) * innerH + 3} fontSize="9" fill="var(--text-mute)" textAnchor="end" fontFamily="var(--font-mono)">R{(v / 1000).toFixed(0)}k</text>
        </g>
      ))}
      {data.map((d, i) => {
        const x = padL + i * bw + bw * 0.2;
        const w = bw * 0.6;
        const h = (d.v / max) * innerH;
        const y = padT + innerH - h;
        return (
          <g key={d.q}>
            <rect x={x} y={y} width={w} height={h} fill="var(--savanna)" rx="2"/>
            <text x={x + w / 2} y={y - 6} fontSize="10" fill="var(--text-2)" textAnchor="middle" fontFamily="var(--font-mono)">R{(d.v / 1000).toFixed(0)}k</text>
            <text x={x + w / 2} y={H - 8} fontSize="9" fill="var(--text-mute)" textAnchor="middle" fontFamily="var(--font-mono)">{d.q}</text>
          </g>
        );
      })}
    </svg>
  );
};
