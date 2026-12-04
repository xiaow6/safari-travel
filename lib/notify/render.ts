/**
 * E-mail text for a planned notification. Pure; English; plain text plus a
 * simple HTML version of the same content.
 *
 * Rules: no one-click approval links (decisions are made after signing in);
 * a link to the trip only when the site address is configured; travellers
 * who are not the owner never see amounts; no identity-document data.
 */

import type { BookingLeg, Trip, User } from "../db/schema";
import type { PlannedNotification } from "./rules";

export interface RenderContext {
  trip: Trip;
  recipient: User;
  users: User[];
  /** SAFIRI_PUBLIC_URL without trailing slash, or null for no links. */
  publicUrl: string | null;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const SIMULATED_NOTICE =
  "This is a SIMULATED booking: no real flight tickets or hotel rooms were reserved and no card was charged. References below are demonstration references.";

export function renderNotification(planned: PlannedNotification, ctx: RenderContext): RenderedEmail {
  const { trip } = ctx;
  const name = (id: string | undefined) => {
    const user = ctx.users.find((candidate) => candidate.id === id);
    return user ? fullName(user) : "a colleague";
  };
  const route = `${trip.origin ? `${trip.origin} → ` : ""}${trip.destination}`;
  const dates = dateRange(trip.startDate, trip.endDate);
  const headline = `${route}, ${dates}`;
  const showAmounts = planned.audience !== "traveller";
  const facts: Array<[string, string]> = [
    ["Trip", trip.id],
    ["Route", route],
    ["Dates", dates],
    ["Requested by", name(trip.ownerId)],
    ["Travellers", String(trip.travellerIds?.length ?? 1)],
  ];
  const purpose = trip.brief?.purpose;
  if (purpose) facts.push(["Purpose", purpose]);
  const totalZar = trip.totalZar || trip.bookings?.reduce((sum, leg) => sum + (leg.amountZar ?? 0), 0) || 0;

  let subject: string;
  const intro: string[] = [];
  let legs: BookingLeg[] = [];
  const closing: string[] = [];
  const detail = planned.detail;

  switch (detail.kind) {
    case "approval-request": {
      subject = `${detail.reapproval ? "Approval needed again" : "Approval needed"}: ${headline} (${trip.id})`;
      intro.push(
        detail.reapproval
          ? `${name(trip.ownerId)}'s trip needs your approval again${detail.reassigned ? " (it was reassigned to you)" : ""}: the price changed after the earlier approval.`
          : `${name(trip.ownerId)} has a trip waiting for your approval as ${detail.roleLabel}${detail.reassigned ? " (it was reassigned to you)" : ""}.`,
      );
      if (showAmounts && totalZar) facts.push(["Total", zar(totalZar)]);
      closing.push("Sign in to Safiri to review the itinerary, policy checks and cost, then approve or decline there. For security this e-mail has no approve button.");
      break;
    }
    case "approval-result": {
      const approved = detail.outcome === "approved";
      subject = `${approved ? "Approved" : "Declined"}: ${headline} (${trip.id})`;
      intro.push(approved
        ? `${name(detail.approverId)} approved your trip. Safiri has gone on to prepare the (simulated) booking; a separate confirmation follows.`
        : `${name(detail.approverId)} declined your trip. Nothing was booked or charged.`);
      if (detail.note) facts.push(["Note from approver", detail.note]);
      if (showAmounts && totalZar) facts.push(["Total", zar(totalZar)]);
      break;
    }
    case "booking-confirmed": {
      subject = `[Simulated] Booking confirmed: ${headline} (${trip.id})`;
      intro.push(SIMULATED_NOTICE);
      intro.push(planned.audience === "traveller"
        ? `${name(trip.ownerId)} booked this trip and you are one of the travellers.`
        : "Your trip is booked.");
      legs = (trip.bookings ?? []).filter((leg) => leg.status === "confirmed" || leg.reference);
      if (showAmounts && detail.chargedZar !== undefined) facts.push(["Charged (simulated)", zar(detail.chargedZar)]);
      break;
    }
    case "action-needed": {
      if (detail.reason === "price-change") {
        subject = `Action needed: price changed for ${headline} (${trip.id})`;
        intro.push("The price of your trip rose beyond the approved amount, so it has gone back for approval. Nothing has been charged for the difference.");
        if (detail.approvedCapZar !== undefined) facts.push(["Approved amount", zar(detail.approvedCapZar)]);
        if (detail.cartTotalZar !== undefined) facts.push(["New total", zar(detail.cartTotalZar)]);
      } else if (detail.reason === "payment-failed") {
        subject = `Action needed: payment did not go through for ${headline} (${trip.id})`;
        intro.push("The (simulated) payment for your trip failed. Open the trip in Safiri to try again.");
      } else {
        subject = `Action needed: a step of ${headline} could not finish (${trip.id})`;
        intro.push(`Safiri could not finish the "${detail.stage}" step of your trip. Your trip details are kept; open the trip in Safiri and retry the step.`);
      }
      break;
    }
  }

  const link = ctx.publicUrl ? `${ctx.publicUrl}/#trip/${encodeURIComponent(trip.id)}` : null;
  const legLines = legs.map(describeLeg);
  const footer = "Automated message from Safiri. Replies to this address are not read.";

  const text = [
    `Hello ${ctx.recipient.firstName},`,
    "",
    ...intro.flatMap((line) => [line, ""]),
    ...facts.map(([label, value]) => `${label}: ${value}`),
    ...(legLines.length ? ["", "Itinerary:", ...legLines.map((line) => `  - ${line}`)] : []),
    "",
    ...closing.flatMap((line) => [line, ""]),
    link ? `Open the trip: ${link}` : "Open Safiri and find the trip by its number.",
    "",
    "-- ",
    footer,
  ].join("\n");

  const html = [
    "<!doctype html><html><body style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1d2433;line-height:1.5\">",
    `<p>Hello ${esc(ctx.recipient.firstName)},</p>`,
    ...intro.map((line) => line === SIMULATED_NOTICE
      ? `<p style="background:#fff4d6;border:1px solid #e0b84a;padding:8px 10px"><strong>Simulated booking.</strong> ${esc(line.replace(/^This is a SIMULATED booking: /, ""))}</p>`
      : `<p>${esc(line)}</p>`),
    "<table cellpadding=\"4\" style=\"border-collapse:collapse\">",
    ...facts.map(([label, value]) => `<tr><td style="color:#5b6475">${esc(label)}</td><td>${esc(value)}</td></tr>`),
    "</table>",
    ...(legLines.length ? ["<p><strong>Itinerary</strong></p><ul>", ...legLines.map((line) => `<li>${esc(line)}</li>`), "</ul>"] : []),
    ...closing.map((line) => `<p>${esc(line)}</p>`),
    link ? `<p><a href="${esc(link)}">Open the trip in Safiri</a></p>` : "<p>Open Safiri and find the trip by its number.</p>",
    `<p style="color:#8a93a5;font-size:12px">${esc(footer)}</p>`,
    "</body></html>",
  ].join("\n");

  return { subject: oneLine(subject), text, html };
}

const fullName = (user: User) => `${user.firstName} ${user.lastName}`.trim();

function describeLeg(leg: BookingLeg): string {
  const meta = (leg.metadata ?? {}) as Record<string, unknown>;
  const segments = Array.isArray(meta.segments) ? (meta.segments as Array<Record<string, unknown>>) : [meta];
  const ref = leg.reference ? ` · reference ${leg.reference} (simulated)` : "";
  if (leg.kind === "flight") {
    const parts = segments
      .filter((segment) => segment.flightCode || segment.from)
      .map((segment) => [segment.flightCode, segment.from && segment.to ? `${segment.from}→${segment.to}` : "", day(segment.date), segment.depTime]
        .filter((part) => typeof part === "string" && part).join(" "));
    return `Flight · ${leg.vendor}${parts.length ? ` · ${parts.join("; ")}` : ""}${ref}`;
  }
  const label = leg.kind.charAt(0).toUpperCase() + leg.kind.slice(1);
  return `${label} · ${leg.vendor}${ref}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function day(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return "";
  const [year, month, date] = value.slice(0, 10).split("-").map(Number);
  return `${date} ${MONTHS[month - 1]} ${year}`;
}

function dateRange(start: string, end: string): string {
  const a = day(start);
  const b = day(end);
  return !b || a === b ? a : `${a} – ${b}`;
}

function zar(value: number): string {
  return `ZAR ${Math.round(value).toLocaleString("en-ZA").replace(/ /g, " ")}`;
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").slice(0, 250);
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
