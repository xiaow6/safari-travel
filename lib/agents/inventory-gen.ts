/**
 * Procedural mock inventory.
 *
 * The hardcoded FLIGHT_INVENTORY / HOTEL_INVENTORY in tools.ts only
 * covers ZA + Lagos routes. The agent needs to be usable for any
 * city-pair the user types — Hangzhou→Beijing, London→Singapore,
 * Cairo→Cape Town — without us seeding fixture data for every route.
 *
 * This file:
 *   1. Resolves a free-text name ("Beijing", "北京", "PEK") to an
 *      IATA code via a small city directory.
 *   2. Generates 3-5 realistic flight options between any two cities
 *      using region-aware airline rosters, distance-based duration,
 *      and a deterministic hash on (from,to) so identical queries
 *      always return the same result.
 *   3. Generates 4 hotel options for any destination city using a
 *      simple name pool + price band derived from a city tier table.
 *
 * Replaces FLIGHT_INVENTORY only when the requested route is NOT in
 * the existing hardcoded list — the ZA fixtures stay deterministic
 * for the seeded scenario tests.
 */

/* ============================================================ */
/* City directory                                                */
/* ============================================================ */

export type Region = "ZA" | "AFR" | "CN" | "ASIA" | "EU" | "ME" | "NA" | "OCE";

export interface CityEntry {
  iata: string;
  name: string;
  /** Lowercase aliases including translations the LLM might emit. */
  aliases: string[];
  country: string;
  region: Region;
  /** Tier 1 = top-tier business hub (NYC, LON, SHA), tier 3 = secondary. */
  tier: 1 | 2 | 3;
  /** Approx coords for great-circle distance — rough is fine. */
  lat: number;
  lng: number;
}

