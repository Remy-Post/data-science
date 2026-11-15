// Company names from the API are sometimes SEC upper case ("CISCO SYSTEMS, INC.", "ARM HOLDINGS PLC /UK"). docs/v1/PAGES.md:
// show them in title case with the legal suffix kept ("Cisco Systems, Inc."), by rule in one helper, never by a hand-kept list.

/** Legal-form words that stay as they are written in capitals. */
const KEEP_UPPER = new Set(["PLC", "LLC", "LP", "LLP", "NV", "N.V.", "SA", "S.A.", "AG", "SE", "ADR", "ETF", "USA", "US", "UK"]);

/** The state or country SEC adds after a name: " /DE", " /UK", "/MO/", "INC/DE". It is not part of the company's name. */
const REGISTRATION = /\s*\/[A-Z]{2,3}\/?\s*$/;

function titleWord(word: string): string {
  if (KEEP_UPPER.has(word.replace(/[,]/g, ""))) return word;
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
  return name
    .replace(REGISTRATION, "")
    .split(" ")
    .map(titleWord)
    .join(" ");
}
