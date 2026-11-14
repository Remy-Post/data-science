// Screenshots and checks of the built site.
//
//   npm run shots -- /styleguide /live            both routes, every width, light and dark
//   npm run shots -- /live --name before --no-axe
//
// It builds the site with the /styleguide route included (VITE_STYLEGUIDE=1) into .shots-build, serves it
// with `vite preview` under the production Content-Security-Policy, and loads each route at 360, 390, 768,
// 1024, 1440 and 1920 px in light and dark. PNGs go to .shots/<name>/ (git-ignored), cut into tiles of at
// most 2400 px so they can be read. It fails (exit 1) on:
//   - an axe violation (WCAG 2.2 A/AA and best practice),
//   - horizontal page scroll, or an element sticking out of the viewport (outside a table's own scroller),
//   - text at a size that is not on the DESIGN.md scale, or in a family other than the three,
//   - a console error, failed request or CSP violation,
//   - a layout shift above 0.02 after load,
//   - a nav link or button smaller than 44 x 44 px,
//   - the wordmark, the page title and the footer text not starting on the same left edge,
//   - on a page shorter than the screen, a footer that is not at the bottom of the viewport,
//   - running text wider than its 34rem measure.
// It also saves every sideways-scrolling table scrolled to the right (…-table-N-scrolled.png), so the frozen
// first column can be judged as painted.
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "@playwright/test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const name = args.includes("--name") ? args[args.indexOf("--name") + 1] : "latest";
const runAxe = !args.includes("--no-axe");
const skip = new Set(args.includes("--name") ? [args.indexOf("--name"), args.indexOf("--name") + 1] : []);
const routes = args.filter((a, i) => !a.startsWith("--") && !skip.has(i));
if (routes.length === 0) routes.push("/styleguide", "/live");

const WIDTHS = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const SCHEMES = ["light", "dark"];
const SCALE_PX = [12, 13, 15, 17, 20, 24, 32, 44, 64, 76];
const FAMILIES = ["Source Serif 4", "Hanken Grotesk", "JetBrains Mono"];
const TILE = 2400;
const CLS_BUDGET = 0.02;

const slug = (route) => (route === "/" ? "home" : route.replace(/^\//, "").replace(/[^A-Za-z0-9]+/g, "-"));
const outDir = join(root, ".shots", name);
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

process.env.VITE_STYLEGUIDE = "1";
console.log("shots: building with the styleguide route ...");
await build({ root, logLevel: "warn", build: { outDir: ".shots-build", emptyOutDir: true } });
const server = await preview({ root, logLevel: "warn", build: { outDir: ".shots-build" }, preview: { port: 4174, strictPort: true, open: false } });
const origin = server.resolvedUrls?.local[0]?.replace(/\/$/, "") ?? "http://localhost:4174";

// Runs in the page: what is on screen that should not be.
function audit({ scalePx, families }) {
  const problems = [];
  const vw = window.innerWidth;
  if (document.documentElement.scrollWidth > vw) problems.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
  const seenSizes = new Map();
  const seenFamilies = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent || !node.textContent.trim()) continue;
    const el = node.parentElement;
    if (!el) continue;
    // visx keeps an invisible, off-screen <svg> in the body to measure label text; it is not content.
    if (el.closest("#__react_svg_text_measurement_id")) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const style = getComputedStyle(el);
    const size = parseFloat(style.fontSize);
    if (!scalePx.includes(size)) seenSizes.set(size, (seenSizes.get(size) ?? 0) + 1);
    const first = style.fontFamily.split(",")[0].replaceAll('"', "").trim();
    seenFamilies.add(first);
    const inScroller = el.closest(".table-scroll");
    if (!inScroller && rect.right > vw + 1) problems.push(`text sticks out of the viewport: "${node.textContent.trim().slice(0, 40)}" (right edge ${Math.round(rect.right)} > ${vw})`);
    if (rect.left < -1) problems.push(`text starts left of the viewport: "${node.textContent.trim().slice(0, 40)}"`);
  }
  // Touch targets: every nav link and every enabled button is at least 44 x 44.
  for (const el of document.querySelectorAll("header a, header button, main button:not([disabled])")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.width < 43.5 || r.height < 43.5) problems.push(`target ${Math.round(r.width)}x${Math.round(r.height)} px: ${(el.textContent || el.getAttribute("title") || el.tagName).trim().slice(0, 30)}`);
  }
  // One page grid: the wordmark, the page title and the footer text start on the same left edge.
  const edge = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    return Math.round(range.getBoundingClientRect().left);
  };
  const lefts = { wordmark: edge("header nav a"), title: edge("main h1"), footer: edge("footer p") };
  const values = Object.values(lefts).filter((v) => v !== null);
  if (values.length > 1 && Math.max(...values) - Math.min(...values) > 1) problems.push(`left edges differ: ${JSON.stringify(lefts)}`);
  // A short page still ends with its footer at the bottom of the screen.
  const footer = document.querySelector("footer");
  if (footer && document.documentElement.scrollHeight <= window.innerHeight + 1) {
    const bottom = Math.round(footer.getBoundingClientRect().bottom);
    if (Math.abs(bottom - window.innerHeight) > 1) problems.push(`footer ends at ${bottom}px, not at the bottom of the ${window.innerHeight}px viewport`);
  }
  // Running text keeps its measure (34rem = 544px).
  for (const p of document.querySelectorAll("main p")) {
    if (p.closest(".table-scroll, svg, #__react_svg_text_measurement_id")) continue;
    if ((p.textContent || "").length > 80 && p.getBoundingClientRect().width > 546) problems.push(`running text is ${Math.round(p.getBoundingClientRect().width)}px wide (measure is 544px): "${(p.textContent || "").slice(0, 30)}"`);
  }
  for (const [size, n] of seenSizes) problems.push(`off-scale font size ${size}px on ${n} element(s)`);
  for (const f of seenFamilies) if (!families.includes(f)) problems.push(`font family outside the three: ${f}`);
  // A face that no text on the page uses is never fetched (the mono face on most pages): only check the ones in use.
  for (const f of seenFamilies) if (families.includes(f) && !document.fonts.check(`1em "${f}"`)) problems.push(`font not loaded: ${f}`);
  return problems;
}