export const CITIES: CityEntry[] = [
  // South Africa
  { iata: "JNB", name: "Johannesburg", aliases: ["johannesburg", "joburg", "joberg", "jhb"], country: "ZA", region: "ZA", tier: 1, lat: -26.1, lng: 28.2 },
  { iata: "CPT", name: "Cape Town", aliases: ["cape town", "kaapstad"], country: "ZA", region: "ZA", tier: 1, lat: -33.97, lng: 18.6 },
  { iata: "DUR", name: "Durban", aliases: ["durban"], country: "ZA", region: "ZA", tier: 2, lat: -29.6, lng: 31.1 },
  { iata: "PLZ", name: "Gqeberha", aliases: ["port elizabeth", "gqeberha", "pe"], country: "ZA", region: "ZA", tier: 3, lat: -33.98, lng: 25.6 },
  { iata: "GRJ", name: "George", aliases: ["george"], country: "ZA", region: "ZA", tier: 3, lat: -34.0, lng: 22.4 },

  // Africa
  { iata: "LOS", name: "Lagos", aliases: ["lagos"], country: "NG", region: "AFR", tier: 1, lat: 6.6, lng: 3.3 },
  { iata: "NBO", name: "Nairobi", aliases: ["nairobi"], country: "KE", region: "AFR", tier: 1, lat: -1.3, lng: 36.9 },
  { iata: "CAI", name: "Cairo", aliases: ["cairo"], country: "EG", region: "AFR", tier: 1, lat: 30.0, lng: 31.4 },
  { iata: "CMN", name: "Casablanca", aliases: ["casablanca"], country: "MA", region: "AFR", tier: 1, lat: 33.4, lng: -7.6 },
  { iata: "ADD", name: "Addis Ababa", aliases: ["addis ababa"], country: "ET", region: "AFR", tier: 1, lat: 9.0, lng: 38.8 },

  // China (mainland + HK)
  { iata: "PEK", name: "Beijing", aliases: ["beijing", "北京", "peking"], country: "CN", region: "CN", tier: 1, lat: 40.1, lng: 116.6 },
  { iata: "PVG", name: "Shanghai", aliases: ["shanghai", "上海"], country: "CN", region: "CN", tier: 1, lat: 31.1, lng: 121.8 },
  { iata: "HGH", name: "Hangzhou", aliases: ["hangzhou", "杭州"], country: "CN", region: "CN", tier: 2, lat: 30.2, lng: 120.4 },
  { iata: "CAN", name: "Guangzhou", aliases: ["guangzhou", "广州"], country: "CN", region: "CN", tier: 1, lat: 23.4, lng: 113.3 },
  { iata: "SZX", name: "Shenzhen", aliases: ["shenzhen", "深圳"], country: "CN", region: "CN", tier: 1, lat: 22.6, lng: 113.8 },
  { iata: "CTU", name: "Chengdu", aliases: ["chengdu", "成都"], country: "CN", region: "CN", tier: 2, lat: 30.6, lng: 103.9 },
  { iata: "HKG", name: "Hong Kong", aliases: ["hong kong", "hongkong", "香港"], country: "HK", region: "CN", tier: 1, lat: 22.3, lng: 113.9 },

  // Asia
  { iata: "SIN", name: "Singapore", aliases: ["singapore", "新加坡"], country: "SG", region: "ASIA", tier: 1, lat: 1.4, lng: 103.9 },
  { iata: "BKK", name: "Bangkok", aliases: ["bangkok", "曼谷"], country: "TH", region: "ASIA", tier: 1, lat: 13.7, lng: 100.7 },
  { iata: "KUL", name: "Kuala Lumpur", aliases: ["kuala lumpur"], country: "MY", region: "ASIA", tier: 1, lat: 3.1, lng: 101.7 },
  { iata: "NRT", name: "Tokyo", aliases: ["tokyo", "东京", "hnd"], country: "JP", region: "ASIA", tier: 1, lat: 35.8, lng: 140.4 },
  { iata: "ICN", name: "Seoul", aliases: ["seoul", "首尔"], country: "KR", region: "ASIA", tier: 1, lat: 37.5, lng: 126.4 },
  { iata: "DEL", name: "Delhi", aliases: ["delhi", "new delhi"], country: "IN", region: "ASIA", tier: 1, lat: 28.6, lng: 77.1 },
  { iata: "BOM", name: "Mumbai", aliases: ["mumbai", "bombay"], country: "IN", region: "ASIA", tier: 1, lat: 19.1, lng: 72.9 },

  // Europe
  { iata: "LHR", name: "London", aliases: ["london", "伦敦"], country: "GB", region: "EU", tier: 1, lat: 51.5, lng: -0.5 },
  { iata: "CDG", name: "Paris", aliases: ["paris", "巴黎"], country: "FR", region: "EU", tier: 1, lat: 49.0, lng: 2.5 },
  { iata: "FRA", name: "Frankfurt", aliases: ["frankfurt"], country: "DE", region: "EU", tier: 1, lat: 50.0, lng: 8.6 },
  { iata: "AMS", name: "Amsterdam", aliases: ["amsterdam"], country: "NL", region: "EU", tier: 1, lat: 52.3, lng: 4.8 },
  { iata: "MAD", name: "Madrid", aliases: ["madrid"], country: "ES", region: "EU", tier: 1, lat: 40.5, lng: -3.6 },
  { iata: "ZRH", name: "Zurich", aliases: ["zurich"], country: "CH", region: "EU", tier: 1, lat: 47.5, lng: 8.5 },
  { iata: "IST", name: "Istanbul", aliases: ["istanbul"], country: "TR", region: "EU", tier: 1, lat: 41.0, lng: 28.8 },

  // Middle East
  { iata: "DXB", name: "Dubai", aliases: ["dubai", "迪拜"], country: "AE", region: "ME", tier: 1, lat: 25.3, lng: 55.4 },
  { iata: "DOH", name: "Doha", aliases: ["doha"], country: "QA", region: "ME", tier: 1, lat: 25.3, lng: 51.6 },
  { iata: "AUH", name: "Abu Dhabi", aliases: ["abu dhabi"], country: "AE", region: "ME", tier: 1, lat: 24.4, lng: 54.7 },

  // North America
  { iata: "JFK", name: "New York", aliases: ["new york", "nyc"], country: "US", region: "NA", tier: 1, lat: 40.6, lng: -73.8 },
  { iata: "LAX", name: "Los Angeles", aliases: ["los angeles", "la"], country: "US", region: "NA", tier: 1, lat: 33.9, lng: -118.4 },
  { iata: "SFO", name: "San Francisco", aliases: ["san francisco", "sf"], country: "US", region: "NA", tier: 1, lat: 37.6, lng: -122.4 },
  { iata: "YYZ", name: "Toronto", aliases: ["toronto"], country: "CA", region: "NA", tier: 1, lat: 43.7, lng: -79.6 },

  // Oceania
  { iata: "SYD", name: "Sydney", aliases: ["sydney"], country: "AU", region: "OCE", tier: 1, lat: -33.9, lng: 151.2 },
  { iata: "MEL", name: "Melbourne", aliases: ["melbourne"], country: "AU", region: "OCE", tier: 1, lat: -37.7, lng: 144.8 },
];

