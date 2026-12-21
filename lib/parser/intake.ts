/**
 * Bounded, local reading of travel dates, nights and purpose from a brief.
 * No model and no network: a fixed grammar of the phrases people actually
 * type ("3 November", "Nov 3", "3/11", "the 5th", "from 3 to 5 November",
 * "for two nights", "next Tuesday", "tomorrow", ISO dates, and the Chinese
 * forms the demo already read). Relative phrases resolve against `today`,
 * which callers take from the business clock.
 */

const DAY = 86_400_000;

export type DateRole = "start" | "end";

export interface DateMention {
  index: number;
  /** YYYY-MM-DD; absent for a bare day of the month ("the 5th") until resolved. */
  date?: string;
  /** Day of month for a bare "the 5th" / "5号". */
  day?: number;
  role?: DateRole;
  /** Weekday names roll forward past an earlier mention. */
  weekday?: boolean;
  /** No year was written: the next occurrence on or after today was taken. */
  yearInferred?: boolean;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const ORD = "(?:st|nd|rd|th)?";
const WORD_NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const valid = (y: number, m: number, d: number) => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(`${ymd(y, m, d)}T00:00:00Z`);
  return Number.isFinite(t.getTime()) && t.toISOString().startsWith(ymd(y, m, d));
};
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** The next occurrence of day/month on or after today; null if no such date. */
function nextOccurrence(today: string, month: number, day: number): string | null {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year + 1, year + 2, year + 3, year + 4]) {
    if (valid(y, month, day) && ymd(y, month, day) >= today) return ymd(y, month, day);
  }
  return null;
}

