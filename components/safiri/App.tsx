"use client";

import { AdminFeedbackPage, AdminReadinessPage, WhoIsTravellingPage, maySeeTravelling } from "./ops-pages";
import { TravelDeskPage, mayUseTravelDesk } from "./travel-desk";
import { AdminAuditPage, AdminCostCentresPage, AdminFxRatesPage, AdminOrganisationPage } from "./admin-org";
import { useEffect, useState } from "react";
import { ThemeProvider } from "./atoms";
import { Shell } from "./shell";
import { DemoProvider } from "./demo-context";
import { AuthProvider, useAuth } from "./auth-context";
import { AdminUsersPage } from "./admin-users";
import { AdminPolicyPage } from "./admin-policy";
import { RoleHome } from "./role-home";
import { ExpenseReviewPage } from "./expense-review";
import { AdminNotificationsPage } from "./admin-notifications";
import { AdminExpenseRulesPage } from "./admin-expense-rules";
import { AdminHotelCapsPage } from "./admin-hotel-caps";
import { AdminDestinationsPage } from "./admin-destinations";
import { MyProfilePage } from "./my-profile";
import { ReportsPage } from "./reports";
import { PageHeader } from "./page-chrome";
import { Icon } from "./atoms";
import { Blueprint } from "./blueprint";
import { AIHub } from "./hub";
import { LiveTripStage } from "./live-trip-stage";
import { LiveApprovalsQueue } from "./live-approvals";
import { LiveMyTrips } from "./live-my-trips";
import { LiveFinanceDashboard } from "./live-finance";
import { BudgetConfigView } from "./settings";
import { OnboardingWizard } from "./onboarding";
import { OrgInference, PolicyImporter } from "./onboarding-2";
import { Placeholder } from "./placeholder";
import { requestRefresh } from "./live-refresh";