/** Resolve a free-text name or IATA to a city. Returns undefined if no match. */
export function resolveCity(input: string | undefined): CityEntry | undefined {
  if (!input) return undefined;
  const s = input.trim().toLowerCase();
  if (!s) return undefined;
  // Exact IATA match
  const upper = s.toUpperCase();
  const byIata = CITIES.find((c) => c.iata === upper);
  if (byIata) return byIata;
  // Alias match
  return CITIES.find((c) => c.aliases.some((a) => a === s)) ??
    CITIES.find((c) => c.aliases.some((a) => s.includes(a) || a.includes(s)));
}

/* ============================================================ */
/* Distance + duration                                           */
/* ============================================================ */

function greatCircleKm(a: CityEntry, b: CityEntry): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const x =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLng / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return Math.round(2 * R * Math.asin(Math.sqrt(x)));
}

/** Rough jet block time: 30 min fixed taxi/climb + km / 850 km/h cruise. */
function blockMinutes(km: number): number {
  return Math.round(30 + (km / 850) * 60);
}

/* ============================================================ */
/* Region airline rosters                                        */
/* ============================================================ */

interface AirlineSpec {
  name: string;
  iata: string;
  /** Optional BBBEE level only set for ZA carriers. */
  bbeeLevel?: 1 | 2 | 3 | 4;
  /** Brand color used by UI. */
  color: string;
  /** Quality factor (1 = budget LCC, 3 = full-service flag carrier). */
  tier: 1 | 2 | 3;
}

const ROSTERS: Record<Region, AirlineSpec[]> = {
  ZA: [
    { name: "FlySafair", iata: "FA", bbeeLevel: 1, color: "#1E4F9E", tier: 1 },
    { name: "Mango", iata: "JE", bbeeLevel: 2, color: "#F47820", tier: 1 },
    { name: "SAA", iata: "SA", bbeeLevel: 1, color: "#0067B8", tier: 3 },
    { name: "Airlink", iata: "4Z", bbeeLevel: 2, color: "#1B5E20", tier: 2 },
    { name: "LIFT", iata: "GE", bbeeLevel: 2, color: "#0A0C0E", tier: 2 },
  ],
  AFR: [
    { name: "Kenya Airways", iata: "KQ", color: "#C8102E", tier: 3 },
    { name: "Ethiopian", iata: "ET", color: "#5C8A00", tier: 3 },
    { name: "EgyptAir", iata: "MS", color: "#0067B8", tier: 2 },
    { name: "RwandAir", iata: "WB", color: "#1B5E20", tier: 2 },
  ],
  CN: [
    { name: "Air China", iata: "CA", color: "#C8102E", tier: 3 },
    { name: "China Eastern", iata: "MU", color: "#1E4F9E", tier: 3 },
    { name: "China Southern", iata: "CZ", color: "#1B5E20", tier: 3 },
    { name: "Hainan Airlines", iata: "HU", color: "#D4A017", tier: 2 },
    { name: "Spring Airlines", iata: "9C", color: "#F47820", tier: 1 },
    { name: "Cathay Pacific", iata: "CX", color: "#006564", tier: 3 },
  ],
  ASIA: [
    { name: "Singapore Airlines", iata: "SQ", color: "#1E4F9E", tier: 3 },
    { name: "Cathay Pacific", iata: "CX", color: "#006564", tier: 3 },
    { name: "Thai Airways", iata: "TG", color: "#5E2D7C", tier: 3 },
    { name: "ANA", iata: "NH", color: "#1B5E20", tier: 3 },
    { name: "Korean Air", iata: "KE", color: "#0067B8", tier: 3 },
    { name: "AirAsia", iata: "AK", color: "#C8102E", tier: 1 },
  ],
  EU: [
    { name: "British Airways", iata: "BA", color: "#075aaa", tier: 3 },
    { name: "Lufthansa", iata: "LH", color: "#F4D03F", tier: 3 },
    { name: "Air France", iata: "AF", color: "#1E4F9E", tier: 3 },
    { name: "KLM", iata: "KL", color: "#1E4F9E", tier: 3 },
    { name: "Virgin Atlantic", iata: "VS", color: "#C8102E", tier: 3 },
  ],
  ME: [
    { name: "Emirates", iata: "EK", color: "#C8102E", tier: 3 },
    { name: "Qatar Airways", iata: "QR", color: "#5E2D7C", tier: 3 },
    { name: "Etihad", iata: "EY", color: "#D4A017", tier: 3 },
  ],
  NA: [
    { name: "Delta", iata: "DL", color: "#C8102E", tier: 3 },
    { name: "United", iata: "UA", color: "#1E4F9E", tier: 3 },
    { name: "American", iata: "AA", color: "#075aaa", tier: 3 },
    { name: "Air Canada", iata: "AC", color: "#C8102E", tier: 3 },
  ],
  OCE: [
    { name: "Qantas", iata: "QF", color: "#C8102E", tier: 3 },
    { name: "Virgin Australia", iata: "VA", color: "#C8102E", tier: 2 },
  ],
};

