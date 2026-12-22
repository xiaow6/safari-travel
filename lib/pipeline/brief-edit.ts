/**
 * Changing the brief of a trip still at PLAN (round 12 Z1, Z4).
 *
 * Two ways in, one result (BriefChanges), applied and re-planned by the
 * runner (lib/pipeline/runner.ts applyBriefEdit) — no second state machine:
 *
 *   - readBriefEdit: a typed answer to "What would you like to change?".
 *     Only what the answer names changes: a city it names with "to" / "from"
 *     (or as the only city), dates it names, people it adds or removes, a
 *     count it states, an arrival time, a stated purpose. Anything else stays
 *     as it was. When the answer names nothing it understands, or is unclear
 *     (one date that could be either end, a name that is nobody or several
 *     people), it is asked back; nothing is guessed.
 *   - checkBriefFields: the structured form (operation "update-brief"):
 *     explicit fields, each validated, nothing parsed from text.
 */
import { CITIES } from "../agents/inventory-gen";
import type { Trip, User } from "../db/schema";
import { db } from "../db/store";
import { cityMentions } from "../parser/cities";
import { findDates, findNights, resolveDayOfMonth } from "../parser/intake";
import { partyFromTurns, partyQuestion, readCount, type PartyPerson } from "../parser/party";
import { ChangeRequestError } from "./changes";

export const MAX_TRAVELLERS = 50;

/** What a brief edit changes. Absent keys stay as they are; arriveByLocal null clears it. */
export interface BriefChanges {
  origin?: string;
  destination?: string;
  /** YYYY-MM-DD */
  startDate?: string;
  /** YYYY-MM-DD */
  endDate?: string;
  travellerIds?: string[];
  unnamedTravellers?: number;
  purpose?: string;
  costCentreId?: string;
  arriveByLocal?: string | null;
}

export class BriefEditError extends ChangeRequestError {
  constructor(message: string, readonly field: string, status = 400) {
    super(message, "invalid_brief", status);
    this.name = "BriefEditError";
  }
}

export const NOT_UNDERSTOOD = "I did not catch what to change, so nothing has changed. You can change the destination, the departure city, the dates or who travels, for example \"return on 16 January\", \"fly from Durban\" or \"add Riaan Pretorius\". Or keep the trip as it is.";
export const NOT_UNDERSTOOD_ZH = "我没有听懂要改什么，所以没有做任何修改。你可以修改目的地、出发城市、日期或出行人，例如“16号返回”“从德班出发”或“加上某位同事的全名”。也可以保持不变。";

const day = (iso: string | undefined) => iso?.slice(0, 10);
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const fullName = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Active people of an organisation, as the party reader takes them. */
export function peopleOf(orgId: string, exceptId?: string): PartyPerson[] {
  return db.state.users
    .filter((u) => u.orgId === orgId && u.id !== exceptId && !u.deactivatedAt)
    .map((u) => ({ id: u.id, firstName: u.firstName, lastName: u.lastName, department: u.department, email: u.email }));
}

export interface EditReading {
  changes: BriefChanges;
  /** Set when something must be asked back; the changes are not applied yet. */
  question?: string;
  /** The person asked to keep the trip as it is. */
  keep?: boolean;
}

const KEEP = /^\s*(?:keep (?:it|everything|the trip)(?: as it is)?|no changes?|nothing|never ?mind|cancel(?: the edit)?|leave it(?: as it is)?|保持不变|不改了|算了)\s*[.!]?\s*$/i;
const REMOVE_VERBS = "remove|without|drop|take off|leave out|minus";

/**
 * Read a typed edit. `turns` are the user's answers since the edit opened
 * (the last one is the newest), so a follow-up like "Ayesha Patel" can
 * settle "Which Ayesha?".
 */
