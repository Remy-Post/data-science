// The width of a line of text as the browser will draw it, for hit areas that must follow the text and not an estimate of
// it (a press beside a name, in blank room, must pick nothing). It measures on a canvas with the page's own fonts; where
// no canvas exists (a test), it estimates from the font size.

type Ctx = Pick<CanvasRenderingContext2D, "font" | "measureText">;
let context: Ctx | null | undefined;

function canvas(): Ctx | null {
  if (context !== undefined) return context;
  try {
    context = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  } catch {
    context = null;
  }
  return context;
}

/** The font size in px from a CSS font shorthand ("500 13px Hanken Grotesk"), or 13. */
function sizeOf(font: string): number {
  const match = /(\d+(?:\.\d+)?)px/.exec(font);
  return match?.[1] ? Number(match[1]) : 13;
}

/** An estimate for when nothing can measure: about 0.55 em a character (0.6 for a mono face). */
export function estimateWidth(text: string, font: string): number {
  return text.length * sizeOf(font) * (/mono/i.test(font) ? 0.6 : 0.55);
}

/** The width in px of `text` set in `font` (a CSS font shorthand, for example `500 13px "Hanken Grotesk Variable"`). */
export function textWidth(text: string, font: string): number {
  const ctx = canvas();
  if (!ctx) return estimateWidth(text, font);
  ctx.font = font;
  const width = ctx.measureText(text).width;
  // jsdom has a canvas stub that measures nothing: fall back to the estimate.
  return width > 0 ? width : estimateWidth(text, font);
}

/** The page's text faces as CSS font shorthands, for {@link textWidth}. */
export const FONT = {
  sans: (weight: number, px: number) => `${weight} ${px}px "Hanken Grotesk", system-ui, sans-serif`,
  mono: (weight: number, px: number) => `${weight} ${px}px "JetBrains Mono", ui-monospace, monospace`,
};
