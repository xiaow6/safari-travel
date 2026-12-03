/**
 * Demo travel provider: curated local catalogue, deterministic generated
 * inventory for other city pairs, and stable simulated references.
 * Makes no network requests and never contacts a real supplier.
 */

import { generateFlights, generateHotels } from "../../agents/inventory-gen";
import { demoReference } from "../../agents/demo-reference";
import { getDemoNow, getRuntimeMode } from "../../server/config";
import type {
  BeeLevel,
  CabinClass,
  CancellationRequest,
  CancellationResult,
  FlightOffer,
  FlightSearchQuery,
  FlightSearchResult,
  HotelOffer,
  HotelSearchQuery,
  HotelSearchResult,
  ReservationRequest,
  ReservationResult,
  TravelProvider,
} from "../types";

/** Simulated holds last one business day. */
export const DEMO_HOLD_TTL_MS = 24 * 60 * 60 * 1000;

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

/** Reference prefixes shown to users; anything not a flight or hotel is a ground voucher. */
function referencePrefix(kind: ReservationRequest["kind"]): string {
  return kind === "flight" ? "PNR" : kind === "hotel" ? "HTL" : "GRD";
}

/** Business clock: the fixed demo calendar in demo mode, wall time otherwise. */
function businessNow(): number {
  return getRuntimeMode().mode === "demo" ? getDemoNow().getTime() : Date.now();
}

export interface DemoTravelProviderOptions {
  /** Clock used to stamp hold expiry. Defaults to the business clock. */
  now?: () => number;
}

export function createDemoTravelProvider(options: DemoTravelProviderOptions = {}): TravelProvider {
  const now = options.now ?? businessNow;
  return {
    id: "demo",
    holdTtlMs: DEMO_HOLD_TTL_MS,

    async searchFlights(query: FlightSearchQuery): Promise<FlightSearchResult> {
      const pax = query.passengers;
      // Curated catalogue first so seeded scenarios stay deterministic.
      const fromUp = query.origin.toUpperCase();
      const toUp = query.destination.toUpperCase();
      const fixed = FLIGHT_CATALOGUE.filter(
        (f) => f.from === fromUp && f.to === toUp && f.classCabin === query.cabin && f.seatsAvailable >= pax,
      ).sort((a, b) => a.bbeeLevel - b.bbeeLevel || a.pricePerSeatZar - b.pricePerSeatZar);
      if (fixed.length > 0) {
        return { offers: fixed.map((f): FlightOffer => ({ ...f, totalForPaxZar: f.pricePerSeatZar * pax })) };
      }
      // Fallback: procedural generator. Works for any pair of known cities.
      const generated = generateFlights({ from: query.origin, to: query.destination, paxCount: pax, cabin: query.cabin });
      return { offers: generated.map((f): FlightOffer => ({ ...f, totalForPaxZar: f.pricePerSeatZar * pax })) };
    },

    async searchHotels(query: HotelSearchQuery): Promise<HotelSearchResult> {
      const { nights, rooms } = query;
      const cityUp = query.city.toUpperCase();
      const fixed = HOTEL_CATALOGUE.filter((h) => h.city === cityUp).sort(
        (a, b) => a.bbeeLevel - b.bbeeLevel || a.perNightZar - b.perNightZar,
      );
      if (fixed.length > 0) {
        return {
          offers: fixed.map((h): HotelOffer => ({
            ...h,
            totalForStayZar: h.perNightZar * nights * rooms,
            nights,
            rooms,
            withinPolicy: true,
          })),
        };
      }
      const generated = generateHotels({ city: query.city, nights, rooms });
      return {
        offers: generated.map((h): HotelOffer => ({
          ...h,
          totalForStayZar: h.perNightZar * nights * rooms,
          nights,
          rooms,
        })),
      };
    },

    async reserve(request: ReservationRequest): Promise<ReservationResult> {
      return {
        reference: demoReference(referencePrefix(request.kind), request.tripId, request.legIndex, request.vendor, request.amountZar),
        status: "held",
        holdExpiresAt: new Date(now() + DEMO_HOLD_TTL_MS).toISOString(),
      };
    },

    async cancel(request: CancellationRequest): Promise<CancellationResult> {
      return { reference: request.reference, status: "cancelled", cancelledAt: new Date().toISOString() };
    },
  };
}
