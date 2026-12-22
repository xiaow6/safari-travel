/** Local planning uses the same inventory, tools and stage contracts as live AI. */
import { CITIES, resolveCity } from "../agents/inventory-gen";
import { cityMentions } from "../parser/cities";
import { partyFromTurns, partyQuestion, readCount, type PartyPerson } from "../parser/party";
import { callTool } from "../agents/tools";
import { db } from "../db/store";
import { findDates, findNights, extractPurpose, resolveDayOfMonth, humanDate, humanDateRange, plural, type DateMention } from "../parser/intake";
import { RULE_LABELS } from "../policy/rules";
import { needsReservation } from "../providers/fulfilment";
import { businessNowMs } from "./clock";
import { partySize } from "./party-size";
import { approvalKind } from "./approval";
import { justificationOf } from "../policy/justification";
import type { AiToolCall, Trip } from "../db/schema";
import type { BriefParseResult, BriefTurn, ParsedBrief } from "./runner";
import type { StageSpec } from "./stages";

const DAY = 86_400_000;
const iso = (date: Date) => `${date.toISOString().slice(0, 10)}T09:00:00.000Z`;

const dayOf = (value: string) => value.slice(0, 10);

/** Context the intake needs from the requester; read defensively. */
export interface BriefContext {
  /** The requester's base city (user field, else the organisation default). */
  baseCity?: string;
  /** Active people of the requester's organisation other than the requester, for names (round 12 Z2). */
  people?: PartyPerson[];
  /** The requester, so their own name is not read as a colleague. */
  self?: PartyPerson;
}

/** Who travels, from the conversation, when the organisation's people are known (round 12 Z2). */
export function applyParty(result: BriefParseResult, turns: BriefTurn[], context: BriefContext, zh: boolean): BriefParseResult {
  if (!context.people) return result;
  const party = partyFromTurns(turns, context.people, context.self);
  const brief = { ...result.brief, paxCount: party.total, party: { namedIds: party.namedIds, unnamed: party.unnamed } };
  const question = partyQuestion(party, zh);
  if (!question) return { ...result, brief };
  if (result.status === "needs-clarification") return { ...result, brief, missing: [...result.missing, "travellers"] };
  return { status: "needs-clarification", question, missing: ["travellers"], brief };
}

/** The base city of a user: User.baseCity, else Organization.defaultBaseCity, if it names a known city. */
export function baseCityFor(userId: string | undefined): string | undefined {
  if (!userId) return undefined;
  const user = db.state.users.find((u) => u.id === userId) as (Record<string, unknown> & { orgId?: string }) | undefined;
  if (!user) return undefined;
  const org = db.state.organizations?.find((o) => o.id === user.orgId) as Record<string, unknown> | undefined;
  for (const raw of [user.baseCity, org?.defaultBaseCity]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    // Exact names, codes and aliases only: a stored value is never guessed at.
    const value = raw.trim().toLowerCase();
    const city = CITIES.find((c) => c.iata.toLowerCase() === value || c.name.toLowerCase() === value || c.aliases.includes(value));
    if (city) return city.name;
  }
  return undefined;
}

const RETURN_QUESTION = /when are you returning|return date|哪天返回/i;
const DEPART_QUESTION = /when are you departing|departure date|哪天出发/i;

