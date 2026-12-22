"use client";

import { FeedbackButton, maySeeTravelling } from "./ops-pages";
import { mayUseTravelDesk } from "./travel-desk";
import { useEffect, useState, type ReactNode } from "react";
import { Avatar, Icon, Logo, ThemeToggle, useTheme } from "./atoms";
import { useDemoConfig } from "./demo-context";
import { orgInitials, roleLabel, useAuth } from "./auth-context";

type NavItem = { id: string; icon: string; label: string };
type NavHeading = { heading: string };
type NavGroup = { label: string | null; items: Array<NavItem | NavHeading> };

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
  const { sessionRequired, user, me, signOut } = useAuth();
  const org = me.organization;
  // Design reference pages are for administrators in a signed-in workspace (D3); the demo keeps them.
  const mayReference = !sessionRequired || user?.role === "admin";
  const displayName = sessionRequired && user ? `${user.firstName} ${user.lastName}` : "Sipho van Rooyen";
  const displayRole = sessionRequired && user ? [roleLabel(user.role), user.department].filter(Boolean).join(" · ") : "Director · Risk";
  const [showReference, setShowReference] = useState(false);

  const groups: NavGroup[] = [
    {
      label: null,
      items: [
        ...(sessionRequired ? [{ id: "home", icon: "home", label: "Home" }] : []),
        { id: "hub", icon: "sparkle", label: "AI Hub" },
      ],
    },
    {
      label: "Work",
      items: [
        { id: "trips", icon: "plane", label: "My Trips" },
        { id: "approvals", icon: "shield", label: "Approvals" },
        ...(sessionRequired && mayUseTravelDesk(user) ? [{ id: "travel-desk", icon: "luggage", label: "Travel desk" }] : []),
        ...(sessionRequired && maySeeTravelling(user) ? [{ id: "travelling", icon: "globe", label: "Who is travelling" }] : []),
        { id: "expenses", icon: "receipt", label: "Expenses" },
        ...(!sessionRequired || user?.role === "finance" || user?.role === "admin" ? [{ id: "expense-review", icon: "flag", label: "Expense review" }] : []),
        // Administrators find Reports under Administration; finance and the demo here.
        ...(!sessionRequired || user?.role === "finance" ? [{ id: "reports", icon: "chart", label: "Reports" }] : []),
      ],
    },
    ...(sessionRequired && user?.role === "admin" ? [{
      label: "Administration",
      items: [
        { heading: "People" },
        { id: "admin-users", icon: "users", label: "Users" },
        { id: "admin-organisation", icon: "building", label: "Organisation" },
        { heading: "Policy" },
        { id: "admin-policy", icon: "workflow", label: "Approval policy" },
        { id: "admin-hotel-caps", icon: "hotel", label: "Hotel caps" },
        { id: "admin-destinations", icon: "globe", label: "Destinations" },
        { id: "admin-expense-rules", icon: "sliders", label: "Expense rules" },
        { heading: "Finance" },
        { id: "admin-cost-centres", icon: "wallet", label: "Cost centres" },
        { id: "admin-fx-rates", icon: "trending", label: "Exchange rates" },
        { id: "reports", icon: "chart", label: "Reports" },
        { heading: "System" },
        { id: "admin-readiness", icon: "check", label: "Pilot readiness" },
        { id: "admin-notifications", icon: "mail", label: "Notifications" },
        { id: "admin-audit", icon: "list", label: "Audit trail" },
        { id: "admin-feedback", icon: "mail", label: "Feedback" },
      ],
    }] : []),
    ...(showReference && mayReference ? [{
      label: "Design reference · preview only",
      items: [
        { id: "blueprint", icon: "layers", label: "Product blueprint" },
        { id: "onboarding", icon: "bolt", label: "Onboarding" },
        { id: "budget", icon: "wallet", label: "Budget" },
      ],
    }] : []),
  ];

  // V3 safety net: the document never scrolls under the shell. If anything
  // still moves it (an engine that scrolls a clipped viewport), put it back.
  useEffect(() => {
    const reset = () => {
      const root = document.scrollingElement;
      if (root && (root.scrollTop !== 0 || root.scrollLeft !== 0)) root.scrollTo(0, 0);
    };
    reset();
    window.addEventListener("scroll", reset, { passive: true });
    return () => window.removeEventListener("scroll", reset);
  }, []);

  return (
    <div className="safiri-shell">
      <aside className="shell-sidebar" aria-label="Main navigation">
        <div className="shell-logo">
          <Logo size={22} />
        </div>

        {(org || !sessionRequired) && (
          <div className="shell-workspace" data-testid="workspace-org">
            <div className="shell-workspace-mark" aria-hidden="true">{org ? orgInitials(org.name) : "D"}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* The short name is "used where space is short, such as the sidebar" (Organisation page); the full name stays in the tooltip. */}
              <div className="shell-workspace-name" title={org?.name ?? "Demo workspace"}>{org ? (org.shortName || org.name) : "Demo workspace"}</div>
              <div className="shell-workspace-sub">{org ? (/sample/i.test(org.name) ? "Sample data" : "Workspace") : "Example data"}</div>
            </div>
          </div>
        )}

        <nav className="shell-nav">
          {groups.map((g, gi) => (
            <div key={gi} className="shell-nav-group">
              {g.label && (
                <div className="section-label shell-nav-label">{g.label}</div>
              )}
              <div className="shell-nav-items">
                {g.items.map((it) => "heading" in it ? (
                  <div key={`h-${it.heading}`} className="shell-nav-subheading">{it.heading}</div>
                ) : (
                  <button
                    key={it.id}
                    type="button"
                    className={"nav-item" + (active === it.id ? " is-active" : "")}
                    aria-current={active === it.id ? "page" : undefined}
                    onClick={() => onNavigate(it.id)}
                  >
                    <Icon name={it.icon} size={15} />
                    <span style={{ flex: 1 }}>{it.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          {mayReference && (
            <button type="button" className="btn btn--ghost shell-reference-toggle" onClick={() => setShowReference(!showReference)} aria-expanded={showReference}>
              <Icon name="layers" size={13}/> {showReference ? "Hide product reference" : "Product reference"}
            </button>
          )}
        </nav>

        {sessionRequired ? (
          <div className="simulation-notice">
            Inventory, bookings and payments are simulated. No tickets are issued.
          </div>
        ) : (
          <div className="demo-notice">
            <strong>{mode === "live" ? "Live AI · demo workspace" : "Scripted demo"}</strong>
            {mode === "demo" ? "Fixed responses. No model calls. Inventory and payments are simulated. " : "Inventory and payments are simulated. "}No tickets are issued.
          </div>
        )}

        <FeedbackButton/>
        <div className="shell-user">
          <Avatar name={displayName} size={28} />
          <div className="shell-user-name" data-testid="signed-in-user">
            <div title={displayName}>{displayName}</div>
            <div title={displayRole}>{displayRole}</div>
          </div>
          <div className="shell-user-actions">
          <button type="button" className={`btn btn--ghost btn--icon${active === "profile" ? " is-active" : ""}`} onClick={() => onNavigate("profile")} title="My profile" aria-label="My profile" aria-current={active === "profile" ? "page" : undefined}>
            <Icon name="user" size={15} />
          </button>
          <ThemeToggle />
          {sessionRequired && (
            <button type="button" className="btn btn--ghost btn--icon" onClick={() => void signOut()} title="Sign out" aria-label="Sign out">
              <Icon name="logout" size={15} />
            </button>
          )}
          </div>
        </div>
      </aside>

      <main className="shell-main">
        {children}
      </main>
    </div>
  );
};
