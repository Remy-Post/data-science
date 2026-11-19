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
  PACCAR: "PACCAR",
  PAYPAL: "PayPal",
  PDD: "PDD",
  PEPSICO: "PepsiCo",
};

/** Two words SEC writes apart that are one name: "AMAZON COM" is Amazon.com, "O REILLY" is O’Reilly. */
const PHRASES: readonly (readonly [RegExp, string])[] = [
  [/\bAMAZON COM\b/, "AMAZON.COM"],
  [/\bO REILLY\b/, "O'REILLY"],
  [/\bTAKE TWO\b/, "TAKE-TWO"],
];

/** A word set in capitals that is long enough to be a shouted name rather than an acronym ("INSMED" in "INSMED Inc"; "KLA", "NXP" and "PDD" are left alone). */
const SHOUTED = /^[A-Z][A-Z'’.-]{4,}$/;

function titleWord(word: string, whole: boolean): string {
  const bare = word.replace(/[,]/g, "");
  const brand = BRANDS[bare];
  if (brand) return word.replace(bare, brand);
  if (KEEP_UPPER.has(bare)) return word;
  // In a name that has lower case already, only a shouted word is touched.
  if (!whole && !SHOUTED.test(bare)) return word;
  // "AMAZON.COM" (put together above): Amazon.com, not Amazon.Com.
  if (bare === "AMAZON.COM") return word.replace(bare, "Amazon.com");
  // A word with an ampersand or a digit ("AT&T", "3M") is an acronym or a brand: leave it.
  if (/[&\d]/.test(word)) return word;
  // "INC." → "Inc.", "O'REILLY" → "O'Reilly", "ROCKET-LAB" → "Rocket-Lab".
  return word.toLowerCase().replace(/(^|[-'’])([a-z])/g, (_m, edge: string, letter: string) => edge + letter.toUpperCase());
}

/** The legal forms that take a full stop when the source left it off ("Co" in "Baker Hughes Co", "Inc" in "Strategy Inc"): one style across the site. */
const WITH_STOP: Readonly<Record<string, string>> = { inc: "Inc.", corp: "Corp.", co: "Co.", ltd: "Ltd." };

/** "plc" is written PLC, and a run of legal forms at the end of a name ("Co Inc") gets its full stops. Whatever else the source wrote is left. */
function legalForms(words: string[]): string[] {
  const out = [...words];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const m = /^([A-Za-z]+)\.?(,?)$/.exec(out[i] ?? "");
    const form = WITH_STOP[(m?.[1] ?? "").toLowerCase()];
    if (!m || !form) break;
    out[i] = form + (m[2] ?? "");
  }
  return out.map((w) => (/^plc,?$/i.test(w) ? w.replace(/plc/i, "PLC") : w));
}

/**
 * A company name as a reader should see it. A name written in capitals is put in title case, its registration suffix
 * ("/DE") dropped; a name with lower case already is left alone except for a word the source shouted ("INSMED Inc"). The legal
 * form is kept ("Inc.", "Corp.", "PLC", "N.V."), with one style for the full stop. One helper, used by the pages and the charts.
 */
export function companyName(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  const name = raw.trim().replace(/\s+/g, " ");
  if (name === "") return "";
  let phrased = name.replace(REGISTRATION, "");
  const whole = !/[a-z]/.test(phrased.replace(/\bplc\b/g, ""));
  if (whole) for (const [pattern, joined] of PHRASES) phrased = phrased.replace(pattern, joined);
  // One apostrophe, the typographic one ("O’Reilly"), however the source wrote it.
  return legalForms(phrased.split(" ").map((w) => titleWord(w, whole))).join(" ").replace(/(\p{L})'(\p{L})/gu, "$1’$2");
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