/** A bounded, explicit intake parser; unknown requirements remain questions. */
export function parseDemoBrief(turns: BriefTurn[], now: Date = new Date(businessNowMs()), context: BriefContext = {}): BriefParseResult {
  const brief: ParsedBrief = { paxCount: 1 };
  const today = now.toISOString().slice(0, 10);
  let previousQuestion = "";
  let originFromBase = false;
  const chinese = turns.some((t) => t.role === "user" && /[\u3400-\u9fff]/.test(t.content));
  for (const turn of turns) {
    if (turn.role === "assistant") { previousQuestion = turn.content; continue; }
    const text = turn.content.trim();
    const cities = cityMentions(text);
    const from = cities.find((m) => /(?:\bfrom\s*|从)\s*$/i.test(text.slice(0, m.index)));
    const to = cities.find((m) => m !== from && /(?:\bto\s*|到|去|前往)\s*$/i.test(text.slice(0, m.index)))
      ?? cities.find((m) => m !== from && /\b(?:be|been|meet(?:ing)?|visit(?:ing)?|stay(?:ing)?)?\s*in\s*$/i.test(text.slice(0, m.index)));
    // With a departure city named, the other city is where they go, whatever the order.
    const other = from && !to ? cities.find((m) => m !== from) : undefined;
    if (from) { brief.origin = from.city.name; originFromBase = false; }
    if (to && to !== from) brief.destination = to.city.name;
    else if (other) brief.destination = other.city.name;
    else if (cities.length >= 2) {
      brief.origin = cities[0].city.name;
      brief.destination = cities[1].city.name;
      originFromBase = false;
    } else if (cities.length === 1 && !from) {
      if (/departure city|departing from|fly you from|出发城市|从哪个城市出发/i.test(previousQuestion) && (!brief.origin || originFromBase) && brief.destination) {
        brief.origin = cities[0].city.name;
        originFromBase = false;
      } else if (!/(?:return|back|回|返回)/i.test(text) || !brief.destination) brief.destination = cities[0].city.name;
    }

    // Dates: explicit roles first, then the order they were written in.
    const mentions = findDates(text, today);
    let turnStart: string | undefined;
    let turnEnd: string | undefined;
    const unroled: DateMention[] = [];
    for (const m of mentions) {
      if (m.date === undefined) continue;
      if (m.role === "start" && !turnStart) turnStart = m.date;
      else if (m.role === "end" && !turnEnd) turnEnd = m.date;
      else unroled.push(m);
    }
    const asksReturn = RETURN_QUESTION.test(previousQuestion);
    for (const m of unroled) {
      if (!turnStart && !(asksReturn && brief.startDate) && !(turnEnd === undefined && brief.startDate && !turnStart && /return|back|返|回程/i.test(text))) turnStart = m.date;
      else if (!turnEnd) turnEnd = m.date;
    }
    if (turnStart) brief.startDate = iso(new Date(`${turnStart}T00:00:00Z`));
    // A bare day of the month counts from the departure date (or today).
    for (const m of mentions) {
      if (m.day === undefined) continue;
      const anchor = brief.startDate ? dayOf(brief.startDate) : today;
      const date = resolveDayOfMonth(anchor, m.day);
      if (!date) continue;
      const wantsEnd = m.role === "end" || (m.role !== "start" && (Boolean(brief.startDate) && (turnStart !== undefined || asksReturn || /return|back|返|回程/i.test(text))));
      if (wantsEnd && !turnEnd) turnEnd = date;
      else if (!wantsEnd && !turnStart) { turnStart = date; brief.startDate = iso(new Date(`${date}T00:00:00Z`)); }
    }
    if (turnEnd) {
      // A written date without a year that falls before departure means the next year's.
      let end = turnEnd;
      if (brief.startDate && end < dayOf(brief.startDate)) {
        const bumped = `${Number(end.slice(0, 4)) + 1}${end.slice(4)}`;
        if (mentions.some((m) => m.date === turnEnd && m.yearInferred)) end = bumped;
      }
      brief.endDate = iso(new Date(`${end}T00:00:00Z`));
    }
    if (brief.startDate && /same[ -]day|day[ -]trip|当天|当日|一日往返|一日游/i.test(text)) brief.endDate = brief.startDate;
    const nights = findNights(text);
    if (brief.startDate && nights && !turnEnd) brief.endDate = iso(new Date(Date.parse(brief.startDate) + nights * DAY));

    const pax = readCount(text);
    if (pax) brief.paxCount = pax;
    const arrival = /(?:arrive|arrival|by|before)\s*(?:by\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?!\s*(?:st|nd|rd|th|\/|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|[a-z]))|(?:下午|晚上)([一二三四五六七八九十\d]+)点(?:前)?(?:到|抵达)/i.exec(text);
    if (arrival?.[1]) {
      let hour = Number(arrival[1]);
      if (arrival[3]?.toLowerCase() === "pm" && hour < 12) hour += 12;
      if (hour < 24) brief.arriveByLocal = `${String(hour).padStart(2, "0")}:${arrival[2] ?? "00"}`;
    } else if (arrival?.[4]) {
      const raw = arrival[4];
      let hour = Number(raw) || ({ 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 } as Record<string, number>)[raw];
      if (hour < 12) hour += 12;
      if (hour < 24) brief.arriveByLocal = `${String(hour).padStart(2, "0")}:00`;
    }
    const timeReply = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text);
    if (timeReply && /arrival time|到达时间/i.test(previousQuestion)) brief.arriveByLocal = `${timeReply[1].padStart(2, "0")}:${timeReply[2]}`;
    if (/no arrival (?:time|constraint)|remove.*arrival|取消.*到达|不限.*到达/i.test(text)) brief.arriveByLocal = undefined;
    brief.notes = turns.filter((t) => t.role === "user").map((t) => t.content).join("\n");
    brief.purpose ??= extractPurpose(text);
  }
  brief.purpose ??= chinese ? "商务差旅" : "Business travel";

  // The requester's base city stands in for an unstated departure city.
  if (!brief.origin && context.baseCity && context.baseCity !== brief.destination) {
    brief.origin = context.baseCity;
    originFromBase = true;
  }
  if (originFromBase) brief.originFromBase = true;

  const missing: string[] = [];
  if (!brief.destination) missing.push("destination");
  if (!brief.origin) missing.push("origin");
  if (!brief.startDate) missing.push("startDate");
  if (!brief.endDate) missing.push("endDate");
  if (brief.startDate && brief.endDate && Date.parse(brief.endDate) < Date.parse(brief.startDate)) missing.push("endDate");
  if (brief.destination && brief.origin === brief.destination) missing.unshift("origin");
  const understood = understoodText(brief, chinese);
  if (missing.length) {
    const questions: Record<string, [string, string]> = {
      destination: ["Where are you travelling? Try Cape Town, Durban, Nairobi, London or Shanghai.", "你要去哪个城市？例如开普敦、德班、内罗毕、伦敦或上海。"],
      origin: ["Which city are you departing from?", "你从哪个城市出发？"],
      startDate: ["When are you departing? You can say 3 November, Nov 3, tomorrow or next Tuesday.", "你哪天出发？可以说“11月3日”“明天”或“下周二”。"],
      endDate: ["When are you returning? Say a date such as the 5th, or for two nights, or same-day return.", "你哪天返回？可以说“5号”“住两晚”或“当天往返”。"],
    };
    const ask = questions[missing[0]][chinese ? 1 : 0];
    const question = understood ? `${understood}${chinese ? "" : " "}${ask}` : ask;
    return applyParty({ status: "needs-clarification", question, missing, brief }, turns, context, chinese);
  }
  return applyParty({ status: "complete", brief }, turns, context, chinese);
}

