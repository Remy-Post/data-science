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
} as const;
