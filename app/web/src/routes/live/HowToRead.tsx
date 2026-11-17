import type { ReactNode } from "react";
import { Mark, Nb, SealMark, Section, type MarkKind } from "../../ui";

type Definition = { term: string; mark: MarkKind | "seal"; meaning: ReactNode };

/**
 * The five definitions of docs/v1/PAGES.md, in that order, one sentence each. This is the only place the site defines
 * its terms. The wording of the baseline follows `meta.models` (the API's own description of it).
 */
export const DEFINITIONS: readonly Definition[] = [
  { term: "Locked", mark: "seal", meaning: "A prediction is locked when it is saved, with the time, before the company reports; the seal shows that time." },
  {
    term: "Baseline (B0)",
    mark: "b0",
    meaning: (
      <>
        The stock’s own typical <Nb>earnings-day</Nb> move: the average of its last eight.
      </>
    ),
  },
  { term: "Model (v0)", mark: "v0", meaning: "A linear model of a stock’s past moves, volatility and report session, frozen when the test began." },
  { term: "Options-implied move", mark: "implied", meaning: "The size of move that option prices implied before the report: what the market expected." },
  {
    term: "Realized move",
    mark: "real",
    meaning: (
      <>
        How far the stock’s close moved on the reaction day, up or down, as a share of the previous close; a hollow bar is “not confirmed”: no official filing was found to check
        the report day, so the day comes from the earnings calendar.
      </>
    ),
  },
];

/** "How to read this": a description list of the terms the charts use. Linked to as `#how-to-read`. */
export function HowToRead() {
  return (
    <Section id="how-to-read" title="How to read this">
      <dl className="grid max-w-measure gap-y-6">
        {DEFINITIONS.map((d) => (
          <div key={d.term} className="grid gap-y-1">
            <dt className="flex items-baseline gap-2 text-17 font-semibold">
              <span className="translate-y-px">{d.mark === "seal" ? <SealMark /> : <Mark kind={d.mark} />}</span>
              {d.term}
            </dt>
            <dd className="text-17 text-ink-2">{d.meaning}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