/**
 * Carriers that plausibly fly route from→to.
 * Heuristic: home-region carriers of from + home-region carriers of to
 * + intercontinental hub carriers (ME) if the regions differ.
 */
function carriersFor(from: CityEntry, to: CityEntry): AirlineSpec[] {
  const pool = new Set<AirlineSpec>();
  ROSTERS[from.region].forEach((a) => pool.add(a));
  ROSTERS[to.region].forEach((a) => pool.add(a));
  if (from.region !== to.region) {
    // Long-haul connections often go via ME hubs.
    ROSTERS.ME.forEach((a) => pool.add(a));
  }
  return Array.from(pool);
}

/* ============================================================ */
/* Deterministic PRNG                                            */
/* ============================================================ */

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return h;
}

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ============================================================ */
/* Flight generation                                             */
/* ============================================================ */

export interface GeneratedFare {
  carrier: string;
  flightCode: string;
  from: string; // IATA
  to: string;
  depTime: string;
  arrTime: string;
  durationMinutes: number;
  classCabin: "eco" | "premium-eco" | "biz";
  pricePerSeatZar: number;
  bbeeLevel?: 1 | 2 | 3 | 4;
  seatsAvailable: number;
  aircraft: string;
  co2Kg: number;
  onTimePct: number;
}

/** Rough price band in ZAR per seat by distance + cabin. */
function priceBand(km: number, cabin: "eco" | "premium-eco" | "biz", tierFactor: number): [number, number] {
  // Base eco price grows sublinearly with distance.
  let base = 600 + km * 0.85;
  if (cabin === "premium-eco") base *= 1.7;
  if (cabin === "biz") base *= 3.4;
  base *= tierFactor; // budget LCC under, flag over
  return [Math.round(base * 0.92), Math.round(base * 1.18)];
}

const AIRCRAFT_BY_DIST: Array<[number, string]> = [
  [800, "Embraer E190"],
  [2500, "Airbus A320"],
  [5000, "Boeing 737-800"],
  [10000, "Airbus A330-300"],
  [20000, "Boeing 777-300ER"],
];

function aircraftFor(km: number, rnd: () => number): string {
  for (const [max, plane] of AIRCRAFT_BY_DIST) {
    if (km <= max) return plane;
  }
  return rnd() < 0.5 ? "Airbus A350-900" : "Boeing 787-9";
}

