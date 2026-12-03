import type { BookingLeg } from "../db/schema";

export interface FlightSegment {
  flightCode?: string;
  from?: string;
  to?: string;
  date?: string;
  depTime?: string;
  arrTime?: string;
  cabin?: string;
  durationMinutes?: number;
  arrivalDayOffset?: number;
}

const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** Shared by the approval card, confirmation and downloadable itinerary. */
export function flightSegments(leg: BookingLeg): FlightSegment[] {
  const metadata = leg.metadata ?? {};
  const raw = Array.isArray(metadata.segments) && metadata.segments.length ? metadata.segments : [metadata];
  return raw.filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object")
    .map((segment) => ({
      flightCode: text(segment.flightCode), from: text(segment.from), to: text(segment.to),
      date: text(segment.date), depTime: text(segment.depTime) ?? text(segment.dep), arrTime: text(segment.arrTime),
      cabin: text(segment.cabin) ?? text(segment.class) ?? text(metadata.cabin) ?? text(metadata.class),
      durationMinutes: number(segment.durationMinutes), arrivalDayOffset: number(segment.arrivalDayOffset),
    }));
}

export function cabinLabel(cabin?: string): string {
  return ({ eco: "Economy", "premium-eco": "Premium economy", biz: "Business" } as Record<string, string>)[cabin ?? ""] ?? cabin ?? "Cabin pending";
}

export function flightDate(value?: string): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "Date pending";
  return new Date(value).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