/** What the intake has understood so far, in plain words ("" when nothing yet). */
export function understoodText(brief: ParsedBrief, zh = false): string {
  const parts: string[] = [];
  if (zh) {
    if (brief.destination) parts.push(`去${brief.destination}`);
    if (brief.origin) parts.push(brief.originFromBase ? `从你的常驻城市${brief.origin}出发（如需更改请告诉我）` : `从${brief.origin}出发`);
    if (brief.startDate && brief.endDate && brief.endDate >= brief.startDate) parts.push(dayOf(brief.startDate) === dayOf(brief.endDate) ? `${humanDate(brief.startDate, true)}当天往返` : humanDateRange(brief.startDate, brief.endDate, true));
    else if (brief.startDate) parts.push(`${humanDate(brief.startDate, true)}出发`);
    return parts.length ? `已记录：${parts.join("，")}。` : "";
  }
  if (brief.destination) parts.push(`to ${brief.destination}`);
  if (brief.origin) parts.push(brief.originFromBase ? `from ${brief.origin} (your base city; tell me if you are leaving from somewhere else)` : `from ${brief.origin}`);
  if (brief.startDate && brief.endDate && brief.endDate >= brief.startDate) parts.push(dayOf(brief.startDate) === dayOf(brief.endDate) ? `on ${humanDate(brief.startDate)}, back the same day` : `${humanDate(brief.startDate)} to ${humanDate(brief.endDate)}`);
  else if (brief.startDate) parts.push(`departing ${humanDate(brief.startDate)}`);
  return parts.length ? `Got it: ${parts.join(", ")}.` : "";
}

/** Trip-total rules are judged on the whole cart; an option is in policy when its own rules pass. */
const TOTAL_RULES = new Set(["R01-budget", "R02-tier-cap"]);
function offerInPolicy(offer: Record<string, any>): boolean {
  const results = offer.policy?.results as Array<{ ruleId: string; outcome: string }> | undefined;
  if (!results) return true;
  return results.every((r) => TOTAL_RULES.has(r.ruleId) || r.outcome === "within");
}
function cheapest<T extends Record<string, any>>(offers: T[], field: string): T | undefined {
  // Stable: equal prices keep the search's preferred order.
  return offers.reduce<T | undefined>((best, offer) => (best === undefined || Number(offer[field]) < Number(best[field]) ? offer : best), undefined);
}

/**
 * A direct flight is chosen over a cheaper one with stops when it is in
 * policy and costs at most this much more per traveller: 15% of the cheaper
 * fare or R 500, whichever is larger (round 12 Z5).
 */
export const DIRECT_FLIGHT_MARGIN = { share: 0.15, zar: 500 } as const;

const isDirect = (fare: Record<string, any>) => Number(fare.stops ?? 0) === 0;

/**
 * The default fare among in-policy options: `preferred` (the cheapest
 * outbound, the best-timed return), unless it has stops and a direct fare is
 * within DIRECT_FLIGHT_MARGIN of it. Fares keep their order otherwise.
 */