const browser = await chromium.launch();
const failures = [];
let captured = 0;

try {
  for (const route of routes) {
    for (const scheme of SCHEMES) {
      for (const { width, height } of WIDTHS) {
        const label = `${route} ${width}px ${scheme}`;
        const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, deviceScaleFactor: 1 });
        const page = await context.newPage();
        const problems = [];
        page.on("console", (m) => {
          if (m.type() === "error") problems.push(`console error: ${m.text()}`);
        });
        page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
        page.on("requestfailed", (r) => problems.push(`request failed: ${r.url()}`));
        page.on("response", (r) => {
          if (r.status() >= 400) problems.push(`HTTP ${r.status()}: ${r.url()}`);
        });
        await page.addInitScript(() => {
          window.__cls = 0;
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
          }).observe({ type: "layout-shift", buffered: true });
        });
        await page.goto(origin + route, { waitUntil: "networkidle" });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(400);
        const title = await page.title();
        if (!title || title === "Earnings" && route !== "/") problems.push(`tab title was not set (got "${title}")`);
        problems.push(...(await page.evaluate(audit, { scalePx: SCALE_PX, families: FAMILIES })));
        const cls = await page.evaluate(() => window.__cls);
        if (cls > CLS_BUDGET) problems.push(`layout shift ${cls.toFixed(3)} > ${CLS_BUDGET}`);
        if (runAxe) {
          const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
          for (const v of results.violations) {
            problems.push(`axe ${v.id} (${v.impact}): ${v.help} – ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join("; ")}`);
          }
        }
        const total = await page.evaluate(() => document.documentElement.scrollHeight);
        for (let y = 0, i = 1; y < total; y += TILE, i += 1) {
          const file = join(outDir, `${slug(route)}-${width}-${scheme}-${String(i).padStart(2, "0")}.png`);
          await page.screenshot({ path: file, fullPage: true, clip: { x: 0, y, width, height: Math.min(TILE, total - y) } });
          captured += 1;
        }
        const tables = page.locator(".table-scroll");
        for (let t = 0, count = Math.min(await tables.count(), 4); t < count; t += 1) {
          const table = tables.nth(t);
          const overflows = await table.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
          if (!overflows) continue;
          await table.evaluate((el) => {
            el.scrollLeft = Math.min(120, el.scrollWidth - el.clientWidth);
          });
          await page.waitForTimeout(100);
          await table.screenshot({ path: join(outDir, `${slug(route)}-${width}-${scheme}-table-${t + 1}-scrolled.png`) });
          captured += 1;
        }
        console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${label}${cls ? `  (layout shift ${cls.toFixed(4)})` : ""}`);
        for (const p of [...new Set(problems)]) failures.push(`${label}: ${p}`);
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}

console.log(`\nshots: ${captured} image(s) in ${outDir}`);
if (failures.length > 0) {
  console.error(`\nshots: ${failures.length} problem(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("shots: no axe violations, no overflow, no off-scale type, no console or CSP errors.");