/** Format a 24h time HH:MM by adding minutes to a base. */
function hhmm(minutesSinceMidnight: number): string {
  const m = ((minutesSinceMidnight % (24 * 60)) + 24 * 60) % (24 * 60);
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export interface GenerateFlightsArgs {
  from: string | undefined; // free-text or IATA
  to: string;
  paxCount?: number;
  cabin?: "eco" | "premium-eco" | "biz";
}

/** Returns generated fares for any city pair. Empty array if either city is unresolvable. */
export function generateFlights(args: GenerateFlightsArgs): GeneratedFare[] {
  const fromCity = resolveCity(args.from);
  const toCity = resolveCity(args.to);
  if (!fromCity || !toCity || fromCity.iata === toCity.iata) return [];

  const km = greatCircleKm(fromCity, toCity);
  const dur = blockMinutes(km);
  const carriers = carriersFor(fromCity, toCity);
  const rnd = mulberry32(hash(`${fromCity.iata}|${toCity.iata}`));
  const cabin = (args.cabin ?? "eco") as GeneratedFare["classCabin"];
  const pax = Math.max(1, args.paxCount ?? 1);

  // Pick 4-5 distinct carriers, sorted so the cheapest LCC + best flag carrier both show.
  const picks = [...carriers]
    .sort((a, b) => a.tier - b.tier)
    .slice(0, Math.min(5, carriers.length));

  // Spread departures across the day. Anchor early-morning + mid-morning + afternoon + evening.
  const baseDeparts = [6 * 60 + 10, 8 * 60 + 0, 9 * 60 + 30, 13 * 60 + 40, 18 * 60 + 50];

  return picks.map((a, i): GeneratedFare => {
    const [lo, hi] = priceBand(km, cabin, a.tier === 1 ? 0.78 : a.tier === 3 ? 1.18 : 1.0);
    const price = Math.round(lo + rnd() * (hi - lo));
    const dep = baseDeparts[i % baseDeparts.length] + Math.floor(rnd() * 15);
    const arr = dep + dur;
    const flightNum = 100 + (Math.floor(rnd() * 900));
    return {
      carrier: a.name,
      flightCode: `${a.iata}${flightNum}`,
      from: fromCity.iata,
      to: toCity.iata,
      depTime: hhmm(dep),
      arrTime: hhmm(arr),
      durationMinutes: dur,
      classCabin: cabin,
      pricePerSeatZar: price,
      bbeeLevel: a.bbeeLevel,
      seatsAvailable: 6 + Math.floor(rnd() * 30),
      aircraft: aircraftFor(km, rnd),
      co2Kg: Math.round(km * 0.085),
      onTimePct: 80 + Math.floor(rnd() * 18),
    };
  });
}

/* ============================================================ */
/* Hotel generation                                              */
/* ============================================================ */

export interface GeneratedHotel {
  name: string;
  area: string;
  city: string; // IATA
  perNightZar: number;
  bbeeLevel?: 1 | 2 | 3 | 4;
  rating: number;
  eskomBackup: boolean;
  walkingMinutesToHub: number;
  distanceToOfficeKm?: number;
  withinPolicy: boolean;
  reviewsCount?: number;
}

const HOTEL_BRANDS_INTL = [
  { brand: "Hilton Garden Inn", tier: 2 },
  { brand: "Marriott", tier: 3 },
  { brand: "Hyatt Regency", tier: 3 },
  { brand: "Holiday Inn", tier: 2 },
  { brand: "Sheraton", tier: 3 },
  { brand: "Crowne Plaza", tier: 2 },
  { brand: "Pullman", tier: 2 },
  { brand: "Westin", tier: 3 },
  { brand: "InterContinental", tier: 3 },
  { brand: "Novotel", tier: 2 },
];

const HOTEL_BRANDS_CN = [
  { brand: "Hilton", tier: 3 },
  { brand: "JW Marriott", tier: 3 },
  { brand: "Banyan Tree", tier: 3 },
  { brand: "Crowne Plaza", tier: 2 },
  { brand: "Wanda Realm", tier: 2 },
  { brand: "Atour", tier: 2 },
  { brand: "Hanting", tier: 1 },
  { brand: "Jin Jiang Inn", tier: 1 },
];

const HOTEL_BRANDS_ZA = [
  { brand: "Radisson Red", tier: 2 },
  { brand: "Protea Hotel", tier: 2 },
  { brand: "The Westin", tier: 3 },
  { brand: "City Lodge", tier: 1 },
];

const AREA_BY_CITY: Record<string, string[]> = {
  PEK: ["CBD", "Sanlitun", "Wangfujing", "Chaoyang"],
  PVG: ["Lujiazui", "Xintiandi", "Jing'an", "Pudong Airport"],
  HGH: ["West Lake", "Xiaoshan", "Yuhang", "Wulin Square"],
  CAN: ["Tianhe", "Yuexiu", "Pearl River"],
  SZX: ["Futian", "Nanshan", "Luohu"],
  HKG: ["Central", "Tsim Sha Tsui", "Causeway Bay", "Wan Chai"],
  SIN: ["Marina Bay", "Orchard", "Sentosa"],
  LHR: ["Mayfair", "Westminster", "South Kensington", "Canary Wharf"],
  CDG: ["Champs-Élysées", "Le Marais", "Saint-Germain"],
  DXB: ["Downtown", "DIFC", "Marina", "Jumeirah"],
  JNB: ["Sandton", "Rosebank", "Melrose Arch"],
  CPT: ["V&A Waterfront", "Sea Point", "Foreshore", "Camps Bay"],
  DUR: ["Umhlanga", "uShaka", "Berea"],
  LOS: ["Victoria Island", "Ikoyi", "Lekki"],
};

const DEFAULT_AREAS = ["City Center", "Business District", "Airport"];

export interface GenerateHotelsArgs {
  city: string; // IATA or free text
  nights?: number;
  rooms?: number;
}

export function generateHotels(args: GenerateHotelsArgs): GeneratedHotel[] {
  const cityEntry = resolveCity(args.city);
  if (!cityEntry) return [];
  const nights = Math.max(1, args.nights ?? 1);
  const rooms = Math.max(1, args.rooms ?? 1);
  const rnd = mulberry32(hash(`hotel|${cityEntry.iata}`));

  const brands =
    cityEntry.region === "CN"
      ? HOTEL_BRANDS_CN
      : cityEntry.region === "ZA"
      ? HOTEL_BRANDS_ZA
      : HOTEL_BRANDS_INTL;

  const areas = AREA_BY_CITY[cityEntry.iata] ?? DEFAULT_AREAS;

  // Base price by city tier — ZAR per night.
  const basePerNight =
    cityEntry.tier === 1 ? 2400 : cityEntry.tier === 2 ? 1600 : 1100;
  const localFactor =
    cityEntry.region === "EU" || cityEntry.region === "NA"
      ? 2.1
      : cityEntry.region === "ME" || cityEntry.region === "OCE"
      ? 1.7
      : cityEntry.region === "ASIA" || cityEntry.region === "CN"
      ? 1.2
      : 1.0;

  const picks = brands.slice(0, 4);
  return picks.map((b, i): GeneratedHotel => {
    const area = areas[i % areas.length];
    const tierMul = b.tier === 1 ? 0.7 : b.tier === 3 ? 1.5 : 1.0;
    const perNight = Math.round(basePerNight * localFactor * tierMul * (0.9 + rnd() * 0.25));
    const rating = 7.6 + rnd() * 2.0;
    return {
      name: `${b.brand} ${cityEntry.name}`,
      area,
      city: cityEntry.iata,
      perNightZar: perNight,
      bbeeLevel: cityEntry.region === "ZA" ? ((1 + Math.floor(rnd() * 2)) as 1 | 2) : undefined,
      rating: Math.round(rating * 10) / 10,
      eskomBackup: cityEntry.region === "ZA",
      walkingMinutesToHub: 2 + Math.floor(rnd() * 25),
      distanceToOfficeKm: Math.round((0.4 + rnd() * 4) * 10) / 10,
      withinPolicy: tierMul <= 1.0,
      reviewsCount: 600 + Math.floor(rnd() * 4000),
    };
  });
}