/** The first date on or after `anchor` whose day of month is `day`. */
export function resolveDayOfMonth(anchor: string, day: number): string | null {
  if (day < 1 || day > 31) return null;
  let y = Number(anchor.slice(0, 4));
  let m = Number(anchor.slice(5, 7));
  for (let i = 0; i < 13; i++) {
    if (valid(y, m, day) && ymd(y, m, day) >= anchor) return ymd(y, m, day);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return null;
}

const END_CUE = /(?:\b(?:back|return(?:ing)?|returns|home|until|till|til|through|thru)\b|回程|返回|回来|回|返)[^.;,，。]{0,24}$/i;
const START_CUE = /(?:\b(?:depart(?:ing|ure)?|leav(?:e|ing)|fly(?:ing)?(?:\s+out)?|go(?:ing)?|travel(?:ling|ing)?|arriv(?:e|ing)|outbound|starting|start|from)\b|出发|去)[^.;,，。]{0,16}$/i;

function roleFromContext(text: string, index: number): DateRole | undefined {
  const before = text.slice(Math.max(0, index - 40), index);
  if (END_CUE.test(before)) return "end";
  if (START_CUE.test(before)) return "start";
  return undefined;
}

/** Every date phrase in `text`, in order of appearance. `today` is YYYY-MM-DD. */
export function findDates(text: string, today: string): DateMention[] {
  const found: DateMention[] = [];
  const taken: Array<[number, number]> = [];
  const free = (start: number, end: number) => taken.every(([a, b]) => end <= a || start >= b);
  const take = (start: number, end: number) => taken.push([start, end]);
  const each = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    for (const m of text.matchAll(re)) {
      if (!free(m.index!, m.index! + m[0].length)) continue;
      fn(m as RegExpExecArray);
    }
  };
  const absolute = (index: number, y: number | undefined, month: number, day: number, role?: DateRole) => {
    const date = y ? (valid(y, month, day) ? ymd(y, month, day) : null) : nextOccurrence(today, month, day);
    if (!date) return false;
    found.push({ index, date, role: role ?? roleFromContext(text, index), yearInferred: !y });
    return true;
  };

  // ISO dates.
  each(/\b(20\d{2})-(\d{2})-(\d{2})\b/g, (m) => {
    if (absolute(m.index!, Number(m[1]), Number(m[2]), Number(m[3]))) take(m.index!, m.index! + m[0].length);
  });
  // Ranges: "from 3 to 5 November", "3-5 Nov", "3 to 5 November 2026", "Nov 3-5".
  each(new RegExp(`\\b(?:from\\s+)?(?:the\\s+)?(\\d{1,2})${ORD}\\s*(?:to|-|–|until|till|and)\\s*(?:the\\s+)?(\\d{1,2})${ORD}\\s+(?:of\\s+)?${MONTH_RE}(?:,?\\s+(20\\d{2}))?\\b`, "gi"), (m) => {
    const month = MONTHS[m[3].toLowerCase().replace(".", "")];
    const year = m[4] ? Number(m[4]) : undefined;
    const end = year ? ymd(year, month, Number(m[2])) : nextOccurrence(today, month, Number(m[2]));
    if (!end || (year && !valid(year, month, Number(m[2])))) return;
    // The start is in the same month as the end, or the month before when its day is later.
    let start: string | null = null;
    const ey = Number(end.slice(0, 4));
    if (Number(m[1]) <= Number(m[2]) && valid(ey, month, Number(m[1]))) start = ymd(ey, month, Number(m[1]));
    else {
      const pm = month === 1 ? 12 : month - 1;
      const py = month === 1 ? ey - 1 : ey;
      if (valid(py, pm, Number(m[1]))) start = ymd(py, pm, Number(m[1]));
    }
    if (!start) return;
    found.push({ index: m.index!, date: start, role: "start", yearInferred: !year });
    found.push({ index: m.index! + m[0].length - 1, date: end, role: "end", yearInferred: !year });
    take(m.index!, m.index! + m[0].length);
  });
  each(new RegExp(`\\b(?:from\\s+)?${MONTH_RE}\\s+(\\d{1,2})${ORD}\\s*(?:to|-|–|until|till)\\s*(\\d{1,2})${ORD}(?:,?\\s+(20\\d{2}))?\\b`, "gi"), (m) => {
    const month = MONTHS[m[1].toLowerCase().replace(".", "")];
    const year = m[4] ? Number(m[4]) : undefined;
    const start = year ? ymd(year, month, Number(m[2])) : nextOccurrence(today, month, Number(m[2]));
    if (!start || Number(m[3]) < Number(m[2]) || !valid(Number(start.slice(0, 4)), month, Number(m[3]))) return;
    found.push({ index: m.index!, date: start, role: "start", yearInferred: !year });
    found.push({ index: m.index! + m[0].length - 1, date: ymd(Number(start.slice(0, 4)), month, Number(m[3])), role: "end", yearInferred: !year });
    take(m.index!, m.index! + m[0].length);
  });
  // "3 November", "3rd of Nov 2026".
  each(new RegExp(`\\b(\\d{1,2})${ORD}\\s+(?:of\\s+)?${MONTH_RE}(?:,?\\s+(20\\d{2}))?\\b`, "gi"), (m) => {
    if (absolute(m.index!, m[3] ? Number(m[3]) : undefined, MONTHS[m[2].toLowerCase().replace(".", "")], Number(m[1]))) take(m.index!, m.index! + m[0].length);
  });
  // "Nov 3", "November 3rd, 2026".
  each(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})${ORD}(?:,?\\s+(20\\d{2}))?\\b`, "gi"), (m) => {
    if (absolute(m.index!, m[3] ? Number(m[3]) : undefined, MONTHS[m[1].toLowerCase().replace(".", "")], Number(m[2]))) take(m.index!, m.index! + m[0].length);
  });
  // "3/11" or "3/11/2026": day first, as written in South Africa and the UK.
  each(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?(?![\d/])/g, (m) => {
    if (absolute(m.index!, m[3] ? Number(m[3]) : undefined, Number(m[2]), Number(m[1]))) take(m.index!, m.index! + m[0].length);
  });
  // Chinese "11月3日" / "11月3号".
  each(/(?:(20\d{2})年)?(\d{1,2})月(\d{1,2})[日号]/g, (m) => {
    if (absolute(m.index!, m[1] ? Number(m[1]) : undefined, Number(m[2]), Number(m[3]))) take(m.index!, m.index! + m[0].length);
  });
  // A bare day of the month: "the 5th", "on the 5th", "5号".
  each(/\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b|\b(\d{1,2})(?:st|nd|rd|th)\b(?!\s*(?:floor|time|night|day|person|traveller|row))|(?<![\d月])(\d{1,2})[日号](?!\s*(?:晚|人))/gi, (m) => {
    const day = Number(m[1] ?? m[2] ?? m[3]);
    if (day < 1 || day > 31) return;
    found.push({ index: m.index!, day, role: roleFromContext(text, m.index!) });
    take(m.index!, m.index! + m[0].length);
  });

  // Relative words.
  const base = Date.parse(`${today}T00:00:00Z`);
  const dow = new Date(base).getUTCDay();
  const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const relative = /\b(?:the\s+)?day after tomorrow\b|\btomorrow\b|\btoday\b|\btonight\b|后天|明天|今天|\b(?:(next|this|coming)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\b|(下周|下星期|本周|这周|周|星期)([一二三四五六日天])/gi;
  each(relative, (m) => {
    const token = m[0].toLowerCase();
    let days: number;
    let weekday = false;
    if (/day after|后天/.test(token)) days = 2;
    else if (/tomorrow|明天/.test(token)) days = 1;
    else if (/today|tonight|今天/.test(token)) days = 0;
    else {
      weekday = true;
      const target = m[4] ? "日一二三四五六".indexOf(m[4] === "天" ? "日" : m[4]) : weekdays.indexOf(m[2].toLowerCase().slice(0, 3));
      days = (target - dow + 7) % 7;
      if (days === 0) days = 7;
      // "next Tuesday" and 下周二 mean that day in the following calendar week.
      if ((m[1] && m[1].toLowerCase() === "next") || /^下/.test(m[3] ?? "")) {
        const mondayOffset = (dow + 6) % 7;
        days = 7 - mondayOffset + (target + 6) % 7;
      }
    }
    found.push({ index: m.index!, date: addDays(today, days), weekday, role: roleFromContext(text, m.index!) });
    take(m.index!, m.index! + m[0].length);
  });

  found.sort((a, b) => a.index - b.index);
  for (let i = 1; i < found.length; i++) {
    const prev = found[i - 1].date;
    if (found[i].weekday && found[i].date && prev && found[i].date! < prev) found[i].date = addDays(found[i].date!, 7);
  }
  return found;
}

/** "for two nights", "3 nights", "overnight", "住两晚". */
export function findNights(text: string): number | undefined {
  const m = /\b(?:for\s+)?(a|an|one|single|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|\d{1,3})\s+nights?\b|(?:住|入住)?([一二两三四五六七八九十\d]+)晚/i.exec(text);
  if (m) {
    const raw = (m[1] ?? m[2]).toLowerCase();
    const n = Number(raw) || WORD_NUMBERS[raw];
    if (n > 0 && n < 366) return n;
  }
  if (/\bovernight\b|过夜/i.test(text)) return 1;
  return undefined;
}

const PURPOSE_VERBS = "meet|meeting|attend|visit|see|present|run|join|deliver|sign|negotiate|inspect|audit|train|support|review|discuss|close|pitch|interview|install|open|launch|speak|host|lead|kick off";
const PURPOSE_STOP = /\s*(?:[,.;!?]|\band\s+(?:back|return|come|coming|fly|then)\b|\b(?:coming|returning|return|back|flying|leaving|departing|from|on|next|this|tomorrow|today|until|till|by|before|after|for\s+(?:a|an|one|two|three|four|five|six|seven|\d+)\s+(?:nights?|days?|people|colleagues|travellers|travelers))\b|$)/i;

/** The reason for the trip, without the dates, places or durations around it. */
export function extractPurpose(text: string): string | undefined {
  const clean = (raw: string) => {
    const stop = PURPOSE_STOP.exec(raw);
    const cut = (stop ? raw.slice(0, stop.index) : raw).trim().replace(/\s+/g, " ");
    if (cut.split(" ").length < 2 && !/^[\u3400-\u9fff]/.test(cut)) return undefined;
    return cut.length > 80 ? undefined : cut;
  };
  const verb = new RegExp(`\\b(?:to|in order to|so (?:that )?I can)\\s+((?:${PURPOSE_VERBS})\\b.*)`, "i").exec(text);
  if (verb) {
    const value = clean(verb[1]);
    if (value) return value[0].toUpperCase() + value.slice(1);
  }
  const forPhrase = /\bfor\s+((?:a|an|the|our|my)\s+(?!(?:couple|few|night|nights|day|days|week|weeks)\b)[a-z][^,.;]*)/i.exec(text);
  if (forPhrase) {
    const value = clean(forPhrase[1]);
    const bare = value?.replace(/^(?:a|an|the|our|my)\s+/i, "");
    if (bare && !/\d/.test(bare)) return bare[0].toUpperCase() + bare.slice(1);
  }
  const zh = /(参加|拜访|会见|出席|洽谈|培训|审计|考察)([^，。,.；;\d]{1,20})/.exec(text);
  if (zh) return `${zh[1]}${zh[2]}`.replace(/[到前回返].*$/, "").trim();
  return undefined;
}

const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Tuesday 3 November 2026" / "2026年11月3日（周二）". Never an ISO date. */
export function humanDate(value: string, zh = false): string {
  const d = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return value;
  if (zh) return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日（周${"日一二三四五六"[d.getUTCDay()]}）`;
  return `${LONG_DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${LONG_MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "3 – 5 November 2026", "30 November – 2 December 2026", one day: "3 November 2026". */
export function humanDateRange(start: string, end: string, zh = false): string {
  const a = new Date(`${start.slice(0, 10)}T12:00:00Z`);
  const b = new Date(`${end.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return `${start} – ${end}`;
  if (zh) {
    const f = (d: Date) => `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
    return start.slice(0, 10) === end.slice(0, 10) ? `${a.getUTCFullYear()}年${f(a)}` : `${a.getUTCFullYear()}年${f(a)}至${b.getUTCFullYear() !== a.getUTCFullYear() ? `${b.getUTCFullYear()}年` : ""}${f(b)}`;
  }
  const m = (d: Date) => LONG_MONTHS[d.getUTCMonth()];
  if (start.slice(0, 10) === end.slice(0, 10)) return `${a.getUTCDate()} ${m(a)} ${a.getUTCFullYear()}`;
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${a.getUTCDate()} ${m(a)} ${a.getUTCFullYear()} – ${b.getUTCDate()} ${m(b)} ${b.getUTCFullYear()}`;
  if (a.getUTCMonth() !== b.getUTCMonth()) return `${a.getUTCDate()} ${m(a)} – ${b.getUTCDate()} ${m(b)} ${b.getUTCFullYear()}`;
  return `${a.getUTCDate()} – ${b.getUTCDate()} ${m(b)} ${b.getUTCFullYear()}`;
}

/** "1 traveller", "5 travellers" — never "(s)". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
