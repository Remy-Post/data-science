// The pipeline's reason for a missing implied move, in words a reader can use. The API's `null_reason` is raw pipeline text (snapshot file
// stamps, quote rules, status codes, one clause per snapshot): it is never shown as it is, in a readout, a table or a title.

/**
 * A missing cell's reason in plain words: the API's reason is the pipeline's raw text (snapshot file codes, quote rules, status
 * codes), which a reader cannot use. One of four sentences, by what the raw text names.
 */
export function plainReason(raw: string | null): string {
  if (raw === null) return "No value.";
  if (raw.includes("ticker_status_no_options")) return "This company has no listed options.";
  if (raw.includes("ticker_status_http")) return "The options source did not return this company that day.";
  if (raw.includes("stale_chain") || raw.includes("cboe_timestamp")) return "The option quotes that day were stale or came before the market opened.";
  return "No usable option quote in either snapshot that day.";
}
