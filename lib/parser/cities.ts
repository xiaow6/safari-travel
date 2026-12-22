/**
 * City mentions in a request (round 12 Z1). Bounded and explicit:
 *
 *   - City names and long aliases ("Cape Town", "joburg") match as whole
 *     words, in any case.
 *   - Airport codes and short aliases ("LOS", "JHB", "PE", "LA") match only
 *     when written as a code: upper case, standing alone or joined by a
 *     dash or slash ("JNB-LOS"). "Add", "and", "can", "per", "los", "to"
 *     inside a sentence never name a city.
 *   - In a sentence written mostly in capitals, codes are not read at all:
 *     there "CAN" or "ADD" is a word, not an airport.
 *   - A word that only begins a city name ("Add" for Addis Ababa) never
 *     matches: matches are whole words of the full name or alias.
 */
import { CITIES, type CityEntry as City } from "../agents/inventory-gen";

/** Translations of city names, matched as written. */
const EXTRA_ALIASES: Record<string, string[]> = {
  JNB: ["约翰内斯堡", "约堡"], CPT: ["开普敦"], DUR: ["德班"],
  LOS: ["拉各斯"], NBO: ["内罗毕"], CAI: ["开罗"], CMN: ["卡萨布兰卡"],
  JFK: ["纽约"], LAX: ["洛杉矶"], SFO: ["旧金山"], SYD: ["悉尼"],
};

/** Aliases this short are abbreviations: they count only when written as a code. */
const CODE_LENGTH = 3;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const CJK = /[\u3400-\u9fff]/;

export interface CityMention {
  city: City;
  index: number;
  length: number;
}

/** Whether most of the Latin words are written in capitals (a shouted sentence). */
function mostlyCapitals(text: string): boolean {
  const words = text.match(/[A-Za-z]{2,}/g) ?? [];
  if (words.length < 3) return false;
  return words.filter((w) => w === w.toUpperCase()).length / words.length > 0.5;
}

/** The cities a text names, in the order written (one mention per city, the first). */
export function cityMentions(text: string): CityMention[] {
  const codesAllowed = !mostlyCapitals(text);
  return CITIES.flatMap((city) => {
    const words = [city.name, ...city.aliases].filter((name) => CJK.test(name) || name.replace(/\s/g, "").length > CODE_LENGTH);
    const codes = [city.iata, ...city.aliases.filter((name) => !CJK.test(name) && name.replace(/\s/g, "").length <= CODE_LENGTH)];
    const found: CityMention[] = [];
    for (const name of [...words, ...(EXTRA_ALIASES[city.iata] ?? [])]) {
      const pattern = CJK.test(name) ? escapeRe(name) : `(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`;
      const match = new RegExp(pattern, CJK.test(name) ? "" : "iu").exec(text);
      if (match) found.push({ city, index: match.index, length: match[0].length });
    }
    if (codesAllowed) {
      for (const code of codes) {
        // Exactly the code in capitals, not part of a longer word.
        const match = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(code.toUpperCase())}(?![\\p{L}\\p{N}])`, "u").exec(text);
        if (match) found.push({ city, index: match.index, length: match[0].length });
      }
    }
    return found.sort((a, b) => a.index - b.index || b.length - a.length).slice(0, 1);
  }).sort((a, b) => a.index - b.index);
}
