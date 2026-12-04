// @ts-nocheck
"use client";

import { useState } from "react";
import { Chip, Icon } from "./atoms";

export const OnboardingWizard = ({ onNav }) => {
  const steps = [
    { id: "people", num: "01", t: "Import your people", sub: "CSV from your HRIS. AI maps the columns and infers tier from salary band.", icon: "users", status: "done", stat: "1 758 imported", time: "8 min" },
    { id: "org", num: "02", t: "Confirm AI's org inference", sub: "AI reads manager chains + cost centres + 12mo of approval history → drafts your approval flows.", icon: "workflow", status: "active", stat: "1 058 ready · 6 need review", time: "~15 min" },
    { id: "policy", num: "03", t: "Upload your travel policy", sub: "PDF in, structured rules out. You confirm what AI extracts. Edge cases get flagged.", icon: "file", status: "pending", stat: "Not started", time: "~10 min" },
    { id: "vendors", num: "04", t: "Negotiated rates & cards", sub: "Existing FlySafair / SAA / Marriott corporate codes — paste them in. Import corporate cards.", icon: "wallet", status: "pending", stat: "Optional · can do later" },
    { id: "golive", num: "05", t: "Go live", sub: "Send invite WhatsApps to all 1 758 employees. We won't enable until you approve.", icon: "bolt", status: "pending", stat: "Locked until 1-4 done" },
  ];

  return (
    <div style={{flex: 1, display: "flex", flexDirection: "column", overflow: "hidden"}}>
      <header style={{height: 52, padding: "0 24px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 12, background: "var(--bg)"}}>
        <span className="section-label">Setup</span>
        <span style={{fontSize: 13, fontWeight: 500, color: "var(--text-strong)"}}>Onboarding · Standard Bank</span>
        <Chip tone="brand" dot>Day 2 of 5</Chip>
        <div style={{flex: 1}}/>
        <button className="btn btn--ghost" style={{fontSize: 11}}><Icon name="info" size={11}/> Get help</button>
      </header>

      <div style={{flex: 1, overflowY: "auto"}}>
        <div style={{maxWidth: 880, margin: "0 auto", padding: "48px 32px"}}>
          <div style={{marginBottom: 36}}>
            <div className="section-label" style={{marginBottom: 10}}>Welcome · 1 758 employees · R 52m FY26 budget</div>
            <h1 className="serif" style={{margin: 0, fontSize: "clamp(32px, 5vw, 56px)", lineHeight: 1.05, fontWeight: 400, letterSpacing: "-0.025em", color: "var(--text-strong)"}}>
              You&apos;ll be live in <em style={{color: "var(--brand)"}}>5 days</em>, not 5 months.
            </h1>
            <p style={{maxWidth: 600, marginTop: 14, fontSize: 14, lineHeight: 1.6, color: "var(--text-2)"}}>
              We don&apos;t configure your org — your HRIS already did. We import what you have, let AI draft the rest, and you spend a couple of hours <strong>reviewing</strong>, not building.
            </p>
          </div>

          <div style={{padding: 16, marginBottom: 28, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap"}}>
            <div style={{flex: 1, minWidth: 200}}>
              <div style={{display: "flex", justifyContent: "space-between", marginBottom: 6}}>
                <span style={{fontSize: 12, color: "var(--text-2)"}}>1 of 5 complete · est. 33 min remaining</span>
                <span className="mono" style={{fontSize: 11, color: "var(--text-3)"}}>20%</span>
              </div>
              <div style={{height: 6, background: "var(--surface-2)", borderRadius: 3, overflow: "hidden"}}>
                <div style={{width: "20%", height: "100%", background: "var(--brand)"}}/>
              </div>
            </div>
            <button className="btn btn--secondary" style={{fontSize: 11}}><Icon name="play" size={11}/> Pause</button>
          </div>

          <div style={{display: "flex", flexDirection: "column", gap: 12}}>
            {steps.map(s => (
              <button
                key={s.id}
                onClick={() => s.status !== "pending" && onNav && onNav(`onb-${s.id}`)}
                disabled={s.status === "pending"}
                style={{
                  textAlign: "left",
                  padding: 18,
                  background: s.status === "active" ? "var(--brand-tint)" : "var(--surface)",
                  border: `1px solid ${s.status === "active" ? "var(--brand-border)" : "var(--border)"}`,
                  borderRadius: 12,
                  cursor: s.status !== "pending" ? "pointer" : "not-allowed",
                  opacity: s.status === "pending" ? 0.6 : 1,
                  display: "grid", gridTemplateColumns: "60px 1fr auto", gap: 16, alignItems: "center",
                  fontFamily: "inherit",
                }}
              >
                <div style={{
                  width: 40, height: 40, borderRadius: 10,
                  background: s.status === "done" ? "var(--savanna-tint)" : s.status === "active" ? "var(--brand)" : "var(--surface-2)",
                  color: s.status === "done" ? "var(--savanna)" : s.status === "active" ? "var(--bg)" : "var(--text-3)",
                  display: "grid", placeItems: "center",
                  border: `1px solid ${s.status === "done" ? "var(--savanna)" : s.status === "active" ? "var(--brand)" : "var(--border)"}`,
                }}>
                  {s.status === "done" ? <Icon name="check" size={16}/> : <Icon name={s.icon} size={16}/>}
                </div>
                <div style={{minWidth: 0}}>
                  <div style={{display: "flex", alignItems: "center", gap: 8, marginBottom: 4}}>
                    <span className="mono" style={{fontSize: 11, color: "var(--text-3)", letterSpacing: "0.06em", fontWeight: 600}}>{s.num}</span>
                    <span style={{fontSize: 15, fontWeight: 500, color: "var(--text-strong)"}}>{s.t}</span>
                    {s.status === "active" && <Chip tone="brand" dot>In progress</Chip>}
                    {s.status === "done" && <Chip tone="savanna" dot>Done</Chip>}
                  </div>
                  <div style={{fontSize: 12, color: "var(--text-3)", lineHeight: 1.5}}>{s.sub}</div>
                </div>
                <div style={{textAlign: "right"}}>
                  <div style={{fontSize: 11, color: "var(--text-3)", fontFamily: "var(--font-mono)"}}>{s.stat}</div>
                  {s.time && <div style={{fontSize: 10, color: "var(--text-mute)", fontFamily: "var(--font-mono)", marginTop: 2}}>{s.time}</div>}
                </div>
              </button>
            ))}
          </div>

          <div style={{marginTop: 32, padding: 18, background: "var(--surface-2)", border: "1px dashed var(--border-strong)", borderRadius: 12, display: "flex", gap: 14, alignItems: "flex-start"}}>
            <Icon name="info" size={14} color="var(--text-3)" style={{marginTop: 2}}/>
            <div style={{flex: 1, fontSize: 12, color: "var(--text-2)", lineHeight: 1.6}}>
              <strong style={{color: "var(--text-strong)"}}>Nothing is live until you press &quot;Go live.&quot;</strong> You can pause anywhere, hand off to a colleague, or run all of this in a sandbox first. Your HRIS data stays in our SA region (Cape Town · POPIA compliant).
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

