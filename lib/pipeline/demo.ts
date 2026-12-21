/** Local planning uses the same inventory, tools and stage contracts as live AI. */
import { CITIES, resolveCity } from "../agents/inventory-gen";
import { callTool } from "../agents/tools";
import { db } from "../db/store";
import { getDemoNow } from "../server/config";
import { needsReservation } from "../providers/fulfilment";
import { businessNowMs } from "./clock";
import { approvalKind } from "./approval";
import { justificationOf } from "../policy/justification";
import type { AiToolCall, Trip } from "../db/schema";
import type { BriefParseResult, BriefTurn, ParsedBrief } from "./runner";
import type { StageSpec } from "./stages";

const DAY = 86_400_000;
const extraAliases: Record<string, string[]> = {
  JNB: ["约翰内斯堡", "约堡"], CPT: ["开普敦"], DUR: ["德班"],
  LOS: ["拉各斯"], NBO: ["内罗毕"], CAI: ["开罗"], CMN: ["卡萨布兰卡"],
  JFK: ["纽约"], LAX: ["洛杉矶"], SFO: ["旧金山"], SYD: ["悉尼"],
};
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const iso = (date: Date) => `${date.toISOString().slice(0, 10)}T09:00:00.000Z`;

function cityMentions(text: string) {
  return CITIES.flatMap((city) => {
    const names = [city.name, city.iata, ...city.aliases, ...(extraAliases[city.iata] ?? [])];
    const matches = names.flatMap((name) => {
      const pattern = /[\u3400-\u9fff]/.test(name) ? escapeRe(name) : `\\b${escapeRe(name)}\\b`;
      const match = new RegExp(pattern, "i").exec(text);
      return match ? [{ city, index: match.index, length: match[0].length }] : [];
    });
    return matches.sort((a, b) => a.index - b.index || b.length - a.length).slice(0, 1);
  }).sort((a, b) => a.index - b.index);
}

function dateMentions(text: string, now: Date) {
  const today = new Date(`${now.toISOString().slice(0, 10)}T09:00:00.000Z`);
  const found: Array<{ index: number; date: string; weekday?: boolean }> = [];
  for (const match of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) {
    const date = new Date(`${match[0]}T09:00:00.000Z`);
    if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(match[0])) {
      found.push({ index: match.index!, date: iso(date) });
    }
  }
  const relative = /day after tomorrow|tomorrow|today|后天|明天|今天|(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon\b|tue\b|wed\b|thu\b|fri\b|sat\b|sun\b)|(?:下周|下星期|本周|这周|周|星期)[一二三四五六日天]/gi;
  const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  for (const match of text.matchAll(relative)) {
    const token = match[0].toLowerCase();
    let days: number;
    if (/day after|后天/.test(token)) days = 2;
    else if (/tomorrow|明天/.test(token)) days = 1;
    else if (/today|今天/.test(token)) days = 0;
    else {
      const chinese = /[一二三四五六日天]$/.exec(token)?.[0];
      const weekday = chinese ? "日一二三四五六".indexOf(chinese === "天" ? "日" : chinese) : weekdays.indexOf(token.replace(/^next\s+/, "").slice(0, 3));
      days = (weekday - today.getUTCDay() + 7) % 7;
      if (days === 0) days = 7;
      // "next Tuesday" and 下周二 mean Tuesday of the following calendar week.
      if (/^next |^下/.test(token)) {
        const monday = (today.getUTCDay() + 6) % 7;
        days = 7 - monday + (weekday + 6) % 7;
      }
    }
    found.push({ index: match.index!, date: iso(new Date(today.getTime() + days * DAY)), weekday: !/today|tomorrow|今天|明天|后天/.test(token) });
  }
  found.sort((a, b) => a.index - b.index);
  for (let i = 1; i < found.length; i++) {
    if (found[i].weekday && found[i].date < found[i - 1].date) {
      found[i].date = iso(new Date(Date.parse(found[i].date) + 7 * DAY));
    }
  }
  return found;
}

