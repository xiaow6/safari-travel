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
  const generated = generateFlights({ from, to, paxCount: 1, cabin }).filter((g) => !out.some((f) => f.flightCode === g.flightCode));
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

/** At least MIN_OPTIONS hotels, every one rated; added hotels come after the base list. */
function deepenHotels(base: readonly Hotel[], city: string): Hotel[] {
  const rated = (h: Hotel): Hotel => ({ ...h, bbeeLevel: h.bbeeLevel ?? supplierBeeLevel(h.name) });
  const out = base.map(rated);
  if (out.length >= MIN_OPTIONS) return out;
  for (const g of generateHotels({ city, nights: 1, rooms: 1 })) {
    if (out.length >= MIN_OPTIONS) break;
    if (!out.some((h) => h.name === g.name)) out.push(rated(g));
  }
  return out;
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
  const base: Fare[] = fixed.length > 0 ? fixed : generateFlights({ from, to, paxCount: pax, cabin: query.cabin });
  const fares = deepenFares(base, from, to, query.cabin, pax);
  const stamp = quoteStamp(quotedMs);
  return {
    offers: fares.map((f): FlightOffer => ({
      ...f,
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
