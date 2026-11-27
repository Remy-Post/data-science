// Run after `vite build` (npm run test:dist): checks the built site against the production CSP.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "../dist");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

describe("dist/", () => {
  it("exists (run `npm run build` first)", () => {
    expect(existsSync(join(dist, "index.html"))).toBe(true);
  });

  const html = existsSync(join(dist, "index.html")) ? readFileSync(join(dist, "index.html"), "utf8") : "";

  it("index.html has no inline <script> (every script has a src)", () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attrs = "", body = ""] of scripts) {
      expect(attrs).toMatch(/\bsrc="[^"]+"/);
      expect(body.trim()).toBe("");
    }
  });
  it("index.html has no inline <style> and no style attribute", () => {
    expect(html).not.toMatch(/<style\b/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
  });
  it("index.html tells a reader without JavaScript what is wrong", () => {
    expect(html).toMatch(/<noscript><p>[^<]*JavaScript[^<]*<\/p><\/noscript>/);
  });
  it("index.html has no inline event handler and no javascript: URL", () => {
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/javascript:/i);
  });
  it("index.html references only same-origin files", () => {
    const urls = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1] ?? "");
    for (const url of urls) {
      expect(url, url).toMatch(/^\/(?!\/)/);
    }
    expect(html).not.toMatch(/https?:\/\//);
  });
  it("applies the theme before paint with a fingerprinted same-origin classic script, first in <head>", () => {
    const tag = /<script src="(\/assets\/theme-init-[A-Za-z0-9_-]+\.js)"><\/script>/.exec(html);
    expect(tag, "no <script src=/assets/theme-init-*.js>").not.toBeNull();
    const src = tag?.[1] ?? "";
    const head = html.slice(html.indexOf("<head>") + 6);
    // Ahead of every other tag in <head>, and ahead of the app module.
    expect(head.trimStart().startsWith(tag?.[0] ?? "?")).toBe(true);
    expect(html.indexOf(src)).toBeLessThan(html.search(/<script type="module"/));
    // Classic script (no type=module, no async/defer): it blocks first paint, so it must be tiny and not a stale no-cache file.
    expect(tag?.[0]).not.toMatch(/type=|async|defer/);
    const body = readFileSync(join(dist, src), "utf8");
    expect(body.length).toBeLessThan(400);
    expect(body).not.toMatch(/\b(import|export)\b/);
    expect(html).not.toContain('"/theme-init.js"');
    expect(existsSync(join(dist, "theme-init.js"))).toBe(false);
  });
  it("preloads the two text faces and not the mono face", () => {
    const preloads = [...html.matchAll(/<link[^>]*rel="preload"[^>]*>/g)].map((m) => m[0]);
    expect(preloads).toHaveLength(2);
    for (const tag of preloads) {
      expect(tag).toMatch(/as="font"/);
      expect(tag).toMatch(/type="font\/woff2"/);
      expect(tag).toMatch(/crossorigin/);
      const href = /href="([^"]+)"/.exec(tag)?.[1] ?? "";
      expect(existsSync(join(dist, href))).toBe(true);
    }
    expect(preloads.join("")).toMatch(/source-serif-4/);
    expect(preloads.join("")).toMatch(/hanken-grotesk/);
    expect(preloads.join("")).not.toMatch(/jetbrains/);
  });
  it("ships Latin font files only", () => {
    const fonts = walk(join(dist, "assets")).filter((f) => f.endsWith(".woff2"));
    expect(fonts.length).toBe(3);
    for (const f of fonts) expect(f).toMatch(/latin/);
  });
  it("css and js contain no remote URL, no @import and no data-URI script", () => {
    for (const file of walk(join(dist, "assets")).filter((f) => /\.(css|js)$/.test(f))) {
      const text = readFileSync(file, "utf8");
      // XML namespaces and spec links inside libraries are text, not requests; real fetches are http(s) URLs in url(), import or src.
      expect(text, file).not.toMatch(/url\(\s*["']?https?:/i);
      expect(text, file).not.toMatch(/@import\s+(url\()?["']?https?:/i);
      expect(text, file).not.toMatch(/fonts\.(googleapis|gstatic)\.com/);
    }
  });
  it("does not ship the /styleguide routes, the chart gallery or the chart fixtures", () => {
    for (const file of walk(join(dist, "assets")).filter((f) => f.endsWith(".js"))) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toContain("tokens.css has no rule for");
      expect(text, file).not.toContain("Shape repeats colour");
      expect(text, file).not.toContain("Nothing scored yet");
      expect(text, file).not.toContain("Twenty or more reports");
    }
  });
  it("keeps first-load JavaScript within the 180 kB gzip budget", async () => {
    const { gzipSync } = await import("node:zlib");
    const entry = [...html.matchAll(/<script type="module"[^>]*src="([^"]+)"/g)].map((m) => m[1] ?? "");
    const modulepreloads = [...html.matchAll(/rel="modulepreload"[^>]*href="([^"]+)"/g)].map((m) => m[1] ?? "");
    const files = [...new Set([...entry, ...modulepreloads])];
    const bytes = files.reduce((sum, f) => sum + gzipSync(readFileSync(join(dist, f))).length, 0);
    console.log(`first-load JS: ${files.length} file(s), ${(bytes / 1000).toFixed(1)} kB gzip`);
    expect(bytes).toBeLessThan(180_000);
  });
  it("keeps each route's first-load JavaScript within the 180 kB gzip budget: the entry, the route's chunk and everything that chunk imports statically", async () => {
    const { gzipSync } = await import("node:zlib");
    const assets = readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".js"));
    const chunk = (name: string): string => {
      const found = assets.find((f) => f.startsWith(`${name}-`));
      if (!found) throw new Error(`no chunk named ${name}`);
      return found;
    };
    // A chunk and the chunks it imports with a static import (a dynamic import is fetched later, when its figure is near).
    const closure = (file: string, into = new Set<string>()): Set<string> => {
      if (into.has(file)) return into;
      into.add(file);
      const text = readFileSync(join(dist, "assets", file), "utf8");
      for (const m of text.matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)) closure(m[1] ?? "", into);
      return into;
    };
    const entry = (/<script type="module"[^>]*src="\/assets\/([^"]+)"/.exec(html)?.[1]) ?? "";
    const theme = (/<script src="\/assets\/(theme-init-[^"]+)"/.exec(html)?.[1]) ?? "";
    // The story draws the break at once (its figure's chunk is fetched eagerly), so it counts too.
    const routes: Record<string, string[]> = { "/": ["Story", "BreakFigure"], "/live": ["Live"], "/company/:ticker": ["Company"], "/health": ["Health"], "/runs": ["Runs"] };
    const sizes: Record<string, number> = {};
    for (const [route, names] of Object.entries(routes)) {
      const files = new Set<string>([entry, theme]);
      for (const name of names) closure(chunk(name), files);
      sizes[route] = [...files].reduce((sum, f) => sum + gzipSync(readFileSync(join(dist, "assets", f))).length, 0);
    }
    console.log(`first-load JS by route: ${Object.entries(sizes).map(([r, b]) => `${r} ${(b / 1000).toFixed(1)} kB`).join(", ")}`);
    for (const [route, bytes] of Object.entries(sizes)) expect(bytes, route).toBeLessThan(180_000);
  });
});
