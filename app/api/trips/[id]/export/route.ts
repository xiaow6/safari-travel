import { ensureBooted } from "@/lib/server/bootstrap";
import { requireActor, tripAccessDenied } from "@/lib/auth/access";
import { isTravellerView } from "@/lib/auth/trip-view";
import { db } from "@/lib/db/store";
import type { BookingLeg, Trip } from "@/lib/db/schema";
import { cabinLabel, flightSegments } from "@/lib/travel/flight-details";

export const runtime = "nodejs";

const money = (amount: number) => `ZAR ${amount.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** `amounts: false` is the traveller export: the itinerary without any price. */
function legDescription(leg: BookingLeg, amounts = true): string {
  const metadata = leg.metadata ?? {};
  if (leg.kind === "flight") {
    const segments = flightSegments(leg).map((segment) => [
      `FLIGHT ${segment.flightCode || "number pending"}`, leg.vendor,
      `${segment.from || "?"} → ${segment.to || "?"}`, segment.date || "Date pending",
      `${segment.depTime || "?"} — ${segment.arrTime || "?"}${segment.arrivalDayOffset ? ` (+${segment.arrivalDayOffset} day)` : ""}`,
      cabinLabel(segment.cabin),
    ].join(" | "));
    const summary = amounts ? `${metadata.roundTrip ? "Round-trip" : "Flight"} total: ${money(leg.amountZar)} | ` : "";
    return [...segments, `${summary}${leg.status || "draft"} | Demo reservation: ${leg.reference || "not yet reserved"}`].join("\n");
  }
  const details = [
    leg.kind.toUpperCase(),
    leg.vendor,
    metadata.from && metadata.to ? `${metadata.from} ${metadata.roundTrip ? "↔" : "→"} ${metadata.to}` : null,
    metadata.date || metadata.departDate || metadata.departureDate,
    metadata.depTime ? `Departure ${metadata.depTime}` : null,
    metadata.arrTime ? `Arrival ${metadata.arrTime}` : null,
    metadata.nights ? `${metadata.nights} night(s)` : null,
    leg.reference ? `Demo reference ${leg.reference}` : "Reference pending",
    leg.status || "draft",
    amounts ? money(leg.amountZar) : null,
  ];
  return details.filter(Boolean).join(" | ");
}

function itinerary(trip: Trip, amounts = true): string {
  const travellers = trip.travellerIds.map((id) => {
    const user = db.state.users.find((candidate) => candidate.id === id);
    return user ? `${user.firstName} ${user.lastName}` : id;
  });
  return [
    "SAFIRI AI — DEMO ITINERARY",
    "DEMO ONLY: reservations and payments are simulated. No tickets have been issued.",
    "This document is not a ticket, booking confirmation, or proof of payment.",
    "",
    `Trip: ${trip.id}`,
    `Route: ${trip.origin || "Departure not specified"} → ${trip.destination}`,
    `Travel dates: ${trip.startDate} — ${trip.endDate} (inclusive)`,
    `Travellers: ${travellers.join(", ") || "None recorded"}`,
    `Purpose: ${trip.brief?.purpose || (amounts ? trip.initialPrompt : "") || "Business travel"}`,
    `Workflow: ${trip.stage || trip.status}`,
    ...(trip.status === "cancelled" ? ["CANCELLED: this trip was cancelled; its reservations are released."] : []),
    "",
    "CURRENT ITINERARY",
    ...trip.bookings.map((leg) => legDescription(leg, amounts)),
    ...(trip.bookings.length ? [] : ["No booking legs recorded."]),
    "",
    ...(amounts ? [
      `Current trip total: ${money(trip.totalZar)}`,
      ...(trip.paymentRecord ? [
        `Simulated payment total: ${money(trip.paymentRecord.chargedZar)}`,
        `Demo payment reference: ${trip.paymentRecord.reference}`,
        ...(trip.paymentRecord.adjustments ?? []).map((adjustment) =>
          `Simulated ${adjustment.kind === "refund" ? "refund" : "additional charge"}: ${money(adjustment.amountZar)} (${adjustment.reference}, ${adjustment.settledAt.slice(0, 10)})`),
      ] : ["Simulated payment: pending"]),
      "",
    ] : []),
    ...((trip.changeRequests ?? []).length ? [
      "CHANGES",
      ...(trip.changeRequests ?? []).map((request) =>
        `${request.requestedAt.slice(0, 10)} ${request.type === "cancellation" ? "Cancellation" : "Change"} requested: ${request.status}${request.status === "pending" ? " (waiting for approval)" : ""}`),
      "",
    ] : []),
  ].join("\n");
}

function escapeCalendarText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

/** RFC 5545 content lines fold at 75 UTF-8 octets, preserving code points. */
function foldCalendarLine(line: string): string {
  const lines: string[] = [];
  let current = "";
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > 75) {
      lines.push(current);
      current = " ";
      bytes = 1;
    }
    current += character;
    bytes += size;
  }
  lines.push(current);
  return lines.join("\r\n");
}

function calendarDate(value: string): Date | null {
  const day = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? date : null;
}

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const actor = requireActor(request);
  if (actor instanceof Response) return actor;
  const { id } = await ctx.params;
  const denied = tripAccessDenied(actor, id, { traveller: true });
  if (denied) return denied;
  const trip = db.state.trips.find((candidate) => candidate.id === id);
  if (!trip) return Response.json({ error: "Trip not found." }, { status: 404 });

  const format = new URL(request.url).searchParams.get("format") || "itinerary";
  if (format !== "itinerary" && format !== "calendar") {
    return Response.json({ error: "Use format=itinerary or format=calendar." }, { status: 400 });
  }

  let contents = itinerary(trip, !isTravellerView(actor, trip));
  if (format === "calendar") {
    const start = calendarDate(trip.startDate);
    const end = calendarDate(trip.endDate);
    if (!start || !end || end < start) {
      return Response.json({ error: "Complete valid travel dates before exporting the calendar." }, { status: 422 });
    }
    // All-day DTEND is exclusive. UTC arithmetic avoids local/DST shifts.
    end.setUTCDate(end.getUTCDate() + 1);
    const compactDay = (date: Date) => date.toISOString().slice(0, 10).replace(/-/g, "");
    contents = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Safiri AI//Demo Travel//EN",
      "CALSCALE:GREGORIAN",
      "BEGIN:VEVENT",
      `UID:${escapeCalendarText(`${trip.id}@safiri.demo`)}`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
      `DTSTART;VALUE=DATE:${compactDay(start)}`,
      `DTEND;VALUE=DATE:${compactDay(end)}`,
      `SUMMARY:${escapeCalendarText(`DEMO trip — ${trip.destination}`)}`,
      `LOCATION:${escapeCalendarText(trip.destination)}`,
      `DESCRIPTION:${escapeCalendarText(contents)}`,
      trip.status === "cancelled" ? "STATUS:CANCELLED" : "STATUS:TENTATIVE",
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].map(foldCalendarLine).join("\r\n");
  }

  const filename = trip.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  return new Response(contents, {
    headers: {
      "Content-Type": format === "calendar" ? "text/calendar; charset=utf-8" : "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}${format === "calendar" ? ".ics" : "-itinerary.txt"}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
