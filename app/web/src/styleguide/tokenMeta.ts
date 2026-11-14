// What each colour token is for (DESIGN.md section 3). `ratio` marks the tokens whose contrast against
// the ground the styleguide prints.
export type TokenMeta = { token: string; name: string; use: string; ratio?: boolean };

export const TOKEN_GROUPS: readonly { title: string; tokens: readonly TokenMeta[] }[] = [
  {
    title: "Ground",
    tokens: [
      { token: "bg", name: "Ground", use: "Page ground" },
      { token: "surface", name: "Surface", use: "Bands, table header" },
      { token: "raised", name: "Raised", use: "Popovers, dialogs" },
    ],
  },
  {
    title: "Lines",
    tokens: [
      { token: "hair", name: "Hairline", use: "Hairlines, gridlines" },
      { token: "hair-strong", name: "Hairline strong", use: "Axis lines, control borders", ratio: true },
    ],
  },
  {
    title: "Text",
    tokens: [
      { token: "ink", name: "Ink", use: "Text", ratio: true },
      { token: "ink-2", name: "Ink 2", use: "Secondary text", ratio: true },
      { token: "ink-3", name: "Ink 3", use: "Tertiary text, axis labels", ratio: true },
    ],
  },
  {
    title: "Seal",
    tokens: [
      { token: "gilt", name: "Gilt", use: "Locked marks: fills and lines", ratio: true },
      { token: "gilt-ink", name: "Gilt ink", use: "Gilt as text, focus ring", ratio: true },
    ],
  },
  {
    title: "Claims and outcome",
    tokens: [
      { token: "b0", name: "Baseline B0", use: "Circle", ratio: true },
      { token: "v0", name: "Model v0", use: "Square", ratio: true },
      { token: "implied", name: "Options", use: "Diamond", ratio: true },
      { token: "real", name: "Realized", use: "Bar; ink in light, paper in dark", ratio: true },
    ],
  },
  {
    title: "Alert",
    tokens: [{ token: "alert", name: "Alert", use: "Errors, late jobs, always with a word", ratio: true }],
  },
];

// Literal class names, so Tailwind finds them.
export const SWATCH_CLASS: Record<string, string> = {
  bg: "bg-bg",
  surface: "bg-surface",
  raised: "bg-raised",
  hair: "bg-hair",
  "hair-strong": "bg-hair-strong",
  ink: "bg-ink",
  "ink-2": "bg-ink-2",
  "ink-3": "bg-ink-3",
  gilt: "bg-gilt",
  "gilt-ink": "bg-gilt-ink",
  b0: "bg-b0",
  v0: "bg-v0",
  implied: "bg-implied",
  real: "bg-real",
  alert: "bg-alert",
};