export function preferDirect<T extends Record<string, any>>(preferred: T | undefined, inPolicy: T[], paxCount: number): T | undefined {
  if (!preferred || isDirect(preferred)) return preferred;
  const each = (fare: T) => Number(fare.totalForPaxZar) / Math.max(1, paxCount);
  const limit = each(preferred) + Math.max(each(preferred) * DIRECT_FLIGHT_MARGIN.share, DIRECT_FLIGHT_MARGIN.zar);
  const direct = inPolicy.filter((fare) => isDirect(fare) && each(fare) <= limit);
  return (preferred === cheapest(inPolicy, "totalForPaxZar") ? cheapest(direct, "totalForPaxZar") : direct[0]) ?? preferred;
}

const wholeRand = (amount: number) => `R ${Math.round(amount).toLocaleString("en-ZA")}`;

/** The name of whoever holds a workflow step, as routed at submission. */
function stepName(trip: Trip, key: "approve" | "finance-approve"): string | undefined {
  return trip.approvalWorkflow?.steps.find((step) => step.key === key)?.actorName || undefined;
}

const esc = (s: unknown) => String(s).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
type RecordValue = Record<string, any>;

/** Expense totals represent the current trip claim; personal items are excluded. */
export function syncExpenseTotal(trip: Trip): number {
  trip.totalZar = db.state.receipts
    .filter((receipt) => receipt.tripId === trip.id && receipt.resolution !== "personal")
    .reduce((sum, receipt) => sum + receipt.amountZar, 0);
  return trip.totalZar;
}

