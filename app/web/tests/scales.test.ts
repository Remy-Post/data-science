// @vitest-environment node
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const design = readFileSync(join(root, "DESIGN.md"), "utf8");
const theme = readFileSync(join(root, "src/styles/theme.css"), "utf8");

function listFrom(label: RegExp): number[] {
  const line = design.split("\n").find((l) => label.test(l));
  if (!line) throw new Error(`DESIGN.md has no line matching ${String(label)}`);
  return [...line.matchAll(/\d*\.?\d+/g)].map((m) => Number(m[0])).filter((n) => !Number.isNaN(n));
}

// The type line lists ten sizes; the spacing line lists nine and then mentions the 20px gutter.
const typeScale = listFrom(/^- Scale, in rem only:/).slice(0, 10);
const spacingScale = listFrom(/^- Spacing scale in rem:/).slice(0, 9);

function themeValues(prefix: string, suffix = ""): number[] {
  return [...theme.matchAll(new RegExp(`--${prefix}-[0-9a-z]+${suffix}:\\s*([0-9.]+)rem;`, "g"))].map((m) => Number(m[1]));
}

describe("scales in theme.css match DESIGN.md", () => {
  it("type scale", () => {
    expect(typeScale).toEqual([0.75, 0.8125, 0.9375, 1.0625, 1.25, 1.5, 2, 2.75, 4, 4.75]);
    expect(themeValues("text")).toEqual(typeScale);
  });
  it("spacing scale", () => {
    expect(spacingScale).toEqual([0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4.5, 7]);
    // Two named layout sizes follow the scale in the theme: gutter (20px) and touch target (44px).
    const steps = [...theme.matchAll(/--spacing-[0-9]+:\s*([0-9.]+)rem;/g)].map((m) => Number(m[1]));
    expect(steps).toEqual(spacingScale);
  });
});

// Source files must not reach past the scales: no literal colours, no off-scale rem values, no banned effects.
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

const sources = walk(join(root, "src")).map((file) => ({ file, text: readFileSync(file, "utf8") }));
// The scales, plus the breakpoints (md 48rem, lg 64rem, xl 90rem) used in media queries, and 75rem: the width from which the story's
// chapter list fits in the right margin beside the 45rem plate with a 2rem gap.
// The story's reservation tiers (story-heights.css) are the charts' breakpoints in rem: 390, 480 and 640 px over 16 (768 is md).
const allowedRem = new Set([...typeScale, ...spacingScale, 0, 48, 64, 75, 90, 24.375, 30, 40]);
const isTokenFile = (file: string) => file.endsWith("tokens.css") || file.endsWith("theme.css");

describe("source files stay inside the design system", () => {
  it("has no literal colours outside tokens.css", () => {
    const offenders = sources
      .filter((s) => !isTokenFile(s.file))
      .filter((s) => /#[0-9a-fA-F]{3,8}\b|\b(rgb|hsl|oklch)a?\(/.test(s.text.replace(/&#\d+;/g, "")))
      .map((s) => s.file);
    expect(offenders).toEqual([]);
  });
  it("uses only rem values from the scales (or the named layout widths)", () => {
    const offenders: string[] = [];
    for (const s of sources.filter((x) => !isTokenFile(x.file))) {
      const code = s.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
      for (const m of code.matchAll(/(\d*\.?\d+)rem\b/g)) {
        if (!allowedRem.has(Number(m[1]))) offenders.push(`${s.file}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
  it("uses none of the banned effects", () => {
    const banned = /transition-all|transition:\s*all|\bshadow-|bg-gradient|from-|text-transparent|backdrop-blur|animate-pulse|\bblur-|ease-bounce|uppercase|tracking-wide/;
    const offenders = sources.filter((s) => banned.test(s.text)).map((s) => s.file);
    expect(offenders).toEqual([]);
  });
  it("uses no arbitrary Tailwind values for size, space, colour or type", () => {
    const arbitrary = /\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|w|h|min-w|max-w|min-h|max-h|text|bg|border|rounded|top|left|right|bottom|inset|size|leading|tracking|font)-\[/;
    const offenders = sources.filter((s) => arbitrary.test(s.text)).map((s) => s.file);
    expect(offenders).toEqual([]);
  });

  it("pins chart text to the type scale in base px (charts.css), every step and no other", () => {
    const charts = readFileSync(join(root, "src/styles/charts.css"), "utf8");
    const pins = [...charts.matchAll(/--text-(\d+):\s*(\d+)px;/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
    const steps = [...theme.matchAll(/--text-(\d+):\s*([0-9.]+)rem;/g)].map((m) => [Number(m[1]), Number(m[2]) * 16] as const);
    // Each pin is its own step's size, and each step up to 44 (the largest a chart draws) is pinned.
    for (const [name, px] of pins) expect(steps).toContainEqual([name, px]);
    expect(pins.map(([n]) => n).sort((a, b) => a - b)).toEqual(steps.map(([n]) => n).filter((n) => n <= 44).sort((a, b) => a - b));
  });
});
