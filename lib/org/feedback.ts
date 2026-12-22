/**
 * Feedback from pilot users (round 10, G4): a short note sent from any page
 * (the page, the text, optionally the trip it is about), kept per
 * organisation on Organization.feedback; administrators list the notes and
 * mark them handled.
 *
 * Limits: 5 notes per person in 10 minutes and 30 a day (counted from the
 * stored notes, so they hold across restarts and processes); at most 2 000
 * notes per organisation, after which the oldest handled note makes room. A
 * box full of open notes refuses new ones (409) until some are handled.
 *
 * The audit entry records that a note was sent (page, length, trip), not its
 * text: people may write things about colleagues there.
 */
import type { FeedbackNote, User } from "../db/schema";
import { appendAudit, db, newId } from "../db/store";
import { canViewTrip } from "../auth/access";
import { FulfilmentError } from "./fulfilment";

export const MAX_TEXT = 2000;
export const MIN_TEXT = 3;
export const MAX_PAGE = 200;
export const MAX_NOTES = 2000;
export const BURST = { count: 5, windowMs: 10 * 60_000 };
export const DAILY = { count: 30, windowMs: 24 * 3_600_000 };

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const orgOf = (orgId: string) => db.state.organizations.find((org) => org.id === orgId);
const fullName = (id: string | undefined) => {
  const user = id ? db.state.users.find((candidate) => candidate.id === id) : undefined;
  return user ? `${user.firstName} ${user.lastName}` : null;
};

export function noteView(note: FeedbackNote) {
  return {
    id: note.id, userId: note.userId, userName: fullName(note.userId), page: note.page, text: note.text, tripId: note.tripId ?? null, at: note.at,
    handled: Boolean(note.handledAt), handledAt: note.handledAt ?? null, handledBy: note.handledBy ?? null, handledByName: fullName(note.handledBy), handledNote: note.handledNote ?? null,
  };
}

/** Seconds until the person may send again, or 0. */
export function retryAfterSeconds(user: User, nowMs = Date.now()): number {
  const mine = (orgOf(user.orgId)?.feedback ?? []).filter((note) => note.userId === user.id).map((note) => Date.parse(note.at)).filter(Number.isFinite).sort((a, b) => b - a);
  let wait = 0;
  for (const limit of [BURST, DAILY]) {
    const inWindow = mine.filter((at) => nowMs - at < limit.windowMs);
    if (inWindow.length >= limit.count) wait = Math.max(wait, Math.ceil((inWindow[limit.count - 1] + limit.windowMs - nowMs) / 1000));
  }
  return wait;
}

/** Stores a note. Must run inside db.tx. */
export function sendFeedback(user: User, body: Record<string, unknown>, nowMs = Date.now()): FeedbackNote {
  const extra = Object.keys(body).find((key) => !["page", "text", "tripId"].includes(key));
  if (extra) throw new FulfilmentError(`Unknown field "${extra}".`, 400, undefined, extra);
  const page = body.page;
  if (typeof page !== "string" || !page.trim() || page.length > MAX_PAGE || CONTROL.test(page)) throw new FulfilmentError("Say which page the note is about.", 400, undefined, "page");
  const text = body.text;
  if (typeof text !== "string" || text.trim().length < MIN_TEXT) throw new FulfilmentError("Write a few words.", 400, undefined, "text");
  if (text.length > MAX_TEXT || CONTROL.test(text)) throw new FulfilmentError(`A note can be at most ${MAX_TEXT.toLocaleString("en-ZA")} characters.`, 400, undefined, "text");
  let tripId: string | undefined;
  if (body.tripId !== undefined && body.tripId !== null && body.tripId !== "") {
    const trip = typeof body.tripId === "string" ? db.state.trips.find((candidate) => candidate.id === body.tripId) : undefined;
    if (!trip || !canViewTrip(user, trip)) throw new FulfilmentError("That is not a trip you can see.", 400, undefined, "tripId");
    tripId = trip.id;
  }
  const wait = retryAfterSeconds(user, nowMs);
  if (wait > 0) throw new FulfilmentError("You have sent several notes in a short time. Please try again a little later.", 429, "rate_limited", undefined, { retryAfterSeconds: wait });
  const org = orgOf(user.orgId)!;
  const notes = (org.feedback ??= []);
  if (notes.length >= MAX_NOTES) {
    const oldestHandled = notes.findIndex((note) => note.handledAt);
    if (oldestHandled < 0) throw new FulfilmentError("The feedback box is full. An administrator needs to handle some notes first.", 409, "feedback_full");
    notes.splice(oldestHandled, 1);
  }
  const note: FeedbackNote = { id: newId("FBK"), userId: user.id, page: page.trim(), text: text.trim(), ...(tripId ? { tripId } : {}), at: new Date(nowMs).toISOString() };
  notes.push(note);
  appendAudit({ orgId: user.orgId, actorId: user.id, actorKind: "human", action: "feedback:create", subjectKind: "user", subjectId: user.id, payload: { noteId: note.id, page: note.page, length: note.text.length, ...(tripId ? { tripId } : {}) } });
  return note;
}

