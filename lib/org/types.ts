/** Organisation settings types that lib/db/schema.ts refers to (no runtime code). */

/**
 * How long an approval may wait before it is overdue, counted in working
 * hours: weekdays, between dayStartHour and dayEndHour South African time,
 * skipping South African public holidays (lib/org/working-time.ts).
 */
export interface ApprovalSlaSettings {
  workingHours: number;
  dayStartHour: number;
  dayEndHour: number;
  /** Send the approver one reminder e-mail when an approval becomes overdue. */
  remind: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

/**
 * An approver's period away (out of office). While it is active, approvals
 * that would go to `userId` go to `standInId`, and pending ones move there.
 * Dates are South African calendar days, both inclusive. Ending a period
 * early sets endedAt; records are kept for the audit trail.
 */
export interface ApproverAbsence {
  id: string;
  userId: string;
  standInId: string;
  startDate: string;
  endDate: string;
  note?: string;
  createdBy: string;
  createdAt: string;
  endedAt?: string;
  endedBy?: string;
}

/**
 * Recorded on an approval step that went to a stand-in, beside (and in the
 * same shape as) steps[i].conflict: who the settings named, and why it moved.
 */
export interface StepDelegation {
  originalActorId: string;
  reason: "out-of-office";
  via: "stand-in";
  absenceId: string;
  until: string;
  movedAt: string;
}
