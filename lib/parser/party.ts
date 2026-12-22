/**
 * Who travels (round 12 Z2): a count and names in a typed request.
 *
 * Counts: "for 3", "3 people", "two travellers", "two of us", "both of us",
 * "team of 4", "5人". Names: people of the requester's organisation, by full
 * name anywhere ("Ayesha Patel"), or by a capitalised first name after
 * "with", "and", "add", "plus", "including", "bring", or in "Ayesha and I".
 * One active person with that name is added; several, or none, is asked
 * ("Which Ayesha …?", "I could not find Riaan …"); nobody is guessed.
 * A capitalised word that matches nobody is only asked about when the text
 * is plainly about who travels ("me and X", "add X", a stated party of
 * more than one); otherwise "a meeting with Standard Bank" stays a meeting.
 * Seats counted but not named are left to be named.
 * Pure: the caller passes the organisation's people.
 */
import { CITIES } from "../agents/inventory-gen";

export interface PartyPerson {
  id: string;
  firstName: string;
  lastName: string;
  department?: string;
  /** Settles two people who share a name and a department. */
  email?: string;
}

export interface PartyTurn {
  role: "user" | "assistant";
  content: string;
}

export interface Party {
  /** Everyone travelling, the requester included. */
  total: number;
  /** Named colleagues travelling with the requester (not the requester). */
  namedIds: string[];
  /** Seats counted but not yet named. */
  unnamed: number;
  /** Names that did not resolve to exactly one person. */
  unresolved: Array<{ name: string; matches: PartyPerson[] }>;
  /** Whether the text said anything about who travels. */
  stated: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, both: 2, couple: 2,
};
const CN_NUMBERS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const NUM = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
const PEOPLE_WORDS = "(?:people|persons|travell?ers|colleagues|teammates|passengers|pax|staff|of\\s+us)";
const MAX_PARTY = 50;

const numberOf = (raw: string): number | undefined => {
  const n = Number(raw) || NUMBER_WORDS[raw.toLowerCase()] || CN_NUMBERS[raw];
  return n && n > 0 && n <= MAX_PARTY ? n : undefined;
};

