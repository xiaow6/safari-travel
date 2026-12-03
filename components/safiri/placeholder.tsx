"use client";

import { Icon } from "./atoms";

export const Placeholder = ({ title, sub }: { title: string; sub: string }) => (
  <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
    <header
      style={{
        height: 52,
        padding: "0 24px",
        borderBottom: "1px solid var(--border)",
        display: "flex",
        alignItems: "center",
        gap: 12,
        background: "var(--bg)",
      }}
    >
      <span style={{ fontSize: 13, fontWeight: 500, color: "var(--text-strong)" }}>{title}</span>
    </header>
    <div style={{ flex: 1, display: "grid", placeItems: "center" }}>
      <div style={{ textAlign: "center", maxWidth: 420, padding: 32 }}>
        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: 12,
            margin: "0 auto 14px",
            background: "var(--brand-tint)",
            color: "var(--brand)",
            display: "grid",
            placeItems: "center",
          }}
        >
          <Icon name="sparkle" size={20} />
        </div>
        <div className="serif" style={{ fontSize: 22, color: "var(--text-strong)", lineHeight: 1.2, marginBottom: 8 }}>
          {title}
        </div>
        <div style={{ fontSize: 13, color: "var(--text-3)", lineHeight: 1.5 }}>{sub}</div>
      </div>
    </div>
  </div>
);
