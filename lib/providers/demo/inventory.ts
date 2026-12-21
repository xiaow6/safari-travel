/**
 * Demo inventory provider: curated local catalogue first, then deterministic
 * generated inventory for other city pairs. Makes no network requests.
 *
 * Prices and schedules do not depend on the travel date, but every offer is
 * dated: it carries the requested dates, zoned departure/arrival times, and
 * a quote (offerId, quotedAt, quoteExpiresAt, source "demo"). The quote time
 * is the business clock truncated to the hour — the fixed demo calendar in
 * demo mode — so the same query gives the same offerId within that hour.
 * An offerId encodes its query, which lets getOffer re-derive the offer
 * without keeping server-side state.
 *
 * Depth: every route offers at least MIN_OPTIONS fares per cabin and every
 * city at least MIN_OPTIONS hotels, across prices and policy outcomes, and
 * every supplier carries a B-BBEE level (deepenFares / deepenHotels). Extra
 * options are appended after the curated or generated ones, so the first
 * option of each search, and every scenario fixture, is unchanged.
 */

import { generateFlights, generateHotels, resolveCity, type GeneratedFare, type GeneratedHotel } from "../../agents/inventory-gen";
import { addDays, businessNowMs, daysBetween, flightSchedule, isoDate, timeZoneOf } from "../../travel/time";
import type {
  FareBaggage,
  FareRules,
  BeeLevel,
  CabinClass,
  FlightOffer,
  FlightSearchQuery,
  FlightSearchResult,
  HotelOffer,
  HotelSearchQuery,
  HotelSearchResult,
  InventoryProvider,
  OfferLookup,
} from "../types";

/** How long a demo quote is honoured. */
export const DEMO_QUOTE_TTL_MS = 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const CABINS: readonly CabinClass[] = ["eco", "premium-eco", "biz"];

interface CatalogueFare {
  carrier: string;
  flightCode: string;
  from: string;
  to: string;
  depTime: string;
  arrTime: string;
  durationMinutes: number;
  classCabin: CabinClass;
  pricePerSeatZar: number;
  bbeeLevel: BeeLevel;
  seatsAvailable: number;
}

const FLIGHT_CATALOGUE: CatalogueFare[] = [
  // JNB ↔ CPT — typical demo data.
  { carrier: "FlySafair", flightCode: "FA213", from: "JNB", to: "CPT", depTime: "07:25", arrTime: "09:35", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1290, bbeeLevel: 1, seatsAvailable: 12 },
  { carrier: "FlySafair", flightCode: "FA216", from: "CPT", to: "JNB", depTime: "18:50", arrTime: "21:00", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1194, bbeeLevel: 1, seatsAvailable: 14 },
  { carrier: "Mango", flightCode: "JE173", from: "JNB", to: "CPT", depTime: "08:00", arrTime: "10:15", durationMinutes: 135, classCabin: "eco", pricePerSeatZar: 1380, bbeeLevel: 2, seatsAvailable: 6 },
  { carrier: "Mango", flightCode: "JE176", from: "CPT", to: "JNB", depTime: "17:30", arrTime: "19:40", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1300, bbeeLevel: 2, seatsAvailable: 9 },
  { carrier: "SAA", flightCode: "SA325", from: "JNB", to: "CPT", depTime: "09:00", arrTime: "11:10", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1620, bbeeLevel: 1, seatsAvailable: 18 },
  { carrier: "SAA", flightCode: "SA346", from: "CPT", to: "JNB", depTime: "19:30", arrTime: "21:40", durationMinutes: 130, classCabin: "eco", pricePerSeatZar: 1500, bbeeLevel: 1, seatsAvailable: 22 },
  // JNB ↔ DUR
  { carrier: "FlySafair", flightCode: "FA204", from: "JNB", to: "DUR", depTime: "06:00", arrTime: "07:05", durationMinutes: 65, classCabin: "eco", pricePerSeatZar: 920, bbeeLevel: 1, seatsAvailable: 22 },
  { carrier: "FlySafair", flightCode: "FA245", from: "DUR", to: "JNB", depTime: "19:30", arrTime: "20:35", durationMinutes: 65, classCabin: "eco", pricePerSeatZar: 920, bbeeLevel: 1, seatsAvailable: 18 },
  // JNB ↔ LOS (regional biz)
  { carrier: "SAA", flightCode: "SA60", from: "JNB", to: "LOS", depTime: "14:55", arrTime: "19:25", durationMinutes: 270, classCabin: "biz", pricePerSeatZar: 29880, bbeeLevel: 1, seatsAvailable: 6 },
  { carrier: "SAA", flightCode: "SA61", from: "LOS", to: "JNB", depTime: "22:50", arrTime: "03:30", durationMinutes: 280, classCabin: "biz", pricePerSeatZar: 27500, bbeeLevel: 1, seatsAvailable: 4 },
  { carrier: "Kenya Airways", flightCode: "KQ761", from: "JNB", to: "LOS", depTime: "08:30", arrTime: "16:40", durationMinutes: 490, classCabin: "eco", pricePerSeatZar: 11500, bbeeLevel: 3, seatsAvailable: 12 },
];