export function readBriefEdit(trip: Trip, turns: Array<{ role: "user" | "assistant"; content: string }>, today: string): EditReading {
  const text = [...turns].reverse().find((t) => t.role === "user")?.content.trim() ?? "";
  const zh = /[\u3400-\u9fff]/.test(text);
  if (KEEP.test(text)) return { changes: {}, keep: true };
  const changes: BriefChanges = {};

  // Places: only a city the answer names, in the role it gives it.
  const cities = cityMentions(text);
  const before = (index: number) => text.slice(0, index);
  const from = cities.find((m) => /(?:\bfrom|\bleav(?:e|ing)|\bdepart(?:ing)?(?:\s+from)?|\bout of|从)\s*$/i.test(before(m.index)));
  const to = cities.find((m) => m !== from && /(?:\bto|\bin|\bdestination(?:\s+(?:is|to))?|\binstead|到|去|改为|改成)\s*:?\s*$/i.test(before(m.index)));
  if (from) changes.origin = from.city.name;
  if (to) changes.destination = to.city.name;
  if (!from && !to) {
    if (cities.length === 1) changes.destination = cities[0].city.name;
    else if (cities.length >= 2) { changes.origin = cities[0].city.name; changes.destination = cities[1].city.name; }
  }

  // Dates: named ones only. One date without a role is asked about.
  const start = day(trip.startDate);
  const mentions = findDates(text, today);
  const ends = /\b(?:return(?:ing)?|back|home|until|till|end(?:ing)?|coming back)\b|返回|回程/i;
  const starts = /\b(?:leav(?:e|ing)|depart(?:ing|ure)?|go(?:ing)?|start(?:ing)?|outbound|fly out)\b|出发/i;
  const dated = mentions.map((m) => ({ ...m, date: m.date ?? (m.day !== undefined ? resolveDayOfMonth(changes.startDate ?? start ?? today, m.day) ?? undefined : undefined) })).filter((m) => m.date);
  const unroled = dated.filter((m) => !m.role);
  for (const m of dated) {
    if (m.role === "start") changes.startDate ??= m.date;
    else if (m.role === "end") changes.endDate ??= m.date;
  }
  if (unroled.length >= 2 && !changes.startDate && !changes.endDate) { changes.startDate = unroled[0].date; changes.endDate = unroled[1].date; }
  else if (unroled.length === 1) {
    const m = unroled[0];
    const after = text.slice(0, m.index);
    if (ends.test(after) && !changes.endDate) changes.endDate = m.date;
    else if (starts.test(after) && !changes.startDate) changes.startDate = m.date;
    else if (!changes.startDate && !changes.endDate) {
      return { changes, question: zh ? `${m.date} 是出发日期还是返回日期？` : `Is ${humanDay(m.date!)} the departure date or the return date?` };
    }
  }
  const nights = findNights(text);
  if (nights && !changes.endDate) {
    const from = changes.startDate ?? start;
    if (from) changes.endDate = addDays(from, nights);
  }
  // A written end before the start, with no year given, means the next year.
  const newStart = changes.startDate ?? start;
  if (changes.endDate && newStart && changes.endDate < newStart) {
    const bumped = `${Number(changes.endDate.slice(0, 4)) + 1}${changes.endDate.slice(4)}`;
    if (bumped >= newStart && mentions.some((m) => m.yearInferred)) changes.endDate = bumped;
    else return { changes, question: zh ? "返回日期早于出发日期，请重新给出日期。" : "The return date would be before the departure date. Which dates do you mean?" };
  }

  // Who travels: removals by name, additions by name, a stated count.
  const people = peopleOf(trip.orgId, trip.ownerId);
  const owner = db.state.users.find((u) => u.id === trip.ownerId);
  const self = owner ? { id: owner.id, firstName: owner.firstName, lastName: owner.lastName } : undefined;
  let travellers = [...trip.travellerIds];
  for (const id of trip.travellerIds) {
    const person = db.state.users.find((u) => u.id === id);
    if (!person || id === trip.ownerId) continue;
    const names = [fullName(person), person.firstName].map(escapeRe).join("|");
    const removed = new RegExp(`\\b(?:${REMOVE_VERBS})\\s+(?:${names})\\b|\\b(?:${names})\\s+(?:is not|isn't|won't be|will not be|is no longer)\\s+(?:coming|travell?ing|going)`, "i");
    if (removed.test(text)) travellers = travellers.filter((t) => t !== id);
  }
  const userTurns = turns.filter((t) => t.role === "user");
  const party = partyFromTurns(turns, people, self);
  const question = partyQuestion(party, zh);
  if (question) return { changes, question };
  for (const id of party.namedIds) if (!travellers.includes(id)) travellers.push(id);
  const count = userTurns.map((t) => readCount(t.content)).filter((n): n is number => n !== undefined).at(-1);
  let unnamed = trip.unnamedTravellers ?? 0;
  if (count !== undefined) {
    if (count < travellers.length) {
      return { changes, question: zh ? `你说 ${count} 人出行，但已有 ${travellers.length} 位出行人。谁不去？` : `You said ${count} travelling, but ${travellers.length} people are on the trip. Who is not going?` };
    }
    unnamed = count - travellers.length;
  } else if (party.namedIds.length) {
    // Named people fill unnamed seats first.
    unnamed = Math.max(0, unnamed - party.namedIds.filter((id) => !trip.travellerIds.includes(id)).length);
  }
  const sameTravellers = travellers.length === trip.travellerIds.length && travellers.every((id, i) => id === trip.travellerIds[i]);
  if (!sameTravellers) changes.travellerIds = travellers;
  if (unnamed !== (trip.unnamedTravellers ?? 0)) changes.unnamedTravellers = unnamed;

  // Arrival time and a stated purpose.
  const arrival = /\barriv\w*\s+(?:by|before)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(text);
  if (arrival) {
    let hour = Number(arrival[1]);
    if (arrival[3]?.toLowerCase() === "pm" && hour < 12) hour += 12;
    if (hour < 24) changes.arriveByLocal = `${String(hour).padStart(2, "0")}:${arrival[2] ?? "00"}`;
  }
  if (/\bno arrival (?:time|constraint)\b|\bremove the arrival time\b/i.test(text)) changes.arriveByLocal = null;
  const purpose = /\bpurpose(?:\s+is|:)\s*(.{3,200}?)\s*[.!]?\s*$/i.exec(text);
  if (purpose) changes.purpose = purpose[1].trim();

  if (Object.keys(changes).length === 0) return { changes, question: zh ? NOT_UNDERSTOOD_ZH : NOT_UNDERSTOOD };
  return { changes };
}

