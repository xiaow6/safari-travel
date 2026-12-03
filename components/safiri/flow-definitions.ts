// Local, deterministic examples for the approval-flow configuration preview.
// These definitions do not change the booking pipeline's approval policy.
export type FlowNode = {
  id: string;
  label: string;
  icon: string;
  tone?: "brand" | "savanna" | "rose" | "indigo";
  sub: string;
  x: number;
  y: number;
  details: [string, string][];
  reviewer?: string;
  sla?: string;
};
type FlowEdge = { from: string; to: string; d: string; label?: string; x?: number; y?: number };
export type FlowExample = { id: string; label: string; summary: string; path: string[] };
export type ApprovalFlow = {
  id: string;
  name: string;
  title: string;
  scope: string;
  description: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  examples: FlowExample[];
};

export const APPROVAL_FLOWS: ApprovalFlow[] = [
  {
    id: "group", name: "Group / batch", title: "Group / batch trips", scope: "≥ 3 travellers · amount-based",
    description: "Route team travel by total cost. Larger bookings need an additional finance sign-off.",
    nodes: [
      { id: "submit", label: "Trip submitted", icon: "plus", sub: "trigger · 3+ travellers", x: 270, y: 0, details: [["Trigger", "A group travel request is submitted"], ["Applies to", "3 or more travellers"]] },
      { id: "check", label: "Safiri compliance check", icon: "bot", tone: "brand", sub: "automatic · policy & budget", x: 270, y: 112, details: [["Checks", "Traveller eligibility, policy and budget"], ["On pass", "Route by total amount"], ["On failure", "Decline and notify the organiser"]] },
      { id: "decline", label: "Decline & notify", icon: "x", tone: "rose", sub: "terminal · no booking", x: 530, y: 112, details: [["Trigger", "Policy check fails or a reviewer declines"], ["Outcome", "Request closed; no booking or payment"]] },
      { id: "route", label: "Route by amount", icon: "filter", tone: "indigo", sub: "branch · total trip cost", x: 270, y: 224, details: [["Up to R 12,000", "Automatically approve"], ["R 12,001–35,000", "Direct manager"], ["Above R 35,000", "Direct manager, then department head + finance"]] },
      { id: "auto", label: "Auto-approve & book", icon: "check", tone: "savanna", sub: "≤ R 12,000 · terminal", x: 10, y: 358, details: [["Trigger", "Policy passed and total ≤ R 12,000"], ["Outcome", "Simulated booking confirmed"]] },
      { id: "manager", label: "Direct manager", icon: "user", sub: "R 12,001–35,000", x: 270, y: 358, reviewer: "Direct manager", sla: "2h", details: [["Route to", "Lerato Tshabalala · direct manager"], ["On approval", "Approve and book"], ["On rejection", "Decline and notify"]] },
      { id: "manager-high", label: "Direct manager", icon: "user", sub: "Above R 35,000", x: 530, y: 358, reviewer: "Direct manager", sla: "2h", details: [["Route to", "Lerato Tshabalala · direct manager"], ["On approval", "Department head + finance"], ["On rejection", "Decline and notify"]] },
      { id: "book", label: "Approve & book", icon: "check", tone: "savanna", sub: "terminal · booking confirmed", x: 270, y: 470, details: [["Required", "Direct manager approval"], ["Outcome", "Simulated booking confirmed"]] },
      { id: "finance", label: "Dept head + Finance", icon: "building", tone: "indigo", sub: "additional sign-off", x: 530, y: 470, reviewer: "Finance", sla: "4h", details: [["Route to", "Department head and finance desk"], ["Required", "Direct manager approval"], ["On approval", "Approve and book"]] },
      { id: "book-high", label: "Approve & book", icon: "check", tone: "savanna", sub: "terminal · booking confirmed", x: 530, y: 582, details: [["Required", "Both approval stages completed"], ["Outcome", "Simulated booking confirmed"]] },
    ],
    edges: [
      { from: "submit", to: "check", d: "M380 68V112" },
      { from: "check", to: "decline", d: "M490 146H530", label: "FAIL", x: 510, y: 134 },
      { from: "check", to: "route", d: "M380 180V224", label: "PASS", x: 380, y: 202 },
      { from: "route", to: "auto", d: "M380 292V314H120V358", label: "≤ R 12,000", x: 120, y: 340 },
      { from: "route", to: "manager", d: "M380 292V358", label: "R 12k–35k", x: 380, y: 340 },
      { from: "route", to: "manager-high", d: "M380 292V314H640V358", label: "R 35k+", x: 640, y: 340 },
      { from: "manager", to: "book", d: "M380 426V470" },
      { from: "manager-high", to: "finance", d: "M640 426V470" },
      { from: "finance", to: "book-high", d: "M640 538V582" },
    ],
    examples: [
      { id: "standard", label: "Cape Town · R 29,860", summary: "5 travellers · economy · within policy", path: ["submit", "check", "route", "manager", "book"] },
      { id: "small", label: "Small group · R 9,800", summary: "3 travellers · economy · within policy", path: ["submit", "check", "route", "auto"] },
      { id: "large", label: "Large group · R 48,600", summary: "8 travellers · economy · within policy", path: ["submit", "check", "route", "manager-high", "finance", "book-high"] },
      { id: "blocked", label: "Policy failure · R 29,860", summary: "5 travellers · cost centre has insufficient budget", path: ["submit", "check", "decline"] },
    ],
  },
  {
    id: "exceptions", name: "Policy exceptions", title: "Policy exception approval", scope: "Out-of-policy · two approvals",
    description: "Business-class and over-policy requests need a business justification, then separate financial approval.",
    nodes: [
      { id: "submit", label: "Exception submitted", icon: "plus", sub: "trigger · out-of-policy request", x: 150, y: 0, details: [["Trigger", "Traveller requests a policy exception"], ["Required", "Trip details and business justification"]] },
      { id: "check", label: "Safiri policy review", icon: "bot", tone: "brand", sub: "flag exception · prepare context", x: 150, y: 112, details: [["Checks", "Cabin class, total cost and travel policy"], ["Example finding", "Business class requires an exception"], ["Route", "Department head, then CFO"]] },
      { id: "head", label: "Department head", icon: "user", sub: "01 · business justification", x: 150, y: 224, reviewer: "Department head", sla: "2h", details: [["Route to", "Lerato Tshabalala · department head"], ["Review", "Business need and exception rationale"], ["On approval", "Send to CFO; booking stays on hold"], ["On rejection", "Decline and notify traveller"]] },
      { id: "cfo", label: "CFO approval", icon: "wallet", tone: "indigo", sub: "02 · financial sign-off", x: 150, y: 336, reviewer: "CFO", sla: "4h", details: [["Route to", "Mandla Pieterse · CFO"], ["Required", "Department head has approved"], ["Review", "R 41,240 budget and policy exception"], ["On approval", "Release for booking"], ["On rejection", "Decline and notify traveller"]] },
      { id: "book", label: "Approve & book", icon: "plane", tone: "savanna", sub: "both approvals required", x: 150, y: 448, details: [["Required", "Department head AND CFO approval"], ["Action", "Simulate flight, hotel and payment confirmation"], ["Example", "JNB ⇄ LOS · SAA SA60 / SA61"]] },
      { id: "done", label: "Itinerary ready", icon: "check", tone: "savanna", sub: "terminal · traveller notified", x: 150, y: 560, details: [["Outcome", "Simulated itinerary ready for the traveller"], ["Includes", "Return flights, hotel and transfer"], ["Total", "R 41,240 · fixed demo quote"]] },
      { id: "decline", label: "Decline & notify", icon: "x", tone: "rose", sub: "terminal · no booking", x: 510, y: 336, details: [["Trigger", "Either reviewer declines"], ["Outcome", "Close request and notify traveller"], ["Booking / payment", "Not created"]] },
    ],
    edges: [
      { from: "submit", to: "check", d: "M260 68V112" },
      { from: "check", to: "head", d: "M260 180V224", label: "EXCEPTION FLAGGED", x: 260, y: 202 },
      { from: "head", to: "cfo", d: "M260 292V336", label: "APPROVED", x: 260, y: 314 },
      { from: "cfo", to: "book", d: "M260 404V448", label: "APPROVED", x: 260, y: 426 },
      { from: "book", to: "done", d: "M260 516V560" },
      { from: "head", to: "decline", d: "M370 258H444V370H510", label: "IF DECLINED", x: 444, y: 244 },
      { from: "cfo", to: "decline", d: "M370 370H510", label: "IF DECLINED", x: 444, y: 356 },
    ],
    examples: [
      { id: "lagos", label: "Lagos · R 41,240", summary: "1 traveller · business class · policy exception", path: ["submit", "check", "head", "cfo", "book", "done"] },
    ],
  },
];
