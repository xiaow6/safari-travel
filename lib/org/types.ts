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
