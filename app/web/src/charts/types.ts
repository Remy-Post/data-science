import type { components } from "../api/schema";
import type { MarkKind } from "../ui";

type Schemas = components["schemas"];

export type LivePayload = Schemas["LivePayload"];
export type MetaPayload = Schemas["Meta"];
export type ValidationPayload = Schemas["ValidationPayload"];
export type LiveReport = Schemas["LiveReport"];
export type RunningPoint = Schemas["RunningPoint"];
export type CommonScore = Schemas["CommonScore"];
export type Scoreboard = Schemas["Scoreboard"];

/** The three predictors compared in the live test, in display order. */
export const MODEL_KEYS = ["B0", "v0", "implied"] as const;
export type ModelKey = (typeof MODEL_KEYS)[number];

export type ModelName = {
  /** Short label on marks and in tables. */
  name: string;
  /** How a sentence refers to it. */
  plain: string;
  mark: MarkKind;
};

export const MODELS: Record<ModelKey, ModelName> = {
  B0: { name: "B0", plain: "each stock’s own history (B0)", mark: "b0" },
  v0: { name: "v0", plain: "the linear model (v0)", mark: "v0" },
  implied: { name: "Options", plain: "the options market", mark: "implied" },
};

/** The reports every model needs to have predicted before scores are ranked (docs/v1/CHARTS.md, chart 2). */
export const RANKING_MINIMUM = 20;
