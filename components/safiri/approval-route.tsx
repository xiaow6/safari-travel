"use client";

import type { Trip } from "@/lib/db/schema";
import { currentReviewer, workflowLabel } from "@/lib/travel/workflow-display";
import { Chip, Icon } from "./atoms";
import { useAuth } from "./auth-context";

export function ApprovalRoute({ trip }: { trip: Trip }) {
  const flow = trip.approvalWorkflow;
  if (!flow?.steps?.length || trip.pipeline === "expense") return null;
  const { sessionRequired, isCurrentUser } = useAuth();
  const reviewer = currentReviewer(trip);
  const cancelled = trip.stage === "cancelled";
  return <section className="approval-route" aria-label="Approval route" data-testid="approval-route">
    <div className="approval-route-heading"><span className="section-label">{workflowLabel(trip)}</span>
      <Chip>{flow.kind === "self" ? "No manager approval" : flow.kind === "dual" ? "Two separate decisions" : "One manager decision"}</Chip></div>
    <ol>
      {flow.steps.map((step) => {
        const decision = [...trip.approvals].reverse().find((item) =>
          (item.round ?? 1) === (flow.round ?? 1) && item.approverId === step.actorId &&
          (item.stepId === step.key || (step.key === "approve" && item.stepId === "stage-approve")));
        const active = !cancelled && step.key === trip.stage;
        const declined = decision?.decision === "decline";
        const complete = Boolean(decision) && !active;
        const state = active ? (isCurrentUser(step.actorId) ? "Your turn" : "Awaiting decision") : declined ? "Declined" : complete ? step.key === "policy-auto" ? "Passed" : step.key === "self-confirm" ? "Confirmed" : "Approved" : cancelled ? "Not reached" : "Waiting";
        return <li key={step.key} className={active ? "active" : declined ? "declined" : complete ? "complete" : ""}>
          <Icon name={declined ? "x" : complete ? "check" : active ? "user" : "clock"} size={14}/>
          <div><strong>{step.roleLabel}</strong><span>{step.actorName}</span>{complete && decision?.note && <p>{decision.note}</p>}</div>
          <span className="approval-route-state">{state}</span>
        </li>;
      })}
    </ol>
    {reviewer && !cancelled && !sessionRequired && <p className="approval-role-note" data-testid="acting-reviewer">Demo role for this decision: <strong>{reviewer.actorName} · {reviewer.roleLabel}</strong>. This walkthrough lets you act at each step.</p>}
  </section>;
}
