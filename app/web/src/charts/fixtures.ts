import { isPayload, type PayloadOf, type ResourceName } from "../api";
import liveJson from "./__fixtures__/live.json";
import metaJson from "./__fixtures__/meta.json";
import validationJson from "./__fixtures__/validation.json";
import nothingScored from "./__fixtures__/edge/live-nothing-scored.json";
import oneReport from "./__fixtures__/edge/live-one-report.json";
import ties from "./__fixtures__/edge/live-ties.json";
import unconfirmed from "./__fixtures__/edge/live-unconfirmed.json";
import missingPrediction from "./__fixtures__/edge/live-missing-prediction.json";
import ranked from "./__fixtures__/edge/live-ranked.json";
import oneBeats from "./__fixtures__/edge/validation-one-beats.json";
import noInterval from "./__fixtures__/edge/validation-no-interval.json";
import validationEmpty from "./__fixtures__/edge/validation-empty.json";
import eventsJson from "./__fixtures__/events.json";
import surfaceJson from "./__fixtures__/surface.json";
import companiesJson from "./__fixtures__/companies.json";
import aapl from "./__fixtures__/companies/AAPL.json";
import arm from "./__fixtures__/companies/ARM.json";
import csco from "./__fixtures__/companies/CSCO.json";
import panw from "./__fixtures__/companies/PANW.json";
import eventsEmpty from "./__fixtures__/edge/events-empty.json";
import eventsFew from "./__fixtures__/edge/events-few.json";
import eventsOneGroup from "./__fixtures__/edge/events-one-group.json";
import eventsRail from "./__fixtures__/edge/events-rail.json";
import eventsSmall from "./__fixtures__/edge/events-small.json";
import surfaceEmpty from "./__fixtures__/edge/surface-empty.json";
import surfaceNone from "./__fixtures__/edge/surface-none-reported.json";
import surfaceSmall from "./__fixtures__/edge/surface-small.json";
import companyGaps from "./__fixtures__/edge/company-implied-gaps.json";
import companyEarly from "./__fixtures__/edge/company-implied-report-first-day.json";
import companyMissing from "./__fixtures__/edge/company-missing-days.json";
import companyOne from "./__fixtures__/edge/company-one-path.json";
import breakNoBand from "./__fixtures__/edge/live-break-no-band.json";
import breakNoOptions from "./__fixtures__/edge/live-break-no-options.json";
import breakNone from "./__fixtures__/edge/live-break-none.json";
import breakOne from "./__fixtures__/edge/live-break-one.json";
import breakPending from "./__fixtures__/edge/live-break-pending.json";

/** A fixture, checked by the same guard the API client uses, so a fixture that drifts from the contract fails loudly. */
export function fixture<N extends ResourceName>(name: N, json: unknown): PayloadOf<N> {
  if (!isPayload(name, json)) throw new Error(`The ${name} fixture does not match the API's ${name} payload`);
  return json;
}

/** The real payloads, copied from the v1 static copy (see __fixtures__/README.md), and the hand-made edge cases. */
export const FIXTURES = {
  live: fixture("live", liveJson),
  meta: fixture("meta", metaJson),
  validation: fixture("validation", validationJson),
  liveEdge: {
    "Nothing scored yet": fixture("live", nothingScored),
    "One report": fixture("live", oneReport),
    "Ties": fixture("live", ties),
    "An unconfirmed report": fixture("live", unconfirmed),
    "A missing model prediction": fixture("live", missingPrediction),
    "Twenty or more reports (ranked)": fixture("live", ranked),
  },
  validationEdge: {
    "One model beats the baseline": fixture("validation", oneBeats),
    "No interval from the API": fixture("validation", noInterval),
    "No models yet": fixture("validation", validationEmpty),
  },
  /** Every report since 2004, real (never hand-edited), and the hand-made cases. */
  events: fixture("events", eventsJson),
  eventsEdge: {
    "A small history": fixture("events", eventsSmall),
    "Too few reports": fixture("events", eventsFew),
    "Moves far above the rest": fixture("events", eventsRail),
    "One kind of company only": fixture("events", eventsOneGroup),
    "No reports": fixture("events", eventsEmpty),
  },
  surface: fixture("surface", surfaceJson),
  surfaceEdge: {
    "A small grid": fixture("surface", surfaceSmall),
    "Nobody has reported": fixture("surface", surfaceNone),
    "An empty grid": fixture("surface", surfaceEmpty),
  },
  /** The universe: every company, with its number of past reports and whether it reports in the live window. */
  companyList: fixture("companies", companiesJson),
  /** Real company payloads: one with no report in the window, one that reported, one that reports soon, one with no past reports. */
  companies: {
    AAPL: fixture("companies/AAPL", aapl),
    CSCO: fixture("companies/CSCO", csco),
    PANW: fixture("companies/PANW", panw),
    ARM: fixture("companies/ARM", arm),
  },
  companyEdge: {
    "Missing days and an unknown typical day": fixture("companies/MMM", companyMissing),
    "One report": fixture("companies/ONE", companyOne),
    "A gap and theoretical cells in the implied history": fixture("companies/GAP", companyGaps),
    "A report on the first day of the history": fixture("companies/EARLY", companyEarly),
  },
  /** The break draws the real live payload; its edge cases are cut from it (see __fixtures__/README.md). */
  breakEdge: {
    "One scored report": fixture("live", breakOne),
    "No options estimate, two closes missing": fixture("live", breakNoOptions),
    "The typical day is not known": fixture("live", breakNoBand),
    "A pending report and one with no path are never stepped to": fixture("live", breakPending),
    "Nothing scored": fixture("live", breakNone),
  },
} as const;
