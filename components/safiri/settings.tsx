// @ts-nocheck
"use client";

import { Chip, Icon, Rand } from "./atoms";

export const BudgetConfigView = () => (
  <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
    <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
      <span className="section-label">Manage</span>
      <h1 style={{margin: 0, fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Budget</h1>
      <div style={{flex: 1}}/>
      <button className="btn btn--secondary" style={{fontSize: 11}}><Icon name="download" size={11}/> Export</button>
      <button className="btn btn--primary" style={{fontSize: 11}}><Icon name="plus" size={11}/> New cost centre</button>
    </header>
    <div style={{flex: 1, overflowY: "auto", padding: 24}}>
      <div style={{display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 14, marginBottom: 24}}>
        <KPI l="FY26 budget" v={<Rand amount={52000000}/>}/>
        <KPI l="Spent YTD" v={<Rand amount={28140000}/>} sub="54%"/>
        <KPI l="AI-saved" v={<Rand amount={4820000}/>} sub="vs. forecast" tone="savanna"/>
        <KPI l="Forecast EoY" v={<Rand amount={47840000}/>} sub="R 4.2m under" tone="savanna"/>
      </div>

      <h2 style={{margin: "0 0 12px", fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Cost centres</h2>
      <div className="card" style={{overflow: "hidden"}}>
        <div style={{display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1.5fr 80px", padding: "10px 16px", background: "var(--surface-2)", fontSize: 10, color: "var(--text-3)", textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)"}}>
          <span>Cost centre</span><span>Owner</span><span>Budget</span><span>Used</span><span></span>
        </div>
        {[
          { c: "RISK-OPS-2026", o: "Sipho v.R.", budget: 4200000, used: 2624000 },
          { c: "IB-DEALS-2026", o: "T. Mokoena", budget: 8400000, used: 6240000 },
          { c: "PB-RETAIL-2026", o: "L. Tshabalala", budget: 12000000, used: 8240000 },
          { c: "ENG-PLATFORM-2026", o: "M. Khoza", budget: 3000000, used: 1840000 },
          { c: "EXEC-OFFICE-2026", o: "M. Pieterse", budget: 1800000, used: 1420000 },
        ].map((r, i) => {
          const pct = (r.used / r.budget) * 100;
          const remaining = r.budget - r.used;
          return (
            <div key={i} style={{
              display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1.5fr 80px",
              padding: "14px 16px", alignItems: "center",
              borderTop: "1px solid var(--divider)",
              fontSize: 12,
            }}>
              <div>
                <div style={{color: "var(--text-strong)", fontWeight: 500}}>{r.c}</div>
                <div style={{fontSize: 10, color: "var(--text-3)", fontFamily: "var(--font-mono)", marginTop: 2}}>FY 2026 · auto-rollover</div>
              </div>
              <div style={{color: "var(--text-2)"}}>{r.o}</div>
              <div className="mono tnum" style={{color: "var(--text-strong)"}}><Rand amount={r.budget}/></div>
              <div>
                <div style={{display: "flex", justifyContent: "space-between", marginBottom: 4, fontSize: 11}}>
                  <span className="mono" style={{color: "var(--text-2)"}}><Rand amount={r.used}/></span>
                  <span className="mono" style={{color: "var(--text-3)"}}>{pct.toFixed(0)}%</span>
                </div>
                <div style={{height: 4, background: "var(--surface-2)", borderRadius: 2, overflow: "hidden"}}>
                  <div style={{width: `${pct}%`, height: "100%", background: pct > 80 ? "var(--rose)" : pct > 60 ? "var(--brand)" : "var(--savanna)"}}/>
                </div>
                <div style={{fontSize: 10, color: "var(--text-3)", marginTop: 3, fontFamily: "var(--font-mono)"}}><Rand amount={remaining}/> remaining</div>
              </div>
              <div style={{display: "flex", justifyContent: "flex-end", gap: 4}}>
                <button className="btn btn--ghost btn--icon"><Icon name="edit" size={12}/></button>
                <button className="btn btn--ghost btn--icon"><Icon name="moreV" size={12}/></button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  </div>
);

const KPI = ({ l, v, sub, tone }) => (
  <div className="card" style={{padding: 14}}>
    <div className="section-label">{l}</div>
    <div className="mono tnum" style={{fontSize: 22, color: "var(--text-strong)", marginTop: 4}}>{v}</div>
    {sub && <div style={{fontSize: 11, color: tone === "savanna" ? "var(--savanna)" : "var(--text-3)", marginTop: 4}}>{sub}</div>}
  </div>
);
