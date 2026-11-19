import { fixture, FIXTURES } from "../charts/fixtures";
import health from "./__fixtures__/health.json";
import nvda from "./__fixtures__/NVDA.json";

/** Everything the story reads, as real payloads (see __fixtures__/README.md), checked by the same guard the client uses. */
export const STORY = {
  ...FIXTURES,
  health: fixture("health", health),
  nvda: fixture("companies/NVDA", nvda),
} as const;