/** The party size a text states, if any. */
export function readCount(text: string): number | undefined {
  if (/\b(?:just|only)\s+me\b|\bon my own\b|\bby myself\b|\balone\b|只有我|我一个人/i.test(text)) return 1;
  const patterns: RegExp[] = [
    /\b(?:the\s+)?(both|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+of\s+us\b/i,
    new RegExp(`\\b${NUM}\\s+${PEOPLE_WORDS}\\b`, "i"),
    new RegExp(`\\b(?:team|group|party)\\s+of\\s+${NUM}\\b`, "i"),
    /\btake\s+(\d{1,2})\b/i,
    /\bfor\s+(\d{1,2})\b(?!\s*(?:nights?|days?|weeks?|hours?|st|nd|rd|th|\/|[-–:]|am|pm))(?!\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i,
    /([一二两三四五六七八九十\d]+)\s*(?:人|位)/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const n = match ? numberOf(match[1]) : undefined;
    if (n) return n;
  }
  return undefined;
}

const TRIGGERS = new Set(["with", "and", "add", "plus", "including", "bring", "bringing", "also", "&"]);
/** Triggers that by themselves say the name travels. */
const TRAVEL_TRIGGERS = new Set(["add", "plus", "including", "bring", "bringing"]);
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec"];
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "today", "tomorrow"];
const NOT_NAMES = new Set([
  ...MONTHS, ...DAYS,
  "i", "me", "my", "we", "us", "our", "the", "a", "an", "safiri", "please", "book", "fly", "need", "travel", "trip",
  "mr", "mrs", "ms", "dr", "economy", "business", "first", "class", "hotel", "flight", "return", "back",
  ...CITIES.flatMap((city) => [city.name, ...city.aliases].flatMap((name) => name.toLowerCase().split(/\s+/))),
]);

interface Token { word: string; index: number }
const tokens = (text: string): Token[] => [...text.matchAll(/[\p{L}][\p{L}'’-]*|&/gu)].map((m) => ({ word: m[0], index: m.index! }));
const isNameWord = (word: string) => /^\p{Lu}[\p{Ll}'’-]+$/u.test(word) && !NOT_NAMES.has(word.toLowerCase());
const fullName = (p: PartyPerson) => `${p.firstName} ${p.lastName}`;
const norm = (s: string) => s.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim();

interface Candidate { name: string; travels: boolean }

/** Capitalised names a text puts in the party, in order. */
function candidates(text: string, answer: boolean): Candidate[] {
  const list = tokens(text);
  const out: Candidate[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const prev = list[i - 1]?.word.toLowerCase();
    const word = list[i].word;
    if (!isNameWord(word)) continue;
    const triggered = answer || (prev !== undefined && TRIGGERS.has(prev));
    // "Ayesha and I", "Ayesha and me"
    const beforeSelf = list[i + 1]?.word.toLowerCase() === "and" && ["i", "me"].includes(list[i + 2]?.word.toLowerCase() ?? "");
    if (!triggered && !beforeSelf) continue;
    let name = word;
    const next = list[i + 1];
    if (next && isNameWord(next.word) && next.index === list[i].index + word.length + 1) { name = `${word} ${next.word}`; i += 1; }
    const meAnd = prev === "and" && ["me", "i"].includes(list[i - 2]?.word.toLowerCase() ?? "");
    out.push({ name, travels: answer || beforeSelf || meAnd || (prev !== undefined && TRAVEL_TRIGGERS.has(prev)) });
  }
  return out;
}

/** Resolve one written name against the people. */
function resolve(name: string, people: PartyPerson[]): PartyPerson[] {
  const n = norm(name);
  const full = people.filter((p) => norm(fullName(p)) === n);
  if (full.length) return full;
  if (n.includes(" ")) return [];
  return people.filter((p) => norm(p.firstName) === n);
}

const TRAVELLER_QUESTION = /^(?:Which |I could not find |是哪位 |在你的组织里找不到 )/;

/** People by full name, for a scan of the text's word pairs and triples. */
function byFullName(people: PartyPerson[]): Map<string, PartyPerson[]> {
  const map = new Map<string, PartyPerson[]>();
  for (const person of people) {
    const key = norm(fullName(person));
    const list = map.get(key);
    if (list) list.push(person); else map.set(key, [person]);
  }
  return map;
}

/** Full names written in a text (two to four words), longest first at each place. */
function fullNamesIn(text: string, names: Map<string, PartyPerson[]>): Array<{ name: string; matches: PartyPerson[] }> {
  const words = tokens(text).filter((t) => t.word !== "&");
  const out: Array<{ name: string; matches: PartyPerson[] }> = [];
  for (let i = 0; i < words.length; i += 1) {
    for (const size of [4, 3, 2]) {
      const slice = words.slice(i, i + size);
      if (slice.length < size) continue;
      const matches = names.get(norm(slice.map((t) => t.word).join(" ")));
      if (!matches) continue;
      out.push({ name: slice.map((t) => t.word).join(" "), matches });
      i += size - 1;
      break;
    }
  }
  return out;
}

/** Narrow people who share a name by a department or e-mail written in the text. */
function narrow(matches: PartyPerson[], text: string): PartyPerson[] {
  const lower = text.toLowerCase();
  const byEmail = matches.filter((p) => p.email && lower.includes(p.email.toLowerCase()));
  if (byEmail.length) return byEmail;
  const byDepartment = matches.filter((p) => p.department && lower.includes(p.department.toLowerCase()));
  return byDepartment.length ? byDepartment : matches;
}
const LEAVE_OUT = /\b(?:leave (?:\w+ )?out|skip (?:\w+)|without \w+|never ?mind|no one else|nobody else|just me|only me|remove \w+)\b/i;

/**
 * The party across the conversation. `people` are the organisation's active
 * people other than the requester; `self` is the requester's own names, so
 * "me" written as a name is not asked about.
 */
export function partyFromTurns(turns: PartyTurn[], people: PartyPerson[], self?: PartyPerson): Party {
  const named: string[] = [];
  let unresolved: Party["unresolved"] = [];
  let count: number | undefined;
  let stated = false;
  let previous = "";
  const add = (person: PartyPerson) => { if (!named.includes(person.id)) named.push(person.id); };
  const names = byFullName(people);
  // A department written in an answer ("the one in Sales") is not a person.
  const departmentWords = new Set(people.flatMap((p) => norm(p.department ?? "").split(/[^\p{L}]+/u)).filter((w) => w.length > 1));
  for (const turn of turns) {
    if (turn.role === "assistant") { previous = turn.content; continue; }
    const text = turn.content;
    const answering = TRAVELLER_QUESTION.test(previous) && unresolved.length > 0;
    if (answering && LEAVE_OUT.test(text)) {
      if (count !== undefined) count = Math.max(1, count - unresolved.length);
      unresolved = [];
      stated = true;
      continue;
    }
    const said = readCount(text);
    if (said !== undefined) { count = said; stated = true; }
    // Full names of colleagues anywhere in the text. A full name two people
    // share is asked about, unless a department or e-mail settles it.
    const seen = new Set<string>();
    const fresh: Party["unresolved"] = [];
    for (const written of fullNamesIn(text, names)) {
      const matches = narrow(written.matches, text);
      seen.add(norm(written.name));
      seen.add(norm(written.name.split(" ")[0]));
      stated = true;
      if (matches.length === 1) add(matches[0]);
      else fresh.push({ name: written.name, matches });
    }
    // An answer naming only a department or e-mail settles an open question.
    if (answering && !fresh.length && !seen.size) {
      for (const open of unresolved) {
        if (open.matches.length < 2) continue;
        const left = narrow(open.matches, text);
        if (left.length === 1) { add(left[0]); seen.add(norm(open.name)); stated = true; }
      }
    }
    const unknown: Candidate[] = [];
    for (const candidate of candidates(text, answering)) {
      const key = norm(candidate.name);
      if (seen.has(key) || [...seen].some((s) => s.startsWith(`${key} `))) continue;
      if (self && (key === norm(self.firstName) || key === norm(fullName(self)))) continue;
      const matches = narrow(resolve(candidate.name, people), text);
      if (matches.length === 1) { add(matches[0]); seen.add(key); stated = true; continue; }
      if (matches.length === 0) {
        if (candidate.name.split(" ").every((w) => departmentWords.has(norm(w)))) continue;
        unknown.push(candidate);
        continue;
      }
      stated = true;
      fresh.push({ name: candidate.name, matches });
    }
    // A name nobody has is asked about only when the text is plainly about who
    // travels: "me and X", "add X", a party of more than one, or a list that
    // also names a colleague ("with Ayesha Patel and Bongani").
    const partyText = (count ?? 1) > 1 || seen.size > 0 || fresh.length > 0 || /\bof us\b|\bme and\b|\band (?:i|me)\b/i.test(text);
    for (const candidate of unknown) {
      if (!(candidate.travels || partyText)) continue;
      stated = true;
      fresh.push({ name: candidate.name, matches: [] });
    }
    if (answering) {
      // An answer replaces the open questions it settles.
      unresolved = fresh.length ? fresh : unresolved.filter((u) => !named.some((id) => u.matches.some((m) => m.id === id)));
      if (!fresh.length && unresolved.length && named.length) unresolved = [];
    } else {
      for (const item of fresh) if (!unresolved.some((u) => norm(u.name) === norm(item.name))) unresolved.push(item);
    }
  }
  const total = Math.min(MAX_PARTY, Math.max(count ?? 1, 1 + named.length + unresolved.length));
  return { total, namedIds: named, unnamed: Math.max(0, total - 1 - named.length - unresolved.length), unresolved, stated };
}

/** A question lists at most this many people; past that it asks for the full name. */
const QUESTION_OPTIONS = 5;

/** The question for the first name that did not resolve; null when all did. */
export function partyQuestion(party: Party, zh = false): string | null {
  const open = party.unresolved[0];
  if (!open) return null;
  if (open.matches.length > QUESTION_OPTIONS) {
    return zh
      ? `是哪位 ${open.name}？你的组织里有 ${open.matches.length} 人叫这个名字。请写出全名，如有同名请再写部门或邮箱。`
      : `Which ${open.name}? ${open.matches.length} people in your organisation have that name. Give their full name, and their department or e-mail if two people share it.`;
  }
  if (open.matches.length > 1) {
    const sameName = open.matches.every((p) => norm(fullName(p)) === norm(fullName(open.matches[0])));
    const options = open.matches.map((p) => {
      const label = sameName ? (p.department ?? p.email ?? p.id) : `${fullName(p)}${p.department ? ` (${p.department})` : ""}`;
      return sameName && p.email && open.matches.filter((q) => q.department === p.department).length > 1 ? `${label}, ${p.email}` : label;
    });
    const list = options.length === 2 ? options.join(zh ? " 还是 " : " or ") : `${options.slice(0, -1).join(", ")}${zh ? " 还是 " : " or "}${options.at(-1)}`;
    if (sameName) {
      return zh ? `是哪位 ${open.name}？共有 ${open.matches.length} 位：${list}。请说部门或邮箱。` : `Which ${open.name}? There are ${open.matches.length}: ${list}. Say the department or e-mail.`;
    }
    return zh ? `是哪位 ${open.name}：${list}？` : `Which ${open.name}: ${list}?`;
  }
  return zh
    ? `在你的组织里找不到 ${open.name}。请写出 Safiri 中的全名，或者说“不带他/她”。`
    : `I could not find ${open.name} in your organisation. Give their full name as it is in Safiri, or say "leave them out".`;
}
