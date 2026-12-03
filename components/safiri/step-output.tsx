// @ts-nocheck
"use client";

import { Chip, Icon } from "./atoms";

export const OutputCard = ({ kind, title, body, badges = [], rows = [], cta }) => {
  const kinds = {
    "policy-stamp": { icon: "shield", color: "var(--savanna)", bg: "var(--savanna-tint)" },
    "notification": { icon: "mail", color: "var(--indigo)", bg: "var(--indigo-tint)" },
    "audit-log": { icon: "file", color: "var(--text-2)", bg: "var(--surface-2)" },
    "confirmation": { icon: "check", color: "var(--savanna)", bg: "var(--savanna-tint)" },
    "tool-output": { icon: "tool", color: "var(--brand)", bg: "var(--brand-tint)" },
    "page-link": { icon: "file", color: "var(--brand)", bg: "var(--brand-tint)" },
  };
  const k = kinds[kind] || kinds["tool-output"];
  return (
    <div className="card" style={{padding: 18, borderLeft: `3px solid ${k.color}`}}>
      <div style={{display: "flex", alignItems: "center", gap: 10, marginBottom: badges.length ? 10 : 14}}>
        <div style={{
          width: 28, height: 28, borderRadius: 8,
          background: k.bg, color: k.color,
          display: "grid", placeItems: "center", flexShrink: 0,
        }}>
          <Icon name={k.icon} size={14}/>
        </div>
        <div style={{flex: 1, minWidth: 0}}>
          <div className="section-label">Output</div>
          <div style={{fontSize: 14, fontWeight: 500, color: "var(--text-strong)", marginTop: 2}}>{title}</div>
        </div>
        {cta && <button className="btn btn--secondary" style={{fontSize: 11}}>{cta} →</button>}
      </div>
      {badges.length > 0 && (
        <div style={{display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 12}}>
          {badges.map((b, i) => <Chip key={i} tone={b.tone}>{b.l}</Chip>)}
        </div>
      )}
      {body && <div style={{fontSize: 12, color: "var(--text-2)", lineHeight: 1.6, marginBottom: rows.length ? 12 : 0}}>{body}</div>}
      {rows.length > 0 && (
        <div style={{display: "flex", flexDirection: "column", gap: 6, paddingTop: 12, borderTop: "1px solid var(--border)"}}>
          {rows.map((r, i) => (
            <div key={i} style={{display: "flex", alignItems: "center", gap: 10, fontSize: 12}}>
              {r.icon && <Icon name={r.icon} size={12} color="var(--text-3)"/>}
              <span style={{color: "var(--text-2)", flex: 1}}>{r.l}</span>
              <span className="mono" style={{color: "var(--text-strong)"}}>{r.v}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const PageLink = ({ pageTitle, pageSub, pageIcon = "file", navTo, onAdvance, advanceLabel = "Continue" }) => (
  <div style={{padding: "20px 28px 40px", maxWidth: 900, margin: "0 auto"}}>
    <div style={{
      padding: 24,
      background: "var(--surface)",
      border: "1px solid var(--border)",
      borderRadius: 14,
      display: "flex", gap: 18, alignItems: "center",
    }}>
      <div style={{
        width: 56, height: 56, borderRadius: 12,
        background: "var(--brand-tint)", color: "var(--brand)",
        display: "grid", placeItems: "center", flexShrink: 0,
      }}>
        <Icon name={pageIcon} size={24}/>
      </div>
      <div style={{flex: 1, minWidth: 0}}>
        <div className="section-label" style={{marginBottom: 4}}>Page opened for you</div>
        <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)"}}>{pageTitle}</div>
        <div style={{fontSize: 12, color: "var(--text-3)", marginTop: 4, lineHeight: 1.5}}>{pageSub}</div>
      </div>
      {navTo && <button className="btn btn--secondary" style={{fontSize: 12}}>Jump to page <Icon name="arrow" size={11}/></button>}
    </div>
    {onAdvance && (
      <div style={{marginTop: 18, display: "flex", justifyContent: "flex-end"}}>
        <button className="btn btn--primary" onClick={onAdvance}>
          {advanceLabel} <Icon name="arrow" size={12}/>
        </button>
      </div>
    )}
  </div>
);

export const AutoApproveStamp = ({ onAdvance }) => (
  <div style={{padding: "20px 28px 40px", maxWidth: 900, margin: "0 auto"}}>
    <OutputCard
      kind="policy-stamp"
      title="Auto-approved by Safiri · policy 2.4"
      body="No human approval needed. This decision is auditable: rule R02-domestic-self-cap matched (≤ R 12 000 + within policy + Tier 2). Logged 2026-05-14 11:08:14."
      badges={[
        { tone: "savanna", l: "Rule R02-domestic-self-cap" },
        { tone: undefined, l: "Tier 2 self-approval" },
        { tone: undefined, l: "Logged in Audit Ledger" },
      ]}
    />
    {onAdvance && (
      <div style={{marginTop: 18, display: "flex", justifyContent: "flex-end"}}>
        <button className="btn btn--primary" onClick={onAdvance}>
          Continue <Icon name="arrow" size={12}/>
        </button>
      </div>
    )}
  </div>
);

export const NotifyOutput = ({ onAdvance, channels = ["WhatsApp", "Email", "Calendar"], to = "you" }) => (
  <div style={{padding: "20px 28px 40px", maxWidth: 900, margin: "0 auto"}}>
    <OutputCard
      kind="notification"
      title={`Notifications sent to ${to}`}
      badges={channels.map(c => ({ tone: "savanna", l: c }))}
      body="Delivered via all configured channels. Read receipts will appear here as they come in."
    />
    {onAdvance && (
      <div style={{marginTop: 18, display: "flex", justifyContent: "flex-end"}}>
        <button className="btn btn--primary" onClick={onAdvance}>
          Continue <Icon name="arrow" size={12}/>
        </button>
      </div>
    )}
  </div>
);

export const RoutingCard = ({ onAdvance, to, why, eta, threshold }) => (
  <div style={{padding: "20px 28px 40px", maxWidth: 900, margin: "0 auto"}}>
    <div className="card" style={{padding: 20}}>
      <div className="section-label" style={{marginBottom: 10}}>Routing decision</div>
      <div style={{fontSize: 18, fontWeight: 500, color: "var(--text-strong)", marginBottom: 6}}>
        → Routed to {to}
      </div>
      <div style={{fontSize: 12, color: "var(--text-3)", lineHeight: 1.55, marginBottom: 14}}>{why}</div>
      <div style={{display: "flex", gap: 8, flexWrap: "wrap"}}>
        <Chip tone="amber" dot>Awaiting · ETA {eta}</Chip>
        <Chip>{threshold}</Chip>
        <Chip>Approval Flow v3.1</Chip>
      </div>
    </div>
    {onAdvance && (
      <div style={{marginTop: 18, display: "flex", justifyContent: "flex-end"}}>
        <button className="btn btn--secondary" onClick={onAdvance}>
          See approval page <Icon name="arrow" size={12}/>
        </button>
      </div>
    )}
  </div>
);

export const makePageLink = (pageTitle, pageSub, pageIcon, advanceLabel) =>
  ({ onAdvance }) => (
    <PageLink
      pageTitle={pageTitle}
      pageSub={pageSub}
      pageIcon={pageIcon}
      onAdvance={onAdvance}
      advanceLabel={advanceLabel}
    />
  );
