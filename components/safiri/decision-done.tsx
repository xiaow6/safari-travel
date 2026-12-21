"use client";

/**
 * What an approver sees right after deciding someone else's request (U10):
 * a short confirmation of what happened and what happens next, and the way
 * on — the next request waiting on them, or back to the queue. The trip page
 * itself (an itinerary written for its traveller) is one click away.
 */

import { useEffect, useState } from "react";
import { Icon } from "./atoms";
import { apiJson } from "./demo-context";
import { useAuth } from "./auth-context";
import { fmtDayRange } from "./format";

export type DecisionMade = { tripId: string; opKey: string; ownerName: string; route: string; startDate?: string | null; endDate?: string | null; nextStage?: string | null };

type InboxItem = { tripId: string; approverId: string };

export function DecisionDone({ decision, onOpenTrip, onQueue, onShowTrip }: {
  decision: DecisionMade; onOpenTrip: (id: string) => void; onQueue: () => void; onShowTrip: () => void;
}) {
  const { isCurrentUser } = useAuth();
  const [next, setNext] = useState<{ id: string | null; left: number } | null>(null);
  useEffect(() => {
    let dead = false;
    apiJson<{ items: InboxItem[] }>("/api/approvals-inbox")
      .then((box) => {
        if (dead) return;
        const mine = (box.items ?? []).filter((item) => item.tripId !== decision.tripId && isCurrentUser(item.approverId));
        setNext({ id: mine[0]?.tripId ?? null, left: mine.length });
      })
      .catch(() => { if (!dead) setNext({ id: null, left: 0 }); });
    return () => { dead = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decision.tripId]);

  const declined = /decline/.test(decision.opKey);
  const firstOfTwo = decision.opKey === "approve" && decision.nextStage === "finance-approve";
  const dates = fmtDayRange(decision.startDate, decision.endDate);
  const headline = declined ? "Request declined" : firstOfTwo ? "Approved — now with finance" : "Request approved";
  const detail = declined
    ? `${decision.ownerName}'s trip ${decision.route}${dates ? `, ${dates}` : ""} is cancelled. Nothing is booked or paid. They see your reason on their trip page.`
    : firstOfTwo
      ? `${decision.ownerName}'s trip ${decision.route}${dates ? `, ${dates}` : ""} now waits on the finance decision. Booking starts only after that.`
      : `${decision.ownerName}'s trip ${decision.route}${dates ? `, ${dates}` : ""} is booked and paid in the simulation, and ${decision.ownerName.split(" ")[0]} gets the itinerary.`;

  return (
    <section className="card decision-done" role="status" aria-label={headline} data-testid="decision-done">
      <div className="decision-done-icon"><Icon name={declined ? "x" : "check"} size={20} color={declined ? "var(--rose)" : "var(--savanna)"}/></div>
      <div>
        <h2>{headline}</h2>
        <p>{detail}</p>
        <div className="decision-done-actions">
          {next?.id ? (
            <button type="button" className="btn btn--primary" onClick={() => onOpenTrip(next.id!)} data-testid="next-request">
              Next request ({next.left} left) <Icon name="arrow" size={13}/>
            </button>
          ) : next ? <span className="decision-done-none">Nothing else is waiting for your decision.</span> : null}
          <button type="button" className="btn btn--secondary" onClick={onQueue}>Back to Approvals</button>
          <button type="button" className="btn btn--ghost" onClick={onShowTrip}>View this trip</button>
        </div>
      </div>
    </section>
  );
}