interface CatalogueHotel {
  name: string;
  area: string;
  city: string;
  perNightZar: number;
  bbeeLevel: BeeLevel;
  rating: number;
  eskomBackup: boolean;
  walkingMinutesToHub: number;
}

const HOTEL_CATALOGUE: CatalogueHotel[] = [
  { name: "Radisson Red V&A", area: "V&A Waterfront", city: "CPT", perNightZar: 2680, bbeeLevel: 1, rating: 4.6, eskomBackup: true, walkingMinutesToHub: 5 },
  { name: "Protea Hotel Sea Point", area: "Sea Point", city: "CPT", perNightZar: 2120, bbeeLevel: 2, rating: 4.3, eskomBackup: true, walkingMinutesToHub: 28 },
  { name: "The Westin Cape Town", area: "Foreshore", city: "CPT", perNightZar: 4280, bbeeLevel: 2, rating: 4.7, eskomBackup: true, walkingMinutesToHub: 12 },
  { name: "Radisson Sandton", area: "Sandton", city: "JNB", perNightZar: 2900, bbeeLevel: 1, rating: 4.5, eskomBackup: true, walkingMinutesToHub: 4 },
  { name: "Lagos Continental", area: "Victoria Island", city: "LOS", perNightZar: 4210, bbeeLevel: 3, rating: 4.4, eskomBackup: false, walkingMinutesToHub: 6 },
];

export interface DemoInventoryProviderOptions {
  /** Business clock in ms; defaults to the demo calendar in demo mode, the real clock otherwise. */
  now?: () => number;
}

const compact = (date: string) => date.replaceAll("-", "");
const expand = (date: string) => `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
const quoteStamp = (ms: number) => new Date(ms).toISOString().slice(0, 13).replace(/[-:]/g, "");
const parseQuoteStamp = (stamp: string) => Date.parse(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:00:00.000Z`);
const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const placeCode = (place: string) => resolveCity(place)?.iata ?? place.trim().toUpperCase();

function quote(quotedMs: number) {
  return {
    quotedAt: new Date(quotedMs).toISOString(),
    quoteExpiresAt: new Date(quotedMs + DEMO_QUOTE_TTL_MS).toISOString(),
    source: "demo" as const,
  };
}

/** Fewest flight options per route and cabin, and hotels per city. */
export const MIN_OPTIONS = 3;

/**
 * B-BBEE level of a supplier the curated and generated data do not rate
 * (suppliers outside South Africa): a stable Level 1 or 2 from its name.
 * Kept to preferred levels so a generated itinerary's policy result does not
 * change; the Level 3–4 choices come from rated South African suppliers.
 */
export function supplierBeeLevel(name: string): BeeLevel {
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h % 5 < 3 ? 1 : 2;
}

