import type { ComponentType } from "react";
import type { FigureKind } from "../StoryFigure";

/**
 * Where each figure's code is. Each is a chunk of its own, so a figure's chart code is fetched when the figure is near and not
 * with the page. A plain object, so a test can swap one for a loader that fails.
 */
export const FIGURES: Record<FigureKind, () => Promise<{ default: ComponentType }>> = {
  break: () => import("./BreakFigure"),
  gap: () => import("./GapFigure"),
  events: () => import("./EventFieldFigure"),
  heat: () => import("./HeatmapFigure"),
  split: () => import("./TimeSplitFigure"),
  baseline: () => import("./BaselineFigure"),
  tech: () => import("./TechFigure"),
  score: () => import("./ScoreboardFigure"),
  running: () => import("./RunningFigure"),
};
