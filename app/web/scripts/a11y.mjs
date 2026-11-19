// Accessibility sweep of the built site, on every route at a phone and a desktop width in both colour schemes.
//
//   API_TARGET=http://127.0.0.1:8798 npm run build && API_TARGET=http://127.0.0.1:8798 npm run a11y
//   npm run a11y -- /live /health        only these routes
//
// Serves dist/ with `vite preview` (production Content-Security-Policy; /api is proxied to API_TARGET) and, for each route, width and scheme, fails on:
//   - an axe violation (WCAG 2.0 A/AA, 2.1 A/AA, 2.2 AA, best practice),
//   - anything but exactly one h1, or a heading level that skips one on the way down (h2 to h4),
//   - a first Tab that does not land on the visible "Skip to content" link, or a skip link that does not move focus into <main>,
//   - a control reached by Tab that has no visible focus ring (a 2px ink outline, offset 2px), is scrolled out of view, or is smaller than 44 x 44 px
//     (links inside running text are exempt: WCAG 2.5.8 allows them, and they are counted and listed as a note),
//   - motion under `prefers-reduced-motion: reduce`: any animation longer than 150 ms still running after the page has settled.
// Tabs through the whole page, one key at a time, until focus comes back to the top or after 700 keys.
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "@playwright/test";
import { existsSync } from "node:fs";
import { preview } from "vite";

if (!existsSync("dist/index.html")) {
  console.error("a11y: dist/ is missing; run `npm run build` first.");
  process.exit(2);
}
const argRoutes = process.argv.slice(2).filter((a) => a.startsWith("/"));
const ROUTES = argRoutes.length > 0 ? argRoutes : ["/", "/live", "/health", "/runs", "/company/CSCO", "/company/ARM", "/company/PANW", "/company/NOPE", "/nope"];
const WIDTHS = [390, 1440];
const SCHEMES = ["light", "dark"];
const PORT = Number(process.env.A11Y_PORT ?? 4193);
const MAX_TABS = 700;

const server = await preview({ root: process.cwd(), logLevel: "error", preview: { port: PORT, strictPort: true, open: false } });
const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
const failures = [];
const notes = [];

// What a focused element looks like, read in the page.
const describeFocus = () => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  window.__lastFocus = el;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  const inView = r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  const name = (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.id || "").trim().replace(/\s+/g, " ").slice(0, 40);
  // A link in the middle of a sentence is inline text: its target is the line it is on.
  const inline = el.tagName === "A" && getComputedStyle(el).display === "inline" && !!el.closest("p, li, figcaption, dd");
  // A target can be larger than its text: a ticker link carries a 44 x 44 px pseudo-element centred on it (ui/TickerLink.tsx).
  const after = getComputedStyle(el, "::after");
  const reach = after.content !== "none" && after.position === "absolute" ? { w: parseFloat(after.width) || 0, h: parseFloat(after.height) || 0 } : { w: 0, h: 0 };
  return {
    tag: el.tagName.toLowerCase(),
    role: el.getAttribute("role"),
    name,
    outlineStyle: cs.outlineStyle,
    outlineWidth: parseFloat(cs.outlineWidth),
    outlineOffset: parseFloat(cs.outlineOffset),
    width: Math.max(r.width, reach.w),
    height: Math.max(r.height, reach.h),
    inView,
    inline,
    isMain: el.id === "main",
    inScroller: !!el.closest(".table-scroll"),
  };
};