export function listFeedback(admin: User, params: URLSearchParams) {
  const allowed = new Set(["state", "page", "pageSize", "q"]);
  const extra = [...params.keys()].find((key) => !allowed.has(key));
  if (extra) throw new FulfilmentError(`Unknown filter "${extra}".`, 400, undefined, extra);
  const state = params.get("state") ?? "open";
  if (!["open", "handled", "all"].includes(state)) throw new FulfilmentError("state must be open, handled or all.", 400, undefined, "state");
  const page = Number(params.get("page") ?? 1);
  const pageSize = Number(params.get("pageSize") ?? 50);
  if (!Number.isInteger(page) || page < 1) throw new FulfilmentError("page must be 1 or more.", 400, undefined, "page");
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) throw new FulfilmentError("pageSize must be from 1 to 200.", 400, undefined, "pageSize");
  const q = params.get("q")?.trim().toLowerCase() || null;
  const notes = orgOf(admin.orgId)?.feedback ?? [];
  const filtered = notes
    .filter((note) => state === "all" || (state === "handled") === Boolean(note.handledAt))
    .map(noteView)
    .filter((note) => !q || [note.text, note.page, note.userName ?? "", note.tripId ?? ""].some((value) => value.toLowerCase().includes(q)))
    .reverse();
  return {
    notes: filtered.slice((page - 1) * pageSize, page * pageSize),
    page, pageSize, total: filtered.length,
    counts: { open: notes.filter((note) => !note.handledAt).length, handled: notes.filter((note) => note.handledAt).length },
  };
}

/** PATCH { handled: boolean, note? }. Must run inside db.tx. */
export function markFeedback(admin: User, id: string, body: Record<string, unknown>) {
  const extra = Object.keys(body).find((key) => key !== "handled" && key !== "note");
  if (extra) throw new FulfilmentError(`Unknown field "${extra}".`, 400, undefined, extra);
  if (typeof body.handled !== "boolean") throw new FulfilmentError("handled must be true or false.", 400, undefined, "handled");
  if (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 500 || CONTROL.test(body.note))) throw new FulfilmentError("The note can be at most 500 characters.", 400, undefined, "note");
  const note = (orgOf(admin.orgId)?.feedback ?? []).find((candidate) => candidate.id === id);
  if (!note) throw new FulfilmentError("note not found", 404);
  if (body.handled) {
    note.handledAt = new Date().toISOString();
    note.handledBy = admin.id;
    if (typeof body.note === "string" && body.note.trim()) note.handledNote = body.note.trim();
  } else {
    delete note.handledAt;
    delete note.handledBy;
    delete note.handledNote;
  }
  appendAudit({ orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: body.handled ? "admin:feedback:handled" : "admin:feedback:reopened", subjectKind: "user", subjectId: note.userId, payload: { noteId: note.id } });
  return noteView(note);
}