/** South African regional carrier used to widen domestic choice; Level 3, so it needs approval. */
const REGIONAL_ZA = { carrier: "CemAir", iata: "5Z", bbeeLevel: 3 as BeeLevel };

type Fare = CatalogueFare | GeneratedFare;
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, "0")}:${String(((m % 60) + 60) % 60).padStart(2, "0")}`;

/**
 * At least MIN_OPTIONS fares, every one rated, with a choice of policy
 * outcome where the route allows it. Added fares come after the base list
 * and leave before its latest departure, so neither the first fare nor the
 * latest return changes.
 */
function deepenFares(base: readonly Fare[], from: string, to: string, cabin: CabinClass, pax: number): Fare[] {
  const rated = (f: Fare): Fare => ({ ...f, bbeeLevel: f.bbeeLevel ?? supplierBeeLevel(f.carrier) });
  const out = base.map(rated);
  if (out.length === 0) return out;
  const latest = Math.max(...out.map((f) => toMinutes(f.depTime)));
  const template = out[0];
  let slot = 0;
  const add = (f: Fare) => {
    if (f.seatsAvailable < pax) return;
    slot += 1;
    // Leave before the latest base departure, from 05:00 where there is room.
    const spaced = latest - 75 * slot;
    const dep = spaced >= 5 * 60 ? spaced : Math.max(0, latest - 10 * slot);
    out.push(rated({ ...f, depTime: hhmm(dep), arrTime: hhmm(dep + f.durationMinutes) }));
  };
  const codes = () => new Set(out.map((f) => f.flightCode));
  const domesticZa = resolveCity(from)?.country === "ZA" && resolveCity(to)?.country === "ZA";
  // A short domestic route whose options are all preferred suppliers gets a Level 3 regional carrier.
  if (domesticZa && out.length < MIN_OPTIONS && out.every((f) => (f.bbeeLevel ?? 1) <= 2)) {
    add({ ...template, carrier: REGIONAL_ZA.carrier, flightCode: `${REGIONAL_ZA.iata}${100 + (toMinutes(template.depTime) % 800)}`, bbeeLevel: REGIONAL_ZA.bbeeLevel, pricePerSeatZar: Math.round(template.pricePerSeatZar * 0.94), seatsAvailable: Math.max(template.seatsAvailable, 9) });
  }
  const generated = generatedFares(from, to, 1, cabin).filter((g) => !out.some((f) => f.flightCode === g.flightCode));
  for (const g of generated) {
    if (out.length >= MIN_OPTIONS) break;
    if (!codes().has(g.flightCode)) add(g);
  }
  // Still short (few carriers fly it): the same carriers' later-booked flexible fares.
  for (let i = 0; out.length < MIN_OPTIONS && i < 6; i += 1) {
    const src = out[i % out.length];
    const code = `${src.flightCode.replace(/\d+$/, "")}${(Number(src.flightCode.match(/\d+$/)?.[0] ?? 100) + 2 + i * 2) % 10000}`;
    if (codes().has(code)) continue;
    add({ ...src, flightCode: code, seatsAvailable: Math.max(src.seatsAvailable, pax), pricePerSeatZar: Math.round(src.pricePerSeatZar * (1.18 + 0.12 * i)) });
  }
  return out;
}

type Hotel = (CatalogueHotel & { withinPolicy: boolean }) | GeneratedHotel;

/**
 * Every city offers at least one hotel at or under this nightly rate, so a
 * traveller can stay inside the usual default cap (R 2 400 a night).
 */
export const ECONOMY_NIGHTLY_ZAR = 2_250;

/** A plain business-economy hotel for a city whose list has none under ECONOMY_NIGHTLY_ZAR. */
function economyHotel(list: readonly Hotel[], city: string): Hotel {
  const entry = resolveCity(city);
  const place = entry?.name ?? city;
  const za = entry?.region === "ZA";
  const cheapest = Math.min(...list.map((h) => h.perNightZar));
  const perNightZar = Math.max(650, Math.min(ECONOMY_NIGHTLY_ZAR - 60, Math.round((cheapest * 0.72) / 10) * 10));
  const tenPointScale = list.some((h) => h.rating > 5);
  const name = za ? `City Lodge ${place}` : entry?.region === "CN" ? `Atour Hotel ${place}` : `ibis Styles ${place}`;
  return {
    name,
    area: list[0]?.area ?? "City centre",
    city,
    perNightZar,
    bbeeLevel: za ? 2 : supplierBeeLevel(name),
    rating: tenPointScale ? 7.4 : 3.9,
    eskomBackup: za,
    walkingMinutesToHub: 18,
    withinPolicy: true,
  };
}

/**
 * At least MIN_OPTIONS hotels, every one rated, one of them at an economy
 * rate; added hotels come after the base list, so its first hotel and any
 * fixture's named hotel stay as they were.
 */
function deepenHotels(base: readonly Hotel[], city: string): Hotel[] {
  const rated = (h: Hotel): Hotel => ({ ...h, bbeeLevel: h.bbeeLevel ?? supplierBeeLevel(h.name) });
  const out = base.map(rated);
  if (out.length < MIN_OPTIONS) {
    for (const g of generateHotels({ city, nights: 1, rooms: 1 })) {
      if (out.length >= MIN_OPTIONS) break;
      if (!out.some((h) => h.name === g.name)) out.push(rated(g));
    }
  }
  if (out.length > 0 && !out.some((h) => h.perNightZar <= ECONOMY_NIGHTLY_ZAR)) out.push(economyHotel(out, city));
  return out;
}

/* Schedules, connections and fare conditions for simulated fares (P8). */

/** Home hub of carriers that connect passengers through it. */
const CARRIER_HUBS: Record<string, string> = {
  EK: "DXB", QR: "DOH", EY: "AUH", KQ: "NBO", ET: "ADD", MS: "CAI", SA: "JNB",
  BA: "LHR", VS: "LHR", LH: "FRA", AF: "CDG", KL: "AMS", SQ: "SIN", CX: "HKG",
  TG: "BKK", NH: "NRT", KE: "ICN", QF: "SYD",
};
const LOW_COST = new Set(["FA", "JE", "GE", "9C", "AK", "5Z"]);

const fareHash = (s: string) => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h; };
function km(a: string, b: string): number | undefined {
  const x = resolveCity(a);
  const y = resolveCity(b);
  if (!x || !y) return undefined;
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(y.lat - x.lat) / 2) ** 2 + Math.sin(r(y.lng - x.lng) / 2) ** 2 * Math.cos(r(x.lat)) * Math.cos(r(y.lat));
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
const block = (distance: number) => Math.round(30 + (distance / 850) * 60);

/** Carriers that fly long-haul from each region (the rest are domestic or regional). */
const LONG_HAUL: Record<string, Array<{ carrier: string; iata: string; bbeeLevel?: BeeLevel }>> = {
  ZA: [{ carrier: "SAA", iata: "SA", bbeeLevel: 1 }],
  AFR: [{ carrier: "Kenya Airways", iata: "KQ" }, { carrier: "Ethiopian", iata: "ET" }],
  EU: [{ carrier: "British Airways", iata: "BA" }, { carrier: "Lufthansa", iata: "LH" }, { carrier: "Air France", iata: "AF" }, { carrier: "KLM", iata: "KL" }],
  ME: [{ carrier: "Emirates", iata: "EK" }, { carrier: "Qatar Airways", iata: "QR" }, { carrier: "Etihad", iata: "EY" }],
  CN: [{ carrier: "Air China", iata: "CA" }, { carrier: "China Eastern", iata: "MU" }],
  ASIA: [{ carrier: "Singapore Airlines", iata: "SQ" }, { carrier: "Cathay Pacific", iata: "CX" }],
  NA: [{ carrier: "Delta", iata: "DL" }, { carrier: "United", iata: "UA" }],
  OCE: [{ carrier: "Qantas", iata: "QF" }],
};
const LONG_HAUL_KM = 3_000;
/** Carriers that fly only inside their own country. */
const DOMESTIC_ONLY = new Set(["FA", "JE", "GE", "5Z", "9C"]);
/** A connection is offered only when it is not much further than flying direct. */
const MAX_DETOUR = 1.8;

/** Generated fares for a route, with plausible carriers, schedules and connections. */
function generatedFares(from: string, to: string, pax: number, cabin: CabinClass): GeneratedFare[] {
  return plausibleCarriers(generateFlights({ from, to, paxCount: pax, cabin })).map(routeFare).filter((f): f is RoutedFare => f !== null);
}

/**
 * Low-cost and regional carriers do not fly long-haul: on a route over
 * LONG_HAUL_KM such a fare is flown by a long-haul carrier of either end's
 * region, or a Gulf carrier connecting at its hub. Price and departure stay.
 */
function plausibleCarriers(fares: GeneratedFare[]): GeneratedFare[] {
  if (fares.length === 0) return fares;
  const distance = km(fares[0].from, fares[0].to);
  const from = resolveCity(fares[0].from);
  const to = resolveCity(fares[0].to);
  if (distance === undefined || !from || !to) return fares;
  const domestic = from.country === to.country;
  const longHaul = distance > LONG_HAUL_KM;
  if (domestic && !longHaul) return fares;
  const pool = [...(LONG_HAUL[from.region] ?? []), ...(LONG_HAUL[to.region] ?? []), ...(from.region !== to.region ? LONG_HAUL.ME : [])];
  // A regional carrier (not low-cost, not domestic-only) may fly a short international route.
  const regional = (code: string) => !longHaul && !DOMESTIC_ONLY.has(code) && !LOW_COST.has(code);
  const allowed = new Set([...pool.map((c) => c.iata), ...fares.map((f) => f.flightCode.replace(/\d+$/, "")).filter(regional)]);
  const used = new Set(fares.map((f) => f.flightCode.replace(/\d+$/, "")).filter((code) => allowed.has(code)));
  const spare = pool.filter((c, i) => pool.findIndex((d) => d.iata === c.iata) === i && !used.has(c.iata));
  return fares.flatMap((f) => {
    const code = f.flightCode.replace(/\d+$/, "");
    if (allowed.has(code)) return [f];
    const next = spare.shift();
    if (!next) return [];
    const number = f.flightCode.match(/\d+$/)?.[0] ?? "100";
    return [{ ...f, carrier: next.carrier, flightCode: `${next.iata}${number}`, bbeeLevel: next.bbeeLevel as GeneratedFare["bbeeLevel"] }];
  });
}

/**
 * A generated fare as it would really fly: a carrier whose hub is on neither
 * end connects there (one stop, two sectors and a layover); a direct flight's
 * time varies a little by flight. Catalogue fares (the fixtures) keep their
 * schedules.
 */
type RoutedFare = GeneratedFare & { stops: number; via?: string; layoverMinutes?: number };
function routeFare(f: GeneratedFare): RoutedFare | null {
  const code = f.flightCode.replace(/\d+$/, "");
  const hub = CARRIER_HUBS[code];
  const h = fareHash(f.flightCode);
  const first = hub && hub !== f.from && hub !== f.to ? km(f.from, hub) : undefined;
  const second = hub && first !== undefined ? km(hub, f.to) : undefined;
  if (hub && first !== undefined && second !== undefined && f.from !== f.to) {
    // A carrier whose hub is far off the route does not sell it.
    if (first + second > MAX_DETOUR * (km(f.from, f.to) ?? Infinity)) return null;
    const layoverMinutes = 75 + (h % 7) * 15;
    const durationMinutes = block(first) + block(second) + layoverMinutes;
    return { ...f, durationMinutes, arrTime: hhmm(toMinutes(f.depTime) + durationMinutes), stops: 1, via: hub, layoverMinutes };
  }
  const durationMinutes = Math.max(40, f.durationMinutes + [-10, -5, 0, 5, 10, 15][h % 6]);
  return { ...f, durationMinutes, arrTime: hhmm(toMinutes(f.depTime) + durationMinutes), stops: 0 };
}

/** Baggage and change / refund conditions by cabin and kind of carrier. */
export function fareConditions(carrierCode: string, cabin: CabinClass): { baggage: FareBaggage; fareRules: FareRules } {
  const rand = (n: number) => `R ${n.toLocaleString("en-ZA")}`;
  const make = (baggage: FareBaggage, changeFeeZar: number | null, refundFeeZar: number | null): { baggage: FareBaggage; fareRules: FareRules } => ({
    baggage,
    fareRules: {
      changeable: changeFeeZar !== null,
      ...(changeFeeZar !== null ? { changeFeeZar } : {}),
      refundable: refundFeeZar !== null,
      ...(refundFeeZar !== null ? { refundFeeZar } : {}),
      summary: [
        changeFeeZar === null ? "No changes" : changeFeeZar === 0 ? "Free changes" : `Changes ${rand(changeFeeZar)}`,
        refundFeeZar === null ? "no refund" : refundFeeZar === 0 ? "full refund" : `refund less ${rand(refundFeeZar)}`,
      ].join(" · "),
    },
  });
  if (cabin === "biz") return make({ cabinKg: 14, checkedBags: 2, checkedKgEach: 32 }, 0, 0);
  if (cabin === "premium-eco") return make({ cabinKg: 10, checkedBags: 2, checkedKgEach: 23 }, 450, 1_200);
  if (LOW_COST.has(carrierCode)) return make({ cabinKg: 7, checkedBags: 0 }, 650, null);
  return make({ cabinKg: 8, checkedBags: 1, checkedKgEach: 23 }, 950, 1_500);
}

function searchFlightsAt(query: FlightSearchQuery, quotedMs: number): FlightSearchResult {
  const pax = query.passengers;
  const departureDate = isoDate(query.departureDate, "departureDate");
  if (query.returnDate !== undefined && isoDate(query.returnDate, "returnDate") < departureDate) {
    throw new Error("returnDate must not be before departureDate.");
  }
  const from = placeCode(query.origin);
  const to = placeCode(query.destination);
  // Curated catalogue first so seeded scenarios stay deterministic.
  const fixed = FLIGHT_CATALOGUE.filter(
    (f) => f.from === from && f.to === to && f.classCabin === query.cabin && f.seatsAvailable >= pax,
  ).sort((a, b) => a.bbeeLevel - b.bbeeLevel || a.pricePerSeatZar - b.pricePerSeatZar);
  // Fallback: procedural generator. Works for any pair of known cities.
  const base: Fare[] = fixed.length > 0
    ? fixed.map((f) => ({ ...f, stops: 0 }))
    : generatedFares(from, to, pax, query.cabin);
  const fares = deepenFares(base, from, to, query.cabin, pax);
  const stamp = quoteStamp(quotedMs);
  return {
    offers: fares.map((f): FlightOffer => ({
      ...f,
      stops: (f as { stops?: number }).stops ?? 0,
      ...fareConditions(f.flightCode.replace(/\d+$/, ""), f.classCabin),
      ...flightSchedule({ from: f.from, to: f.to, departureDate, depTime: f.depTime, arrTime: f.arrTime, durationMinutes: f.durationMinutes }),
      passengers: pax,
      totalForPaxZar: f.pricePerSeatZar * pax,
      offerId: ["demo", "fl", f.from, f.to, compact(departureDate), f.classCabin, pax, f.flightCode, `q${stamp}`].join("."),
      ...quote(quotedMs),
    })),
  };
}

function searchHotelsAt(query: HotelSearchQuery, quotedMs: number): HotelSearchResult {
  const checkIn = isoDate(query.checkIn, "checkIn");
  const checkOut = isoDate(query.checkOut, "checkOut");
  const nights = daysBetween(checkIn, checkOut);
  if (nights < 1) throw new Error("checkOut must be after checkIn.");
  const rooms = Math.max(1, Math.floor(query.rooms));
  const city = placeCode(query.city);
  const fixed = HOTEL_CATALOGUE.filter((h) => h.city === city).sort(
    (a, b) => a.bbeeLevel - b.bbeeLevel || a.perNightZar - b.perNightZar,
  );
  const hotels = deepenHotels(fixed.length > 0
    ? fixed.map((h) => ({ ...h, withinPolicy: true }))
    : generateHotels({ city, nights, rooms }), city);
  const stamp = quoteStamp(quotedMs);
  return {
    offers: hotels.map((h): HotelOffer => ({
      ...h,
      totalForStayZar: h.perNightZar * nights * rooms,
      nights,
      rooms,
      checkIn,
      checkOut,
      timeZone: timeZoneOf(h.city),
      offerId: ["demo", "ht", h.city, compact(checkIn), compact(checkOut), rooms, slug(h.name), `q${stamp}`].join("."),
      ...quote(quotedMs),
    })),
  };
}

/** Re-derive the search an offerId came from, as quoted at the time it encodes. */
function searchOfId(offerId: string, nowMs: number): OfferLookup[] | undefined {
  const parts = offerId.split(".");
  const stamp = parts.at(-1) ?? "";
  if (parts[0] !== "demo" || !/^q\d{8}T\d{2}$/.test(stamp)) return undefined;
  const quotedMs = parseQuoteStamp(stamp.slice(1));
  // A quote time in the future was never issued (it would also never expire).
  if (!Number.isFinite(quotedMs) || quotedMs > nowMs) return undefined;
  try {
    if (parts[1] === "fl" && parts.length === 9) {
      const [, , from, to, date, cabin, pax] = parts;
      const passengers = Number(pax);
      if (!CABINS.includes(cabin as CabinClass) || !Number.isInteger(passengers) || passengers < 1) return undefined;
      const { offers } = searchFlightsAt({ origin: from, destination: to, passengers, cabin: cabin as CabinClass, departureDate: expand(date) }, quotedMs);
      return offers.map((offer) => ({ kind: "flight" as const, offer }));
    }
    if (parts[1] === "ht" && parts.length === 8) {
      const [, , city, checkIn, checkOut, rooms] = parts;
      const { offers } = searchHotelsAt({ city, checkIn: expand(checkIn), checkOut: expand(checkOut), rooms: Number(rooms) }, quotedMs);
      return offers.map((offer) => ({ kind: "hotel" as const, offer }));
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Re-derive the offer an offerId names, as quoted at the time it encodes. */
function lookup(offerId: string, nowMs: number): OfferLookup | undefined {
  return searchOfId(offerId, nowMs)?.find((found) => found.offer.offerId === offerId);
}

export function createDemoInventoryProvider(options: DemoInventoryProviderOptions = {}): InventoryProvider {
  const quotedMs = () => Math.floor((options.now ?? businessNowMs)() / HOUR_MS) * HOUR_MS;
  return {
    id: "demo",
    async searchFlights(query) { return searchFlightsAt(query, quotedMs()); },
    async searchHotels(query) { return searchHotelsAt(query, quotedMs()); },
    async getOffer(offerId) { return lookup(offerId, (options.now ?? businessNowMs)()); },
    async searchOf(offerId) {
      const found = searchOfId(offerId, (options.now ?? businessNowMs)());
      return found?.some((item) => item.offer.offerId === offerId) ? found : undefined;
    },
  };
}

/** Check-out date for a stay of `nights` starting on `checkIn`. */
export function checkOutAfter(checkIn: string, nights: number): string {
  return addDays(isoDate(checkIn, "checkIn"), Math.max(1, Math.floor(nights)));
}