export async function runDemoStage(trip: Trip, stage: StageSpec, actorId: string): Promise<{ dsl: string; toolCalls: AiToolCall[] }> {
  if (trip.pipeline === "expense") syncExpenseTotal(trip);
  const toolCalls: AiToolCall[] = [];
  const invoke = async (fn: string, args: Record<string, unknown>): Promise<RecordValue> => {
    const call = await callTool(fn, args, { actorId, tripId: trip.id });
    toolCalls.push({ fn, args, result: call.result ?? { error: call.error }, ok: call.ok, ms: call.ms });
    const result = (call.result ?? {}) as RecordValue;
    if (!call.ok || result.error) throw new Error(String(call.error ?? result.error));
    return result;
  };
  const zh = /[\u3400-\u9fff]/.test(trip.initialPrompt ?? "");
  const say = (en: string, cn: string) => zh ? cn : en;
  const total = '<safiri:data path="trip.totalZar" format="zar"/>';
  const destination = '<safiri:data path="trip.destination" format="raw"/>';
  let narrative = "";

  if (stage.key === "plan") {
    if (trip.bookings.length === 0) {
      const from = resolveCity(trip.origin)?.iata;
      const to = resolveCity(trip.destination)?.iata;
      if (!from || !to || from === to) throw new Error("Please provide two supported, different cities.");
      const paxCount = partySize(trip);
      const cabin = /biz|business class|商务舱/i.test(trip.initialPrompt ?? "") ? "biz" : "eco";
      const flights: RecordValue[] = [];
      for (const [origin, target, date] of [[from, to, trip.startDate], [to, from, trip.endDate]]) {
        const result = await invoke("search_flights", { from: origin, to: target, paxCount, cabin, date: date.slice(0, 10) });
        const outbound = flights.length === 0;
        const minutes = (time: string) => Number(time.split(":")[0]) * 60 + Number(time.split(":")[1]);
        const fares = (result.fares ?? []).filter((fare: RecordValue) => {
          if (fare.seatsAvailable < paxCount) return false;
          if (outbound && trip.brief?.arriveByLocal && minutes(fare.arrTime) > minutes(trip.brief.arriveByLocal)) return false;
          if (!outbound && trip.startDate.slice(0, 10) === trip.endDate.slice(0, 10) && minutes(fare.depTime) < minutes(flights[0].arrTime) + 120) return false;
          return true;
        });
        // Prefer a useful evening return, especially for same-day meetings.
        if (!outbound) fares.sort((a: RecordValue, b: RecordValue) => minutes(b.depTime) - minutes(a.depTime));
        // In policy whenever possible (D2): the cheapest in-policy outbound
        // fare, the preferred in-policy return; otherwise the first option.
        // A direct flight wins within DIRECT_FLIGHT_MARGIN (Z5).
        const inPolicy = fares.filter(offerInPolicy);
        const fare = preferDirect(outbound ? cheapest(inPolicy, "totalForPaxZar") : inPolicy[0], inPolicy, paxCount) ?? fares[0];
        if (!fare) {
          const question = say(
            `No demo flight on ${origin} → ${target} meets those constraints. Please change your arrival time (for example 17:00), departure/return dates, or traveller count.`,
            `${origin} → ${target} 的演示航班无法满足当前要求。请调整到达时间（例如 17:00）、出发/返回日期或人数。`,
          );
          trip.brief = {
            ...trip.brief,
            status: "needs-clarification",
            pendingQuestion: question,
            missing: ["flightConstraints"],
            conversation: [...(trip.brief?.conversation ?? []), { role: "assistant", content: question, at: new Date().toISOString() }],
          };
          return { dsl: question, toolCalls };
        }
        flights.push(fare);
      }
      const nights = Math.max(0, Math.round((Date.parse(trip.endDate) - Date.parse(trip.startDate)) / DAY));
      let hotel: RecordValue | undefined;
      if (nights > 0) {
        const rooms = paxCount;
        const result = await invoke("search_hotels", { city: to, checkIn: trip.startDate.slice(0, 10), checkOut: trip.endDate.slice(0, 10), rooms });
        const hotels: RecordValue[] = result.hotels ?? [];
        // A hotel the traveller named is their choice; otherwise the cheapest in policy (D2).
        const asked = `${trip.initialPrompt ?? ""}\n${trip.brief?.notes ?? ""}`.toLowerCase();
        hotel = hotels.find((h) => typeof h.name === "string" && asked.includes(h.name.toLowerCase()))
          ?? cheapest(hotels.filter(offerInPolicy), "totalForStayZar") ?? hotels[0];
        if (!hotel) throw new Error(`No demo hotels for ${to}.`);
      }
      const approvedCap = trip.approvedCapZar;
      // The cart takes prices, dates and schedules from the offers themselves.
      await invoke("propose_cart", {
        tripId: trip.id,
        flights: flights.map((fare) => ({ offerId: fare.offerId })),
        ...(hotel ? { hotel: { offerId: hotel.offerId } } : {}),
      });
      trip.approvedCapZar = approvedCap;
    }
    const n = partySize(trip);
    const sameDay = dayOf(trip.startDate) === dayOf(trip.endDate);
    const when = sameDay ? say(`on ${humanDate(trip.startDate)}, back the same day`, `${humanDate(trip.startDate, true)}当天往返`) : say(humanDateRange(trip.startDate, trip.endDate), humanDateRange(trip.startDate, trip.endDate, true));
    const base = trip.brief?.originFromBase ? say(` Leaving from ${esc(trip.origin)}, your base city; edit the brief to leave from somewhere else.`, ` 从你的常驻城市${esc(trip.origin)}出发；如需更改，请编辑行程需求。`) : "";
    const inPolicy = trip.policy ? (trip.policy.outcome === "within" ? say(" Everything is within travel policy.", " 全部符合差旅政策。") : "") : "";
    // A typed request waits for its traveller (trip.reviewBeforeSubmit).
    const selfService = trip.approvalWorkflow?.kind === "self";
    const review = !trip.reviewBeforeSubmit ? "" : selfService
      ? say(" Check the flights and hotel, change them if you like, then confirm to book. Nothing is reserved or paid before you do.", " 请检查航班和酒店，可按需更换，然后确认预订。你确认前不会预订或付款。")
      : say(" Check the flights and hotel, change them if you like, then submit it for approval. Nothing goes to your approver before you do.", " 请检查航班和酒店，可按需更换，然后提交审批。你提交前不会发给审批人。");
    // Seats counted but not named (round 12 Z2) are priced, and must be named before submitting.
    const open = trip.unnamedTravellers ?? 0;
    const unnamed = open > 0
      ? say(` ${open === 1 ? "One seat still needs a name" : `${open} seats still need names`}: add ${open === 1 ? "the person" : "the people"} with Edit brief before you submit.`, ` 还有 ${open} 位出行人未确定姓名：提交前请通过“编辑需求”补充。`)
      : "";
    narrative = say(
      `I prepared a trip for ${plural(n, "traveller")} to ${destination}, ${esc(when)}. The estimate is ${total}, using simulated flights and hotels.${inPolicy}${base}${unnamed}${review}`,
      `已为 ${n} 位旅客准备前往${destination}的行程，${esc(when)}，预计 ${total}。航班与酒店来自演示库存。${inPolicy}${base}${unnamed}${review}`,
    );
  } else if (stage.key === "self-confirm") {
    const selfCap = wholeRand(trip.approvalWorkflow?.selfCapZar ?? 12_000);
    narrative = say(`The ${selfCap} self-service limit and the travel policy check passed automatically. Review your ${total} itinerary and confirm your booking. No manager approval is required; nothing is reserved or paid until you confirm.`, `已自动通过 ${selfCap} 自助额度和差旅政策检查。请确认合计 ${total} 的行程，无需主管审批。你确认后才会进行模拟预订和付款。`);
  } else if (stage.key === "finance-approve") {
    const dept = esc(stepName(trip, "approve") ?? say("The department approver", "部门审批人"));
    const fin = esc(stepName(trip, "finance-approve") ?? say("the finance approver", "财务审批人"));
    narrative = say(`${dept} approved the department request. ${fin} now decides on the ${total} request as finance approver. Nothing is reserved and no payment has been made.`, `${dept} 已批准部门申请。现在由财务审批人 ${fin} 审核合计 ${total} 的申请。尚未预留，也未付款。`);
  } else if (stage.key === "approve") {
    await invoke("lookup_cost_centre", { id: trip.costCentreId });
    const policy = await invoke("evaluate_policy", { travellerId: trip.ownerId, costCentreId: trip.costCentreId, totalZar: trip.totalZar, paxCount: partySize(trip), cabin: trip.bookings.find((b) => b.kind === "flight")?.metadata.class ?? "eco" });
    await invoke("route_approval", { flowId: policy.routeFlowId, travellerId: trip.ownerId });
    // Per-rule results from lib/policy (same rules as the search options), then the traveller's reason.
    // Written to be read by the traveller and the approver alike: who decides is named, never "you".
    const exceptions = ((policy.results ?? []) as RecordValue[]).filter((r) => r.outcome !== "within")
      .map((r) => {
        const label = RULE_LABELS[r.ruleId as keyof typeof RULE_LABELS];
        const over = typeof r.overByZar === "number" ? say(` (over by ${wholeRand(r.overByZar)})`, `（超出 ${wholeRand(r.overByZar)}）`) : "";
        return `${label ? `${say(label.en, label.zh)}: ` : ""}${esc(String(r.message).replace(/\.$/, ""))}${over}`;
      });
    const reason = justificationOf(trip);
    const justification = !exceptions.length ? "" : reason
      ? ` ${say("Reason given", "出差人超标理由")}: “${esc(reason.text.trim())}”${/[.!?。！？]$/.test(reason.text.trim()) ? "" : "."}`
      : ` ${say("No reason was given.", "未填写超标理由。")}`;
    const verdict = exceptions.length
      ? `${say(exceptions.length === 1 ? "Outside travel policy" : "Outside travel policy on these points", "不符合差旅政策之处")}: ${exceptions.join("; ")}.${justification}`
      : say("Within travel policy and the cost centre's budget.", "符合差旅政策，且在成本中心预算内。");
    const approver = stepName(trip, "approve");
    const routing = approvalKind(trip) === "dual"
      ? say(`Waiting for ${approver ? esc(approver) : "the department approver"}, then ${esc(stepName(trip, "finance-approve") ?? "the finance approver")}, to approve ${total}.`, `等待${approver ? esc(approver) : "部门审批人"}和${esc(stepName(trip, "finance-approve") ?? "财务审批人")}依次审批 ${total}。`)
      : say(`Waiting for ${approver ? esc(approver) : "the approver"} to approve ${total}.`, `等待${approver ? esc(approver) : "审批人"}审批 ${total}。`);
    narrative = `${trip.dynamicReapprovalDeltaZar ? say("The price changed, so it needs approval again. ", "价格变动，需要重新审批。") : ""}${verdict} ${routing} ${say("Nothing is booked or paid until then.", "审批通过前不会预订或付款。")}`;
  } else if (stage.key === "search") {
    const requoted = await requoteExpiredOffers(trip, invoke);
    narrative = requoted
      ? say(`The earlier quotes expired, so the simulated inventory was quoted again; the cart is now ${total}. The approved amount is unchanged. Review the cart before confirming.`, `之前的报价已过期，已重新获取模拟库存报价，购物车合计 ${total}。已批准金额不变。请确认购物车。`)
      : say(`The selected demo inventory is available at ${total}. Review the cart before confirming.`, `所选演示库存可用，合计 ${total}。请确认购物车。`);
  } else if (stage.key === "book") {
    narrative = say("Demo reservation references are ready. Continue to simulated payment.", "演示预订编号已生成，可以继续模拟付款。");
  } else if (stage.key === "pay") {
    narrative = say(`The approved cart is ready for a simulated charge of ${total}.`, `购物车已获批准，可以模拟支付 ${total}。`);
  } else if (stage.key === "distribute") {
    narrative = say("Your demo booking is confirmed. The itinerary is ready to review; email, WhatsApp and calendar delivery are simulated.", "演示预订已确认，行程单可供查看。邮件、WhatsApp 和日历发送均为模拟。");
  } else if (stage.key === "match") {
    const receipts = await invoke("list_receipts", { tripId: trip.id });
    const claim = claimReceipts(trip);
    narrative = !claim.entered
      ? say(`${receipts.count - receipts.flaggedCount} of ${receipts.count} sample receipts matched; ${receipts.flaggedCount} need your review.`, `${receipts.count} 张示例收据中，${receipts.count - receipts.flaggedCount} 张已匹配，${receipts.flaggedCount} 张需要审核。`)
      : claim.count === 0
        ? say("No receipts on this claim yet. Add each receipt with its amount and VAT; it is checked against the expense rules as you add it.", "此报销单尚无收据。请逐张录入收据金额和 VAT，录入时即按报销规则检查。")
        : say(`${plural(claim.count, "receipt")} on this claim (${claim.vendors}), ${rand(claim.totalZar)} in total with ${rand(claim.vatZar)} VAT; ${claim.count - claim.flagged} ready, ${claim.flagged} ${claim.flagged === 1 ? "needs" : "need"} review.`, `此报销单共有 ${claim.count} 张收据（${claim.vendors}），合计 ${rand(claim.totalZar)}，含 VAT ${rand(claim.vatZar)}；${claim.count - claim.flagged} 张可提交，${claim.flagged} 张需要审核。`);
  } else if (stage.key === "resolve") {
    const receipts = await invoke("list_receipts", { tripId: trip.id });
    const flagged = receipts.receipts.filter((r: RecordValue) => r.status === "flag");
    const claim = claimReceipts(trip);
    narrative = flagged.length ? say(`Please classify ${esc(flagged[0].vendor)} as a business or personal expense.`, `请确认 ${esc(flagged[0].vendor)} 属于商务支出还是个人支出。`)
      : claim.entered ? say(claim.count === 1 ? `The receipt on this claim has been reviewed (${rand(claim.totalZar)}).` : `All ${claim.count} receipts on this claim have been reviewed (${rand(claim.totalZar)}).`, `此报销单的 ${claim.count} 张收据均已审核（${rand(claim.totalZar)}）。`)
        : say("All sample receipts have been reviewed.", "所有示例收据均已审核。");
  } else if (stage.key === "vat-batch") {
    const vat = await invoke("compute_vat_recovery", { tripId: trip.id });
    const vatText = vat.totalVatZar.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const claim = claimReceipts(trip);
    narrative = claim.entered
      ? say(`The VAT pack for this claim's ${plural(claim.count, "receipt")} contains R ${vatText} of recoverable VAT across ${plural(vat.validInvoiceCount, "valid tax invoice")}${vat.invalidInvoiceCount ? `; ${plural(vat.invalidInvoiceCount, "invoice")} ${vat.invalidInvoiceCount === 1 ? "lacks" : "lack"} the required details and ${vat.invalidInvoiceCount === 1 ? "is" : "are"} excluded` : ""}. No tax filing has been submitted.`, `此报销单 ${claim.count} 张收据的税务包包含 ${vat.validInvoiceCount} 张有效税务发票，可抵扣 VAT 合计 R ${vatText}${vat.invalidInvoiceCount ? `；${vat.invalidInvoiceCount} 张发票信息不全，未计入` : ""}。未提交真实税务申报。`)
      : say(`The sample VAT pack contains R ${vatText} of recoverable VAT across ${vat.validInvoiceCount} invoices. No tax filing has been submitted.`, `示例税务包包含 ${vat.validInvoiceCount} 张发票，可抵扣 VAT 合计 R ${vatText}。未提交真实税务申报。`);
  } else if (stage.key === "post-gl") {
    const ledger = await invoke("post_to_ledger", { tripId: trip.id });
    const claim = claimReceipts(trip);
    narrative = claim.entered
      ? say(`Journal ${esc(ledger.journalEntry)} for this claim's ${plural(claim.businessCount, "business receipt")}, ${rand(claim.businessZar)}, is recorded in the local audit log; no ERP posting is made. Review the journal, then finish reconciliation.`, `此报销单 ${claim.businessCount} 张商务收据（${rand(claim.businessZar)}）的凭证 ${esc(ledger.journalEntry)} 已记录到本地审计日志，未过账到真实 ERP。请检查凭证后完成费用核对。`)
      : say(`Sample journal ${esc(ledger.journalEntry)} is recorded in the local audit log. Review the journal, then finish reconciliation.`, `示例凭证 ${esc(ledger.journalEntry)} 已记录到本地审计日志，请检查凭证后完成费用核对。`);
  }

  const out = [narrative];
  for (const binding of stage.outputContract.dataBindings) {
    if (!narrative.includes(`path="${binding.path}"`)) out.push(`<safiri:data path="${binding.path}" format="${binding.format}"/>`);
  }
  if (stage.outputContract.requiredTags.includes("choice")) out.push(`<safiri:choice prompt="${say("Was the flagged charge business?", "这笔支出属于商务用途吗？")}" options="flag-business:${say("Business", "商务")},flag-personal:${say("Personal", "个人")}"/>`);
  for (const key of stage.outputContract.requiredActions) {
    const op = stage.operations.find((candidate) => candidate.key === key);
    // A typed self-service request is booked by this one click (runner: confirm-plan → confirm-booking).
    const label = key === "confirm-plan" && trip.reviewBeforeSubmit && trip.approvalWorkflow?.kind === "self" ? say("Confirm and book", "确认并预订") : op?.label ?? key;
    out.push(`<safiri:action call="${key}" subject="${esc(trip.id)}" label="${esc(label)}"/>`);
  }
  return { dsl: out.join("\n"), toolCalls };
}