/** A bounded, explicit intake parser; unknown requirements remain questions. */
export function parseDemoBrief(turns: BriefTurn[], now = getDemoNow()): BriefParseResult {
  const brief: ParsedBrief = { paxCount: 1 };
  let previousQuestion = "";
  const chinese = turns.some((t) => t.role === "user" && /[\u3400-\u9fff]/.test(t.content));
  for (const turn of turns) {
    if (turn.role === "assistant") { previousQuestion = turn.content; continue; }
    const text = turn.content.trim();
    const cities = cityMentions(text);
    const from = cities.find((m) => /(?:\bfrom\s*|从)\s*$/i.test(text.slice(0, m.index)));
    const to = cities.find((m) => /(?:\bto\s*|到|去|前往)\s*$/i.test(text.slice(0, m.index)));
    if (from) brief.origin = from.city.name;
    if (to && to !== from) brief.destination = to.city.name;
    else if (cities.length >= 2) {
      brief.origin = cities[0].city.name;
      brief.destination = cities[1].city.name;
    } else if (cities.length === 1 && !from) {
      if (/departure city|departing from|出发城市|从哪个城市出发/i.test(previousQuestion)) brief.origin = cities[0].city.name;
      else if (!/(?:return|back|回|返回)/i.test(text) || !brief.destination) brief.destination = cities[0].city.name;
    }

    const dates = dateMentions(text, now);
    if (dates.length >= 2) {
      brief.startDate = dates[0].date;
      brief.endDate = dates[1].date;
    } else if (dates.length === 1) {
      if (brief.startDate && /return|back|返|回程/i.test(`${previousQuestion} ${text}`)) brief.endDate = dates[0].date;
      else brief.startDate = dates[0].date;
    }
    if (brief.startDate && /same[ -]day|day[ -]trip|当天|当日|一日往返|一日游/i.test(text)) brief.endDate = brief.startDate;
    const nights = /(?:stay(?:ing)?\s*)?(\d+)\s*nights?|(?:住|入住)?([一二两三四五六七八九十\d]+)晚/i.exec(text);
    if (brief.startDate && nights) {
      const raw = nights[1] ?? nights[2];
      const n = Number(raw) || ({ 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 } as Record<string, number>)[raw];
      if (n > 0 && n < 366) brief.endDate = iso(new Date(Date.parse(brief.startDate) + n * DAY));
    }
    const pax = /(?:take|for|team of|group of)\s*(\d+)|([一二两三四五六七八九十\d]+)\s*(?:人|位)|\b(\d+)\s*(?:people|travellers|travelers|colleagues|teammates|pax)/i.exec(text);
    if (pax) {
      const raw = pax[1] ?? pax[2] ?? pax[3];
      const n = Number(raw) || ({ 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 } as Record<string, number>)[raw];
      if (n > 0 && n <= 50) brief.paxCount = n;
    }
    const arrival = /(?:arrive|arrival|by|before)\s*(?:by\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?|(?:下午|晚上)([一二三四五六七八九十\d]+)点(?:前)?(?:到|抵达)/i.exec(text);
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
    brief.purpose ??= /(?:for (?:the |a )?)(.+?)(?:\.|$)/i.exec(text)?.[1] ?? (chinese ? "商务差旅" : "Business travel");
  }

  const missing: string[] = [];
  if (!brief.destination) missing.push("destination");
  if (!brief.origin) missing.push("origin");
  if (!brief.startDate) missing.push("startDate");
  if (!brief.endDate) missing.push("endDate");
  if (brief.startDate && brief.endDate && Date.parse(brief.endDate) < Date.parse(brief.startDate)) missing.push("endDate");
  if (brief.destination && brief.origin === brief.destination) missing.unshift("origin");
  if (missing.length) {
    const questions: Record<string, [string, string]> = {
      destination: ["Where are you travelling? Try Cape Town, Durban, London, Shanghai or Beijing.", "你要去哪个城市？例如开普敦、德班、伦敦、上海或北京。"],
      origin: ["Which departure city should I use?", "你从哪个城市出发？"],
      startDate: ["When are you departing? You can say tomorrow, next Tuesday, or an ISO date such as 2026-10-12.", "你哪天出发？可以说“明天”“下周二”或具体日期，例如 2026-10-12。"],
      endDate: ["When are you returning? Use a date on or after departure, or say same-day return.", "你哪天返回？请给出不早于出发日的日期，或说“当天往返”。"],
    };
    return { status: "needs-clarification", question: questions[missing[0]][chinese ? 1 : 0], missing, brief };
  }
  return { status: "complete", brief };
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
      const paxCount = trip.travellerIds.length;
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
        const fare = fares[0];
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
        hotel = result.hotels?.[0];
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
    narrative = say(`I prepared ${trip.travellerIds.length} traveller(s) to ${destination}, ${esc(trip.startDate.slice(0, 10))} → ${esc(trip.endDate.slice(0, 10))}. The estimate is ${total}, using simulated flights and hotels.`, `已为 ${trip.travellerIds.length} 位旅客准备前往${destination}的行程，${esc(trip.startDate.slice(0, 10))} 至 ${esc(trip.endDate.slice(0, 10))}，预计 ${total}。航班与酒店来自演示库存。`);
  } else if (stage.key === "self-confirm") {
    narrative = say(`The R 12,000 self-service policy check passed automatically. Review your ${total} itinerary and confirm your booking. No manager approval is required; nothing is reserved or paid until you confirm.`, `已自动通过 R 12,000 自助额度和差旅政策检查。请确认合计 ${total} 的行程，无需主管审批。你确认后才会进行模拟预订和付款。`);
  } else if (stage.key === "finance-approve") {
    narrative = say(`Lerato Tshabalala approved the department request. Mandla Pieterse must now authorise the ${total} policy exception as CFO. Flights remain unreserved and no payment has been made.`, `部门负责人 Lerato Tshabalala 已批准。现在需要 CFO Mandla Pieterse 审核合计 ${total} 的政策例外。航班尚未预留，也未付款。`);
  } else if (stage.key === "approve") {
    await invoke("lookup_cost_centre", { id: trip.costCentreId });
    const policy = await invoke("evaluate_policy", { travellerId: trip.ownerId, costCentreId: trip.costCentreId, totalZar: trip.totalZar, paxCount: trip.travellerIds.length, cabin: trip.bookings.find((b) => b.kind === "flight")?.metadata.class ?? "eco" });
    await invoke("route_approval", { flowId: policy.routeFlowId, travellerId: trip.ownerId });
    // Per-rule results from lib/policy (same rules as the search options), then the traveller's reason.
    const exceptions = ((policy.results ?? []) as RecordValue[]).filter((r) => r.outcome !== "within")
      .map((r) => `${esc(r.ruleId)} ${r.outcome === "over" ? say("over", "超出") : say("needs approval", "需审批")}${typeof r.overByZar === "number" ? `${say(" by", "")} R ${Math.round(r.overByZar).toLocaleString("en-ZA")}` : ""}: ${esc(r.message)}`);
    const reason = justificationOf(trip);
    const justification = !exceptions.length ? "" : reason
      ? ` ${say("Traveller's justification", "出差人超标理由")}: “${esc(reason.text)}”.`
      : ` ${say("No justification was recorded.", "未填写超标理由。")}`;
    const verdict = exceptions.length ? `${say("Policy exceptions", "政策例外")}: ${exceptions.join("; ")}.${justification}` : say("The estimate is within the configured budget and tier limits.", "预计费用在当前成本中心预算和员工等级上限内。");
    narrative = `${trip.dynamicReapprovalDeltaZar ? say("The price changed and needs approval again. ", "价格变动，需要重新审批。") : ""}${verdict} ${say("Review", "请审核")} ${total}. ${say("Your approval is required before the simulated booking is confirmed.", "确认演示预订前，需要你作出审批决定。")}`;
    if (approvalKind(trip) === "dual") narrative += say(" Department approval sends this to the CFO; it does not reserve flights or make a payment.", " 部门批准后还需 CFO 审批；本次操作不会预订或付款。");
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
        : say(`${claim.count} receipt(s) on this claim (${claim.vendors}), ${rand(claim.totalZar)} in total with ${rand(claim.vatZar)} VAT; ${claim.count - claim.flagged} ready, ${claim.flagged} need review.`, `此报销单共有 ${claim.count} 张收据（${claim.vendors}），合计 ${rand(claim.totalZar)}，含 VAT ${rand(claim.vatZar)}；${claim.count - claim.flagged} 张可提交，${claim.flagged} 张需要审核。`);
  } else if (stage.key === "resolve") {
    const receipts = await invoke("list_receipts", { tripId: trip.id });
    const flagged = receipts.receipts.filter((r: RecordValue) => r.status === "flag");
    const claim = claimReceipts(trip);
    narrative = flagged.length ? say(`Please classify ${esc(flagged[0].vendor)} as a business or personal expense.`, `请确认 ${esc(flagged[0].vendor)} 属于商务支出还是个人支出。`)
      : claim.entered ? say(`All ${claim.count} receipt(s) on this claim have been reviewed (${rand(claim.totalZar)}).`, `此报销单的 ${claim.count} 张收据均已审核（${rand(claim.totalZar)}）。`)
        : say("All sample receipts have been reviewed.", "所有示例收据均已审核。");
  } else if (stage.key === "vat-batch") {
    const vat = await invoke("compute_vat_recovery", { tripId: trip.id });
    const vatText = vat.totalVatZar.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const claim = claimReceipts(trip);
    narrative = claim.entered
      ? say(`The VAT pack for this claim's ${claim.count} receipt(s) contains R ${vatText} of recoverable VAT across ${vat.validInvoiceCount} valid tax invoice(s)${vat.invalidInvoiceCount ? `; ${vat.invalidInvoiceCount} invoice(s) lack the required details and are excluded` : ""}. No tax filing has been submitted.`, `此报销单 ${claim.count} 张收据的税务包包含 ${vat.validInvoiceCount} 张有效税务发票，可抵扣 VAT 合计 R ${vatText}${vat.invalidInvoiceCount ? `；${vat.invalidInvoiceCount} 张发票信息不全，未计入` : ""}。未提交真实税务申报。`)
      : say(`The sample VAT pack contains R ${vatText} of recoverable VAT across ${vat.validInvoiceCount} invoices. No tax filing has been submitted.`, `示例税务包包含 ${vat.validInvoiceCount} 张发票，可抵扣 VAT 合计 R ${vatText}。未提交真实税务申报。`);
  } else if (stage.key === "post-gl") {
    const ledger = await invoke("post_to_ledger", { tripId: trip.id });
    const claim = claimReceipts(trip);
    narrative = claim.entered
      ? say(`Journal ${esc(ledger.journalEntry)} for this claim's ${claim.businessCount} business receipt(s), ${rand(claim.businessZar)}, is recorded in the local audit log; no ERP posting is made. Review the journal, then finish reconciliation.`, `此报销单 ${claim.businessCount} 张商务收据（${rand(claim.businessZar)}）的凭证 ${esc(ledger.journalEntry)} 已记录到本地审计日志，未过账到真实 ERP。请检查凭证后完成费用核对。`)
      : say(`Sample journal ${esc(ledger.journalEntry)} is recorded in the local audit log. Review the journal, then finish reconciliation.`, `示例凭证 ${esc(ledger.journalEntry)} 已记录到本地审计日志，请检查凭证后完成费用核对。`);
  }

  const out = [narrative];
  for (const binding of stage.outputContract.dataBindings) {
    if (!narrative.includes(`path="${binding.path}"`)) out.push(`<safiri:data path="${binding.path}" format="${binding.format}"/>`);
  }
  if (stage.outputContract.requiredTags.includes("choice")) out.push(`<safiri:choice prompt="${say("Was the flagged charge business?", "这笔支出属于商务用途吗？")}" options="flag-business:${say("Business", "商务")},flag-personal:${say("Personal", "个人")}"/>`);
  for (const key of stage.outputContract.requiredActions) {
    const op = stage.operations.find((candidate) => candidate.key === key);
    out.push(`<safiri:action call="${key}" subject="${esc(trip.id)}" label="${esc(op?.label ?? key)}"/>`);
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