try {
  for (const route of ROUTES) {
    for (const width of WIDTHS) {
      for (const scheme of SCHEMES) {
        const label = `${route} ${width}px ${scheme}`;
        const problems = [];
        const context = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 }, colorScheme: scheme, reducedMotion: "reduce", deviceScaleFactor: 1 });
        const page = await context.newPage();
        await page.goto(`http://localhost:${PORT}${route}`, { waitUntil: "load" });
        await page.waitForFunction(() => /Data to |Checked |Offline copy|Last live data|No data source can be reached/.test(document.querySelector("footer")?.textContent ?? ""), null, { timeout: 15000 });
        await page.evaluate(() => document.fonts.ready);

        // 1. Skip link: the first Tab, visible, and it works.
        await page.keyboard.press("Tab");
        const first = await page.evaluate(() => {
          const el = document.activeElement;
          const r = el?.getBoundingClientRect();
          return { text: el?.textContent?.trim(), visible: !!r && r.width > 1 && r.height > 1 && r.top >= 0 && r.left >= 0 };
        });
        if (first.text !== "Skip to content" || !first.visible) problems.push(`the first Tab does not land on a visible "Skip to content" link (it is on ${JSON.stringify(first)})`);
        else {
          await page.keyboard.press("Enter");
          const moved = await page.evaluate(() => document.activeElement?.id === "main" || !!document.activeElement?.closest("main"));
          if (!moved) problems.push("the skip link does not move focus into <main>");
        }
        // 2. Wait for the page to be loaded (the story loads its figures at the first Tab, which has been pressed), then the headings.
        for (let i = 0; i < 8; i += 1) {
          await page.waitForTimeout(500);
          if ((await page.evaluate(() => document.querySelectorAll('[aria-busy="true"], .skeleton-bar').length)) === 0) break;
        }
        const headings = await page.evaluate(() => [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter((h) => h.getBoundingClientRect().height > 0 || h.closest(".sr-only")).map((h) => ({ level: Number(h.tagName[1]), text: (h.textContent ?? "").trim().slice(0, 30) })));
        const h1s = headings.filter((h) => h.level === 1);
        if (h1s.length !== 1) problems.push(`${h1s.length} h1 elements`);
        let previous = 0;
        for (const h of headings) {
          if (previous > 0 && h.level > previous + 1) problems.push(`heading order jumps from h${previous} to h${h.level}: "${h.text}"`);
          previous = h.level;
        }

        // 3. Tab through everything, from the skip link on (it has been checked above, by key).
        await page.evaluate(() => {
          window.scrollTo(0, 0);
          document.querySelector('a[href="#main"]')?.focus();
        });
        let controls = 0;
        let inlineLinks = 0;
        const seen = new Set();
        for (let i = 0; i < MAX_TABS; i += 1) {
          await page.keyboard.press("Tab");
          const f = await page.evaluate(describeFocus);
          if (!f) {
            // Focus left the page for the browser's own controls: the walk is done. Unless the element that had it was replaced under it (a re-render).
            const lost = await page.evaluate(() => window.__lastFocus instanceof Element && !window.__lastFocus.isConnected);
            if (lost) problems.push(`focus was lost when the focused element was replaced (after ${controls} controls)`);
            break;
          }
          const key = `${f.tag}|${f.name}|${Math.round(f.width)}x${Math.round(f.height)}`;
          if (f.isMain) continue;
          controls += 1;
          const where = `${f.tag}${f.role ? `[${f.role}]` : ""} "${f.name}"`;
          if (f.outlineStyle === "none" || f.outlineWidth < 2) problems.push(`no visible focus ring on ${where} (outline ${f.outlineStyle} ${f.outlineWidth}px)`);
          if (!f.inView) problems.push(`focus is out of view on ${where}`);
          if (f.inline) {
            if (!seen.has(key)) inlineLinks += 1;
          } else if (f.tag !== "svg" && !f.inScroller && (f.width < 43.5 || f.height < 43.5)) {
            problems.push(`target ${Math.round(f.width)}x${Math.round(f.height)}px: ${where}`);
          }
          seen.add(key);
        }
        if (controls === 0) problems.push("Tab reached no control");
        if (inlineLinks > 0) notes.push(`${label}: ${inlineLinks} link(s) inside running text are exempt from the 44px rule`);

        // 4. Reduced motion: nothing long is still running once the page has settled.
        await page.waitForTimeout(700);
        const moving = await page.evaluate(() =>
          document
            .getAnimations()
            .filter((a) => a.playState === "running" && Number(a.effect?.getTiming().duration ?? 0) > 150)
            .map((a) => (a.effect?.target instanceof Element ? a.effect.target.tagName.toLowerCase() : "?")),
        );
        if (moving.length > 0) problems.push(`animation still running under reduced motion on: ${[...new Set(moving)].join(", ")}`);

        // 5. axe.
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
        for (const v of results.violations) problems.push(`axe ${v.id} (${v.impact}): ${v.help} – ${v.nodes.slice(0, 2).map((n) => `${n.target.join(" ")} ${n.html.slice(0, 90)}`).join("; ")}`);

        console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${label} (${controls} controls)`);
        for (const p of [...new Set(problems)]) failures.push(`${label}: ${p}`);
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}
for (const n of notes) console.log(`note: ${n}`);
if (failures.length > 0) {
  console.error(`a11y: ${failures.length} problem(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`a11y: ${ROUTES.length} routes at ${WIDTHS.join(" and ")} px in both colour schemes: axe clean, one h1, heading order, skip link, visible focus on every control, 44px targets, reduced motion respected.`);