const rand = (amount: number) => `R ${amount.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The claim's own receipts, read directly (not through a tool call, so the
 * recorded tool sequence of the sample scenarios is unchanged). `entered` is
 * true when the claim is not a sample one: it has a receipt typed in by a
 * person, or none at all. Sample claims keep the "sample receipts" copy.
 */
function claimReceipts(trip: Trip) {
  const receipts = db.state.receipts.filter((receipt) => receipt.tripId === trip.id);
  const business = receipts.filter((receipt) => receipt.resolution !== "personal" && receipt.review?.state !== "rejected");
  const names = [...new Set(receipts.map((receipt) => receipt.vendor))];
  const cents = (values: number[]) => Math.round(values.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) * 100) / 100;
  return {
    entered: receipts.length === 0 || receipts.some((receipt) => receipt.source === "manual" || receipt.source === "allowance"),
    count: receipts.length,
    flagged: receipts.filter((receipt) => receipt.status === "flag").length,
    totalZar: cents(receipts.map((receipt) => receipt.amountZar)),
    vatZar: cents(receipts.map((receipt) => receipt.vatZar)),
    businessCount: business.length,
    businessZar: cents(business.map((receipt) => receipt.amountZar)),
    vendors: esc(names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "")),
  };
}

/**
 * SEARCH: when any unreserved flight or hotel quote has lapsed, search the
 * same flights and stay again and replace them with fresh offers. Keeps the
 * same flight / hotel where it is still offered. The approved cap is never
 * rewritten here; a dearer re-quote is caught by the runner's drift and
 * re-approval checks. Returns true when it re-quoted.
 */
async function requoteExpiredOffers(trip: Trip, invoke: (fn: string, args: Record<string, unknown>) => Promise<RecordValue>): Promise<boolean> {
  const now = businessNowMs();
  const quoted = trip.bookings.filter((b) => (b.kind === "flight" || b.kind === "hotel") && b.offerId && needsReservation(b));
  if (!quoted.some((b) => b.quoteExpiresAt && Date.parse(b.quoteExpiresAt) <= now)) return false;
  const flights: Array<{ offerId: string }> = [];
  let hotel: { offerId: string } | undefined;
  for (const leg of trip.bookings) {
    const m = leg.metadata as RecordValue;
    if (leg.kind === "flight" && leg.offerId) {
      const result = await invoke("search_flights", { from: m.from, to: m.to, paxCount: m.pax, cabin: m.cabin, date: String(m.date).slice(0, 10) });
      const fares = (result.fares ?? []) as RecordValue[];
      const fare = fares.find((f) => f.flightCode === m.flightCode) ?? fares[0];
      if (!fare) throw new Error(`No demo flight on ${m.from} → ${m.to} to re-quote.`);
      flights.push({ offerId: fare.offerId });
    } else if (leg.kind === "hotel" && leg.offerId) {
      const result = await invoke("search_hotels", { city: m.city, checkIn: m.checkIn, checkOut: m.checkOut, rooms: m.rooms });
      const hotels = (result.hotels ?? []) as RecordValue[];
      const pick = hotels.find((h) => h.name === leg.vendor) ?? hotels[0];
      if (!pick) throw new Error(`No demo hotel in ${m.city} to re-quote.`);
      hotel = { offerId: pick.offerId };
    }
  }
  const approvedCap = trip.approvedCapZar;
  await invoke("propose_cart", { tripId: trip.id, flights, ...(hotel ? { hotel } : {}) });
  trip.approvedCapZar = approvedCap;
  return true;
}
