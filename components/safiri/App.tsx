"use client";

import { useEffect, useState } from "react";
import { ThemeProvider } from "./atoms";
import { Shell } from "./shell";
import { DemoProvider } from "./demo-context";
import { AuthProvider, useAuth } from "./auth-context";
import { AdminUsersPage } from "./admin-users";
import { AdminPolicyPage } from "./admin-policy";
import { PageHeader } from "./page-chrome";
import { Icon } from "./atoms";
import { Blueprint } from "./blueprint";
import { AIHub } from "./hub";
import { LiveTripStage } from "./live-trip-stage";
import { LiveApprovalsQueue } from "./live-approvals";
import { LiveMyTrips } from "./live-my-trips";
import { LiveFinanceDashboard } from "./live-finance";
import { ApprovalFlowsView, BudgetConfigView, RolesView } from "./settings";
import { OnboardingWizard, PeopleImport } from "./onboarding";
import { OrgInference, PolicyImporter } from "./onboarding-2";
import { Placeholder } from "./placeholder";

const Inner = () => {
  const [nav, setNav] = useState("hub");
  const [openTripId, setOpenTripId] = useState<string | null>(null);
  const [onbStage, setOnbStage] = useState("wizard");
  const { sessionRequired, user } = useAuth();
  const isAdmin = sessionRequired && user?.role === "admin";

  useEffect(() => {
    const syncLocation = () => {
      const hash = window.location.hash.slice(1);
      if (hash.startsWith("trip/")) {
        setOpenTripId(decodeURIComponent(hash.slice(5)));
        setNav("trip-stage");
      } else {
        setOpenTripId(null);
        setNav(hash || "hub");
      }
    };
    syncLocation();
    window.addEventListener("hashchange", syncLocation);
    return () => window.removeEventListener("hashchange", syncLocation);
  }, []);

  const openLiveTrip = (tripId: string) => {
    window.location.hash = `trip/${encodeURIComponent(tripId)}`;
    setOpenTripId(tripId);
    setNav("trip-stage");
  };

  const navigate = (id: string) => {
    window.location.hash = id;
    setOpenTripId(null);
    setNav(id);
  };

  const renderContent = () => {
    if (nav === "trip-stage" && openTripId) {
      return <LiveTripStage tripId={openTripId} onBack={() => navigate("hub")} onOpenTrip={openLiveTrip}/>;
    }
    if (nav.startsWith("admin-") && !isAdmin) return <AdminOnly/>;
    switch (nav) {
      case "admin-users":  return <AdminUsersPage onNavigate={navigate}/>;
      case "admin-policy": return <AdminPolicyPage/>;
      case "blueprint":    return <Blueprint/>;
      case "onboarding":
        if (onbStage === "people") return <PeopleImport onBack={() => setOnbStage("wizard")} onNext={() => setOnbStage("org")}/>;
        if (onbStage === "org") return <OrgInference onBack={() => setOnbStage("people")} onNext={() => setOnbStage("policy")}/>;
        if (onbStage === "policy") return <PolicyImporter onBack={() => setOnbStage("org")} onNext={() => setOnbStage("wizard")}/>;
        return <OnboardingWizard onNav={(id: string) => {
          if (id === "onb-people") setOnbStage("people");
          else if (id === "onb-org") setOnbStage("org");
          else if (id === "onb-policy") setOnbStage("policy");
        }}/>;
      case "hub":          return <AIHub tasks={[]} onOpenTrip={openLiveTrip}/>;
      case "tasks":        return <AIHub tasks={[]} onOpenTrip={openLiveTrip}/>;
      case "approvals":    return <LiveApprovalsQueue onOpenTrip={openLiveTrip}/>;
      case "trips":        return <LiveMyTrips onOpenTrip={openLiveTrip}/>;
      case "expenses":     return <LiveFinanceDashboard onOpenTrip={openLiveTrip}/>;
      case "approval-flows": return <ApprovalFlowsView/>;
      case "budget":       return <BudgetConfigView/>;
      case "roles":        return <RolesView/>;
      case "people":       return <Placeholder title="People & Teams" sub="Org tree, roles, travel profiles, BEE level, frequent flyer info."/>;
      case "policy":       return <Placeholder title="Travel Policy" sub="Rules per tier, per route, per cost centre. AI suggests rule changes from real spend data."/>;
      case "reports":      return <Placeholder title="Reports" sub="Spend, savings, carbon, BEE compliance. Auto-export to SARS / King IV format."/>;
      case "integrations": return <Placeholder title="Integrations" sub="Connect to your HRIS, accounting, calendar, and SARS eFiling."/>;
      default:             return <AIHub onOpenTrip={openLiveTrip}/>;
    }
  };

  return (
    <Shell active={nav === "trip-stage" ? "trips" : nav} onNavigate={navigate}>
      {renderContent()}
    </Shell>
  );
};

const AdminOnly = () => (
  <div className="page">
    <PageHeader section="Administration" title="Administration"/>
    <div className="page-scroll"><div className="page-content">
      <div className="access-note" data-testid="no-access">
        <Icon name="lock" size={14}/>
        <div><strong>Administrators only.</strong> Administration is available when sign-in is required and you are signed in as an administrator.</div>
      </div>
    </div></div>
  </div>
);

export const App = () => (
  <ThemeProvider>
    <AuthProvider>
      <DemoProvider><Inner/></DemoProvider>
    </AuthProvider>
  </ThemeProvider>
);