const Inner = () => {
  const [nav, setNav] = useState("");
  const [openTripId, setOpenTripId] = useState<string | null>(null);
  const [onbStage, setOnbStage] = useState("wizard");
  // The page a trip was opened from: its Back arrow returns there and the sidebar keeps that entry lit.
  const [tripFrom, setTripFrom] = useState<string | null>(() => {
    try { return typeof window === "undefined" ? null : window.sessionStorage.getItem("safiri.tripFrom"); } catch { return null; }
  });
  const rememberFrom = (from: string) => {
    setTripFrom(from);
    try { window.sessionStorage.setItem("safiri.tripFrom", from); } catch { /* private mode: in memory only */ }
  };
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
        setNav(hash);
      }
    };
    syncLocation();
    window.addEventListener("hashchange", syncLocation);
    return () => window.removeEventListener("hashchange", syncLocation);
  }, []);

  const openLiveTrip = (tripId: string) => {
    // From a list page remember it; from another trip (a claim opened from its booking) keep the first one.
    const current = nav || (sessionRequired ? "home" : "hub");
    if (current !== "trip-stage") rememberFrom(current);
    window.location.hash = `trip/${encodeURIComponent(tripId)}`;
    setOpenTripId(tripId);
    setNav("trip-stage");
  };

  const navigate = (id: string) => {
    // Clicking the page you are on reloads its data (lists change as others act).
    if (id === (nav || (sessionRequired ? "home" : "hub"))) { requestRefresh(); return; }
    window.location.hash = id;
    setOpenTripId(null);
    setNav(id);
  };

  // Signed-in people land on their Home; the demo keeps the AI Hub.
  const page = nav || (sessionRequired ? "home" : "hub");
  // Opened from an address with no history: the person's own list.
  const backTarget = tripFrom && tripFrom !== "trip-stage" ? tripFrom : "trips";

  const renderContent = () => {
    const nav = page;
    if (nav === "trip-stage" && openTripId) {
      return <LiveTripStage tripId={openTripId} onBack={() => navigate(backTarget)} backLabel={BACK_LABEL[backTarget] ?? "Back"} onOpenTrip={openLiveTrip}/>;
    }
    if (nav.startsWith("admin-") && !isAdmin) return <AdminOnly/>;
    switch (nav) {
      case "home":         return sessionRequired ? <RoleHome onNavigate={navigate} onOpenTrip={openLiveTrip}/> : <AIHub onOpenTrip={openLiveTrip}/>;
      case "admin-users":  return <AdminUsersPage onNavigate={navigate}/>;
      case "admin-policy": return <AdminPolicyPage/>;
      case "admin-notifications": return <AdminNotificationsPage onOpenTrip={openLiveTrip}/>;
      case "admin-expense-rules": return <AdminExpenseRulesPage/>;
      case "admin-hotel-caps": return <AdminHotelCapsPage/>;
      case "admin-destinations": return <AdminDestinationsPage/>;
      case "admin-organisation": return <AdminOrganisationPage/>;
      case "admin-cost-centres": return <AdminCostCentresPage/>;
      case "admin-fx-rates": return <AdminFxRatesPage/>;
      case "admin-audit": return <AdminAuditPage onOpenTrip={openLiveTrip}/>;
      case "admin-feedback": return <AdminFeedbackPage onOpenTrip={openLiveTrip}/>;
      case "admin-readiness": return <AdminReadinessPage onNavigate={navigate}/>;
      case "travelling":   return sessionRequired && maySeeTravelling(user) ? <WhoIsTravellingPage onOpenTrip={openLiveTrip}/> : <DeskOnly title="Who is travelling" text="Administrators, finance, the travel desk and managers see who is away."/>;
      case "expense-review": return <ExpenseReviewPage onOpenTrip={openLiveTrip}/>;
      case "travel-desk":  return sessionRequired && mayUseTravelDesk(user) ? <TravelDeskPage onOpenTrip={openLiveTrip}/> : <DeskOnly/>;
      case "profile":      return <MyProfilePage/>;
      case "blueprint":    return <Blueprint/>;
      case "onboarding":
        if (onbStage === "org") return <OrgInference onBack={() => setOnbStage("wizard")} onNext={() => setOnbStage("policy")}/>;
        if (onbStage === "policy") return <PolicyImporter onBack={() => setOnbStage("org")} onNext={() => setOnbStage("wizard")}/>;
        return <OnboardingWizard onNav={(id: string) => {
          if (id === "onb-org") setOnbStage("org");
          else if (id === "onb-policy") setOnbStage("policy");
        }}/>;
      case "hub":          return <AIHub tasks={[]} onOpenTrip={openLiveTrip}/>;
      case "tasks":        return <AIHub tasks={[]} onOpenTrip={openLiveTrip}/>;
      case "approvals":    return <LiveApprovalsQueue onOpenTrip={openLiveTrip} onNavigate={navigate}/>;
      case "trips":        return <LiveMyTrips onOpenTrip={openLiveTrip} onNavigate={navigate}/>;
      case "expenses":     return <LiveFinanceDashboard onOpenTrip={openLiveTrip} onNavigate={navigate}/>;
      case "budget":       return <BudgetConfigView/>;
      case "policy":       return <Placeholder title="Travel Policy" sub="Rules per tier, per route, per cost centre. AI suggests rule changes from real spend data."/>;
      case "reports":      return <ReportsPage/>;
      case "integrations": return <Placeholder title="Integrations" sub="Connect to your HRIS, accounting, calendar, and SARS eFiling."/>;
      default:             return <AIHub onOpenTrip={openLiveTrip}/>;
    }
  };

  return (
    <Shell active={page === "trip-stage" ? backTarget : page} onNavigate={navigate}>
      {renderContent()}
    </Shell>
  );
};

const BACK_LABEL: Record<string, string> = {
  "travel-desk": "Back to Travel desk", travelling: "Back to Who is travelling", "admin-feedback": "Back to Feedback",
  "admin-audit": "Back to Audit trail",
  home: "Back to Home", hub: "Back to AI Hub", trips: "Back to My Trips", approvals: "Back to Approvals",
  expenses: "Back to Expenses", "expense-review": "Back to Expense review", "admin-notifications": "Back to Notifications", reports: "Back to Reports",
};

const DeskOnly = ({ title = "Travel desk", text = "Only the travel desk and administrators issue tickets. An administrator can give you the travel desk permission on the Users page." }: { title?: string; text?: string }) => (
  <div className="page"><div className="page-scroll"><div className="page-content">
    <div className="card" style={{ padding: 24 }} data-testid="no-access">
      <h1 className="admin-panel-title">{title}</h1>
      <p className="admin-muted">{text}</p>
    </div>
  </div></div></div>
);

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
