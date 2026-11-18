// Company names from the API are sometimes SEC upper case ("CISCO SYSTEMS, INC.", "ARM HOLDINGS PLC /UK"). docs/v1/PAGES.md:
// show them in title case with the legal suffix kept ("Cisco Systems, Inc."), by rule in one helper, never by a hand-kept list.

/** Legal-form words that stay as they are written in capitals. */
const KEEP_UPPER = new Set(["PLC", "LLC", "LP", "LLP", "NV", "N.V.", "SA", "S.A.", "AG", "SE", "ADR", "ETF", "USA", "US", "UK"]);

/** The state or country SEC adds after a name: " /DE", " /UK", "/MO/", "INC/DE", "INC / MA". It is not part of the company's name. */
const REGISTRATION = /\s*\/\s*[A-Z]{2,3}\/?\s*$/;

/**
 * Brand spellings a rule cannot recover from capitals (a camel-case brand, an acronym, a name SEC splits). Words that are
 * in `config/universe.csv` under another casing than title case; keyed by the upper-case word. A name that is not here
 * is put in title case.
 */
export const BRANDS: Readonly<Record<string, string>> = {
  APPLOVIN: "AppLovin",
  ARM: "Arm",
  ASML: "ASML",
  ASTRAZENECA: "AstraZeneca",
  COREWEAVE: "CoreWeave",
  COSTAR: "CoStar",
  CROWDSTRIKE: "CrowdStrike",
  CSX: "CSX",
  DEXCOM: "DexCom",
  DOORDASH: "DoorDash",
  GE: "GE",
  IDEXX: "IDEXX",
  KLA: "KLA",
  MERCADOLIBRE: "MercadoLibre",
  NVIDIA: "NVIDIA",
  NXP: "NXP",
  PAYPAL: "PayPal",
  PDD: "PDD",
  PEPSICO: "PepsiCo",
};

/** Two words SEC writes apart that are one name: "AMAZON COM" is Amazon.com, "O REILLY" is O'Reilly. */
const PHRASES: readonly (readonly [RegExp, string])[] = [
  [/\bAMAZON COM\b/, "AMAZON.COM"],
  [/\bO REILLY\b/, "O'REILLY"],
];

function titleWord(word: string): string {
  const bare = word.replace(/[,]/g, "");
  const brand = BRANDS[bare];
  if (brand) return word.replace(bare, brand);
  if (KEEP_UPPER.has(bare)) return word;
  // "AMAZON.COM" (put together above): Amazon.com, not Amazon.Com.
  if (bare === "AMAZON.COM") return word.replace(bare, "Amazon.com");
  // A word with an ampersand or a digit ("AT&T", "3M") is an acronym or a brand: leave it.
  if (/[&\d]/.test(word)) return word;
  // "INC." → "Inc.", "O'REILLY" → "O'Reilly", "ROCKET-LAB" → "Rocket-Lab".
  return word.toLowerCase().replace(/(^|[-'’])([a-z])/g, (_m, edge: string, letter: string) => edge + letter.toUpperCase());
}

/**
 * A company name as a reader should see it. A name that already has lower-case letters is left alone (the source took
 * care over it); an all-upper-case name is put in title case, its registration suffix ("/DE") dropped and its legal form
 * kept ("Inc.", "Corp", "PLC").
 */
export function companyName(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  const name = raw.trim().replace(/\s+/g, " ");
  if (name === "" || /[a-z]/.test(name)) return name;
  let phrased = name.replace(REGISTRATION, "");
  for (const [pattern, joined] of PHRASES) phrased = phrased.replace(pattern, joined);
  return phrased
    .split(" ")
    .map(titleWord)
    .join(" ");
}

/** Legal forms a sentence leaves out: "Cisco Systems, Inc." is Cisco Systems when it is the subject of a sentence. */
const LEGAL_FORM = /(?:,\s*|\s+)(?:inc\.?|corp\.?|corporation|co\.?|company|ltd\.?|limited|plc|llc|n\.v\.|nv|s\.a\.|sa|ag|se)$/i;

/** The name as the subject of a sentence: {@link companyName} without its legal form ("Cisco Systems, Inc." becomes "Cisco Systems"). A name that is only a legal form is kept. */
export function plainCompanyName(raw: string | null | undefined): string {
  let name = companyName(raw);
  for (let i = 0; i < 2; i += 1) {
    const shorter = name.replace(LEGAL_FORM, "").trim();
    if (shorter === "" || shorter === name) break;
    name = shorter;
  }
  return name;
}