function humanDay(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/* ------------------------------------------------------------------ */
/* The structured form                                                  */
/* ------------------------------------------------------------------ */

const FIELDS = ["origin", "destination", "startDate", "endDate", "travellerIds", "unnamedTravellers", "purpose", "costCentreId", "arriveByLocal"] as const;

/** A city by its exact name, code or alias; never guessed. */
export function exactCity(value: string): string | undefined {
  const v = value.trim().toLowerCase();
  return CITIES.find((c) => c.iata.toLowerCase() === v || c.name.toLowerCase() === v || c.aliases.includes(v))?.name;
}

const validDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/**
 * Validate the explicit fields of operation "update-brief" against the trip
 * and the person changing it. Throws BriefEditError naming the field.
 */
export function checkBriefFields(trip: Trip, raw: Record<string, unknown> | undefined, actor: User | undefined, today: string, required: boolean): BriefChanges {
  const args = raw ?? {};
  const extra = Object.keys(args).find((key) => !(FIELDS as readonly string[]).includes(key));
  if (extra) throw new BriefEditError(`Unknown field: ${extra}.`, extra);
  const present = FIELDS.filter((key) => args[key] !== undefined);
  if (!present.length) throw new BriefEditError("Give at least one field to change.", "args");
  const changes: BriefChanges = {};
  for (const key of ["origin", "destination"] as const) {
    if (args[key] === undefined) continue;
    const city = typeof args[key] === "string" ? exactCity(args[key] as string) : undefined;
    if (!city) throw new BriefEditError(`${key === "origin" ? "The departure city" : "The destination"} must be a city Safiri can plan, by name or airport code.`, key);
    changes[key] = city;
  }
  for (const key of ["startDate", "endDate"] as const) {
    if (args[key] === undefined) continue;
    if (!validDay(args[key])) throw new BriefEditError(`${key} must be a date as YYYY-MM-DD.`, key);
    changes[key] = args[key] as string;
  }
  const start = changes.startDate ?? day(trip.startDate)!;
  const end = changes.endDate ?? day(trip.endDate)!;
  if ((changes.startDate || changes.endDate) && end < start) throw new BriefEditError("The return date cannot be before the departure date.", changes.endDate ? "endDate" : "startDate");
  if (changes.startDate && changes.startDate < today) throw new BriefEditError(`The departure date cannot be before today (${today}).`, "startDate");
  const origin = changes.origin ?? trip.origin;
  const destination = changes.destination ?? trip.destination;
  if ((changes.origin || changes.destination) && origin && destination && origin === destination) throw new BriefEditError("The departure city and the destination must differ.", changes.destination ? "destination" : "origin");
  if (args.travellerIds !== undefined) {
    const ids = args.travellerIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_TRAVELLERS || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) {
      throw new BriefEditError(`travellerIds must list 1 to ${MAX_TRAVELLERS} different people.`, "travellerIds");
    }
    const invalid = (ids as string[]).filter((id) => !db.state.users.some((u) => u.id === id && u.orgId === trip.orgId && !u.deactivatedAt));
    if (invalid.length) throw new BriefEditError(`Unknown or deactivated travellers: ${invalid.join(", ")}.`, "travellerIds");
    changes.travellerIds = [...(ids as string[])];
  }
  if (args.unnamedTravellers !== undefined) {
    const n = args.unnamedTravellers;
    if (!Number.isInteger(n) || (n as number) < 0) throw new BriefEditError("unnamedTravellers must be a whole number, 0 or more.", "unnamedTravellers");
    changes.unnamedTravellers = n as number;
  }
  const party = (changes.travellerIds ?? trip.travellerIds).length + (changes.unnamedTravellers ?? trip.unnamedTravellers ?? 0);
  if (party > MAX_TRAVELLERS) throw new BriefEditError(`At most ${MAX_TRAVELLERS} travellers.`, changes.unnamedTravellers !== undefined ? "unnamedTravellers" : "travellerIds");
  if (args.purpose !== undefined) {
    if (typeof args.purpose !== "string" || !args.purpose.trim() || args.purpose.trim().length > 200) throw new BriefEditError("purpose must be 1–200 characters.", "purpose");
    changes.purpose = args.purpose.trim();
  }
  if (args.arriveByLocal !== undefined) {
    const v = args.arriveByLocal;
    if (v !== null && (typeof v !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))) throw new BriefEditError("arriveByLocal must be HH:MM (24-hour) or null.", "arriveByLocal");
    changes.arriveByLocal = v as string | null;
  }
  if (args.costCentreId !== undefined) {
    const id = args.costCentreId;
    const centre = typeof id === "string" ? db.state.costCentres.find((c) => c.id === id && c.orgId === trip.orgId) : undefined;
    if (!centre) throw new BriefEditError("costCentreId must be a cost centre of this organisation.", "costCentreId");
    const owner = db.state.users.find((u) => u.id === trip.ownerId);
    const mayChoose = !required || centre.id === owner?.costCentreId || actor?.role === "admin" || actor?.role === "finance";
    if (!mayChoose) throw new BriefEditError(`Trips for ${owner ? fullName(owner) : trip.ownerId} are charged to their own cost centre; only finance or an administrator can charge another.`, "costCentreId", 403);
    changes.costCentreId = centre.id;
  }
  return changes;
}
