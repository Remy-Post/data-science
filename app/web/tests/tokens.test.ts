// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseTokens, type TokenSet } from "../src/styleguide/parseTokens";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, "../src/styles/tokens.css"), "utf8");
const palette = JSON.parse(readFileSync(resolve(here, "../../../design/book/palette.json"), "utf8")) as Record<
  "light" | "dark",
  Record<string, { hex: string; oklch: string }>
>;
const tokens = parseTokens(css);

function hexes(theme: "light" | "dark"): TokenSet {
  return Object.fromEntries(Object.entries(palette[theme]).map(([name, v]) => [name, v.hex.toUpperCase()]));
}

describe("tokens.css against design/book/palette.json", () => {
  it("light values on :root are the Porcelain palette", () => {
    expect(tokens.light).toEqual(hexes("light"));
  });
  it("dark values under prefers-color-scheme are the Vault palette", () => {
    expect(tokens.darkSystem).toEqual(hexes("dark"));
  });
  it("dark values under [data-theme=dark] are the Vault palette", () => {
    expect(tokens.dark).toEqual(hexes("dark"));
  });
  it("defines exactly the tokens of DESIGN.md section 3 (the sixteen and the five-step ramp)", () => {
    expect(Object.keys(tokens.light).sort()).toEqual(
      ["alert", "b0", "bg", "control", "gilt", "gilt-ink", "hair", "hair-strong", "implied", "ink", "ink-2", "ink-3", "raised", "real", "seq-0", "seq-1", "seq-2", "seq-3", "seq-4", "surface", "v0"],
    );
  });
  it("guards the system dark block so a forced light theme wins", () => {
    expect(css).toContain(':root:not([data-theme="light"])');
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\)/);
    expect(css).toContain(':root[data-theme="dark"]');
  });
});
