"use client";

import { useState, type ReactNode } from "react";
import { Avatar, Icon, Logo, ThemeToggle, useTheme } from "./atoms";
import { useDemoConfig } from "./demo-context";

type NavItem = {
  id: string;
  icon: string;
  label: string;
  sub?: string;
  badge?: string;
};
type NavGroup = { label: string | null; items: NavItem[] };

export const Shell = ({
  children,
  active,
  onNavigate,
}: {
  children: ReactNode;
  active: string;
  onNavigate: (id: string) => void;
}) => {
  useTheme(); // ensure mounted with theme
  const { mode } = useDemoConfig();
  const [showReference, setShowReference] = useState(false);

  const groups: NavGroup[] = [
    {
      label: null,
      items: [
        { id: "hub", icon: "sparkle", label: "AI Hub" },
      ],
    },
    {
      label: "Work",
      items: [
        { id: "trips", icon: "plane", label: "My Trips" },
        { id: "approvals", icon: "shield", label: "Approvals" },
        { id: "expenses", icon: "receipt", label: "Expenses" },
      ],
    },
    ...(showReference ? [{
      label: "Design reference · preview only",
      items: [
        { id: "blueprint", icon: "layers", label: "Product blueprint" },
        { id: "onboarding", icon: "bolt", label: "Onboarding" },
        { id: "budget", icon: "wallet", label: "Budget" },
        { id: "approval-flows", icon: "workflow", label: "Approval Flows" },
        { id: "roles", icon: "lock", label: "Roles & Permissions" },
      ],
    }] : []),
  ];

  return (
    <div
      className="safiri-shell"
      style={{
        display: "grid",
        height: "100vh",
        background: "var(--bg)",
      }}
    >
      {/* Sidebar */}
      <aside
        style={{
          background: "var(--surface)",
          borderRight: "1px solid var(--border)",
          padding: "14px 12px",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div style={{ padding: "4px 8px 14px" }}>
          <Logo size={22} />
        </div>

        {/* Workspace switcher */}
        <div
          style={{
            margin: "0 4px 14px",
            padding: "8px 10px",
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            borderRadius: 10,
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <div
            style={{
              width: 26,
              height: 26,
              borderRadius: 6,
              background: "linear-gradient(135deg, #1E3A8A, #1E40AF)",
              display: "grid",
              placeItems: "center",
              color: "#fff",
              fontWeight: 700,
              fontSize: 11,
              flexShrink: 0,
            }}
          >
            SB
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 12,
                fontWeight: 500,
                color: "var(--text-strong)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              Standard Bank Group
            </div>
            <div
              style={{
                fontSize: 10,
                color: "var(--text-3)",
                textTransform: "uppercase",
                letterSpacing: "0.06em",
              }}
            >
              Example workspace
            </div>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: "auto", paddingRight: 2 }}>
          {groups.map((g, gi) => (
            <div key={gi} style={{ marginBottom: 14 }}>
              {g.label && (
                <div className="section-label" style={{ padding: "4px 10px 6px" }}>
                  {g.label}
                </div>
              )}
              <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                {g.items.map((it) => (
                  <button
                    key={it.id}
                    className={"nav-item" + (active === it.id ? " is-active" : "")}
                    aria-current={active === it.id ? "page" : undefined}
                    onClick={() => onNavigate(it.id)}
                  >
                    <Icon name={it.icon} size={15} />
                    <span style={{ flex: 1 }}>{it.label}</span>
                    {it.badge && (
                      <span
                        style={{
                          background: "var(--brand)",
                          color: "var(--bg)",
                          fontSize: 10,
                          padding: "1px 6px",
                          borderRadius: 999,
                          fontWeight: 600,
                        }}
                      >
                        {it.badge}
                      </span>
                    )}
                    {it.sub && (
                      <span
                        style={{
                          fontSize: 10,
                          color: "var(--text-3)",
                          fontFamily: "var(--font-mono)",
                        }}
                      >
                        {it.sub}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <button className="btn btn--ghost" style={{fontSize: 11, marginTop: 8, width: "100%"}} onClick={() => setShowReference(!showReference)} aria-expanded={showReference}>
            <Icon name="layers" size={13}/> {showReference ? "Hide product reference" : "Product reference"}
          </button>
        </div>

        <div className="demo-notice" style={{padding: "12px 10px", margin: "8px 0", border: "1px solid var(--brand-border)", borderRadius: 10, background: "var(--brand-tint)", fontSize: 11, lineHeight: 1.6, color: "var(--text-3)"}}>
          <strong style={{display: "block", color: "var(--brand)"}}>{mode === "live" ? "Live AI · demo workspace" : "Scripted demo"}</strong>
          {mode === "demo" ? "Fixed responses. No model calls. Inventory and payments are simulated. " : "Inventory and payments are simulated. "}No tickets are issued.
        </div>

        <div
          style={{
            marginTop: 8,
            padding: "8px 6px 4px",
            borderTop: "1px solid var(--border)",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Avatar name="Sipho van Rooyen" size={28} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 500, color: "var(--text-strong)" }}>
              Sipho van Rooyen
            </div>
            <div style={{ fontSize: 10, color: "var(--text-3)" }}>Director · Risk</div>
          </div>
          <ThemeToggle />
        </div>
      </aside>

      <main
        style={{
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {children}
      </main>
    </div>
  );
};
