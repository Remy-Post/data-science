// Screenshots and checks of the built site.
//
//   npm run shots -- /styleguide /live            both routes, every width, light and dark
//   SHOTS_PORT=4175 npm run shots -- /live        another preview port, when 4174 is taken
//   npm run shots -- /live --name before --no-axe
//
// It builds the site with the /styleguide route included (VITE_STYLEGUIDE=1) into .shots-build, serves it
// with `vite preview` under the production Content-Security-Policy, and loads each route at 320, 360, 390, 768,
// 1024, 1440, 1920, 2560 and 3840 px in light and dark. PNGs go to .shots/<name>/ (git-ignored), cut into tiles of at
// most 2400 px so they can be read. It fails (exit 1) on:
//   - an axe violation (WCAG 2.2 A/AA and best practice),
//   - horizontal page scroll, or an element sticking out of the viewport (outside a table's own scroller),
//   - text at a size that is not on the DESIGN.md scale, or in a family other than the three,
//   - a console error, failed request or CSP violation,
//   - a layout shift above 0.02 after load,
//   - a nav link or button smaller than 44 x 44 px,
//   - the wordmark, the page title and the footer text not starting on the same left edge,
//   - on a page shorter than the screen, a footer that is not at the bottom of the viewport,
//   - running text wider than its measure (34rem at 17px, 30rem at 15px, 26rem at 13px),
//   - a day or a moment written with ordinary spaces (it can break across lines), column heads less than 12px apart,
//   - a stranded last word (a paragraph or heading whose last line is a single word), a number split from its unit
//     ("20 px", "UTC") or an ISO date on screen,
//   - mono type on anything but a ticker or a commit hash,
//   - the focus ring of a scrolling table clipped (the pixels above its right end are read and must be ink),
//   - a table cell left half hidden beside the frozen columns,
//   - on /styleguide/charts, a chart that cannot be picked from the keyboard, has no table view or is wider than the screen.
// It also saves every sideways-scrolling table scrolled to the right (…-table-N-scrolled.png), so the frozen
// first column can be judged as painted.
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "@playwright/test";
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The preview port, 4174 unless SHOTS_PORT says otherwise (two runs from different worktrees at once need two ports).
const SHOTS_PORT = Number(process.env.SHOTS_PORT ?? 4174);
const args = process.argv.slice(2);
const name = args.includes("--name") ? args[args.indexOf("--name") + 1] : "latest";
const runAxe = !args.includes("--no-axe");
const skip = new Set([...(args.includes("--name") ? [args.indexOf("--name"), args.indexOf("--name") + 1] : []), ...(args.includes("--widths") ? [args.indexOf("--widths"), args.indexOf("--widths") + 1] : []), ...(args.includes("--scheme") ? [args.indexOf("--scheme"), args.indexOf("--scheme") + 1] : [])]);
// --widths 768,1024 and --scheme light narrow a run; --no-states leaves out the picked, table and break checks (a quick look at the page itself).
const onlyWidths = args.includes("--widths") ? args[args.indexOf("--widths") + 1].split(",").map(Number) : null;
const noStates = args.includes("--no-states");
const routes = args.filter((a, i) => !a.startsWith("--") && !skip.has(i));
if (routes.length === 0) routes.push("/styleguide", "/live");

const ALL_WIDTHS = [
  { width: 320, height: 640 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  // Past 1440 x 900 the page scale grows (base.css): 1.225 at 2560 x 1440 and 1.5 at 3840 x 2160.
  { width: 2560, height: 1440 },
  { width: 3840, height: 2160 },
];
const WIDTHS = onlyWidths ? ALL_WIDTHS.filter((w) => onlyWidths.includes(w.width)) : ALL_WIDTHS;
const SCHEMES = args.includes("--scheme") ? [args[args.indexOf("--scheme") + 1]] : ["light", "dark"];
// Widths for the end-of-scroll check: the floor (320) and the common phones.
const END_WIDTHS = [320, 360, 375, 390, 412, 430];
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
const server = await preview({ root, logLevel: "warn", build: { outDir: ".shots-build" }, preview: { port: SHOTS_PORT, strictPort: true, open: false } });
const origin = server.resolvedUrls?.local[0]?.replace(/\/$/, "") ?? `http://localhost:${SHOTS_PORT}`;

// In the page: the cells whose text is partly behind the frozen columns (a column resting half under the ticker and the
// outcome). A cell's own padding may sit under them; its content may not.
function straddlers(scroller) {
  const frozen = Number(scroller.dataset.frozen || 1);
  const edge = scroller.querySelectorAll("thead th")[frozen - 1].getBoundingClientRect().right;
  return [...scroller.querySelectorAll("th, td")]
    .filter((c) => c.cellIndex >= frozen && c.getBoundingClientRect().height > 0)
    .filter((c) => {
      const range = document.createRange();
      range.selectNodeContents(c);
      const box = range.getBoundingClientRect();
      return box.width > 0 && box.left < edge - 1.5 && box.right > edge + 1.5;
    })
    .slice(0, 3)
    .map((c) => c.textContent);
}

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
    // Sizes are judged at the page scale (base.css grows the root past 1440 x 900): a chart's svg text is in base px already.
    const pageScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const size = el.closest("[data-chart]") ? parseFloat(style.fontSize) : Math.round((parseFloat(style.fontSize) / pageScale) * 100) / 100;
    if (!scalePx.includes(size)) seenSizes.set(size, (seenSizes.get(size) ?? 0) + 1);
    const first = style.fontFamily.split(",")[0].replaceAll('"', "").trim();
    seenFamilies.add(first);
    // A day or a moment written with ordinary spaces can break across lines ("Fri," at the end of one line, "Nov 13" at the start of the next):
    // the formatters bind them with non-breaking spaces, so an ordinary space inside one is a bug wherever the text is (a note, a heading, a chart label).
    const loose = /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d\d:\d\d|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}\b/.exec(node.textContent);
    if (loose) problems.push(`a day that can break across lines: "${node.textContent.trim().slice(Math.max(0, loose.index - 10), loose.index + 30)}"`);
    const inScroller = el.closest(".table-scroll");
    if (!inScroller && rect.right > vw + 1) problems.push(`text sticks out of the viewport: "${node.textContent.trim().slice(0, 40)}" (right edge ${Math.round(rect.right)} > ${vw})`);
    if (rect.left < -1) problems.push(`text starts left of the viewport: "${node.textContent.trim().slice(0, 40)}"`);
    // A day ("Thu, Aug 27", with its year when it has one) never breaks across lines: weekday, month, date and year are one unit.
    if (!el.closest("svg")) {
      const days = /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{1,2}(?:,\s\d{4})?/g;
      for (const m of node.textContent.matchAll(days)) {
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top / 4)));
        if (lines.size > 1) problems.push(`a date breaks across lines: "${m[0].replaceAll("\u00A0", " ")}" in "${node.textContent.trim().slice(0, 50)}"`);
      }
    }
  }
  // Column heads must not run into one another: the text of two neighbouring heads is at least 12px apart.
  for (const row of document.querySelectorAll("table thead tr")) {
    const boxes = [...row.querySelectorAll("th:not([data-filler])")].flatMap((th) => {
      const range = document.createRange();
      range.selectNodeContents(th);
      const b = range.getBoundingClientRect();
      return b.width > 0 ? [{ text: th.textContent.trim(), left: b.left, right: b.right }] : [];
    });
    boxes.sort((a, b) => a.left - b.left);
    for (let i = 1; i < boxes.length; i += 1) if (boxes[i].left - boxes[i - 1].right < 12) problems.push(`column heads "${boxes[i - 1].text}" and "${boxes[i].text}" are ${Math.round(boxes[i].left - boxes[i - 1].right)}px apart`);
  }
  // Touch targets: every nav link and every enabled button is at least 44 x 44.
  for (const el of document.querySelectorAll("#root > header a, #root > header button, main button:not([disabled])")) {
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
  // Running text keeps its measure, which follows the text size: 34rem (544px) at 17px, 30rem (480px) at 15px, 26rem (416px) at 13px and 12px.
  for (const p of document.querySelectorAll("main p, footer p")) {
    if (p.closest(".table-scroll, svg, #__react_svg_text_measurement_id")) continue;
    const pageScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const size = Math.round((parseFloat(getComputedStyle(p).fontSize) / pageScale) * 100) / 100;
    const limit = (size >= 17 ? 544 : size >= 15 ? 480 : 416) * pageScale;
    const width = p.getBoundingClientRect().width;
    if ((p.textContent || "").length > 60 && width > limit + 2 && size <= 20) problems.push(`running text at ${size}px is ${Math.round(width)}px wide (measure is ${limit}px): "${(p.textContent || "").slice(0, 30)}"`);
  }
  for (const [size, n] of seenSizes) problems.push(`off-scale font size ${size}px on ${n} element(s)`);
  for (const f of seenFamilies) if (!families.includes(f)) problems.push(`font family outside the three: ${f}`);
  // A face that no text on the page uses is never fetched (the mono face on most pages): only check the ones in use.
  for (const f of seenFamilies) if (families.includes(f) && !document.fonts.check(`1em "${f}"`)) problems.push(`font not loaded: ${f}`);
  return problems;
}

// Focus a scrolling table and read the pixels just above its right end, where its edge fade sits: the focus ring
// (2px ink, offset 2px) must be whole there. The screenshot is decoded in a blank page (no CSP) with a canvas.
async function focusRingProblems(page, table, context) {
  await table.focus();
  const info = await table.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const ink = getComputedStyle(document.documentElement).getPropertyValue("--ink").trim();
    return { focused: el.matches(":focus-visible"), left: r.left, top: r.top, right: r.right, vw: window.innerWidth, ink };
  });
  if (!info.focused) return ["a scrolling table is not :focus-visible when focused"];
  const x0 = Math.max(0, Math.floor(Math.min(info.right, info.vw) - 48));
  const x1 = Math.floor(Math.min(info.right, info.vw) - 8);
  const clip = { x: x0, y: Math.max(0, Math.floor(info.top) - 6), width: x1 - x0, height: 10 };
  const png = await page.screenshot({ clip });
  const probe = await context.newPage();
  const lit = await probe.evaluate(
    async ({ b64, ink }) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16));
      // The ring is 2px, 2px above the table: rows 2..4 of the clip. A row counts when most of its pixels are ink.
      let best = 0;
      for (let y = 0; y < bitmap.height; y += 1) {
        let hits = 0;
        for (let x = 0; x < bitmap.width; x += 1) {
          const i = (y * bitmap.width + x) * 4;
          if (Math.abs(data[i] - r) < 12 && Math.abs(data[i + 1] - g) < 12 && Math.abs(data[i + 2] - b) < 12) hits += 1;
        }
        best = Math.max(best, hits / bitmap.width);
      }
      return best;
    },
    { b64: png.toString("base64"), ink: info.ink },
  );
  await probe.close();
  await table.evaluate((el) => el.blur());
  return lit > 0.9 ? [] : [`the focus ring of a scrolling table is clipped above its right end (ink on ${(lit * 100).toFixed(0)}% of the best row)`];
}

// The footer reads /api/v1/meta on every route. `vite preview` never finishes its 404 for a proxied API that is
// not running, so "network idle" cannot be used: wait for the footer to say where its data came from instead.
// The story's chapters and figures load as they come near. Scroll through it, as a reader does and at a reader's pace, until nothing
// is waiting, then back to the top: the audit and the pictures below see the whole page, and the layout shift counted includes the
// parts arriving.
async function scrollThroughStory(page) {
  for (let round = 0; round < 8; round += 1) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += 400) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(700);
    const waiting = await page.evaluate(() => document.querySelectorAll('[aria-busy="true"], .chapter-finding [role=status]').length);
    if (waiting === 0) break;
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
}

async function settle(page) {
  await page.waitForFunction(() => /Data to |Checked |Offline copy|Last live data|No data source can be reached/.test(document.querySelector("footer")?.textContent ?? ""), null, { timeout: 15000 });
}


// The end of the scroll, at the phone widths people actually have: every resting position, the very end included, keeps
// each column's content clear of the frozen columns, the right-hand fade clears at the end, and the end is reached.
async function endOfScroll(browser, origin, route, scheme, width) {
  const problems = [];
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto(origin + route, { waitUntil: "load" });
  await settle(page);
  await page.evaluate(() => document.fonts.ready);
  const tables = page.locator(".table-scroll");
  const count = Math.min(await tables.count(), 8);
  let seen = 0;
  for (let t = 0; t < count; t += 1) {
    const table = tables.nth(t);
    if (!(await table.evaluate((el) => el.scrollWidth > el.clientWidth + 1 && !el.hasAttribute("data-loading")))) continue;
    seen += 1;
    const label = `table ${t + 1} at ${width}px ${scheme}`;
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      await table.evaluate((el, f) => {
        el.scrollTo({ left: (el.scrollWidth - el.clientWidth) * f, behavior: "instant" });
      }, fraction);
      await page.waitForTimeout(450);
      const hidden = await table.evaluate(straddlers);
      if (hidden.length) problems.push(`${label}, ${fraction * 100}% scrolled: content behind the frozen columns: ${hidden.join(", ")}`);
    }
    // Scrolled to the end: it is the end, and nothing says there is more.
    await table.evaluate((el) => {
      el.scrollTo({ left: el.scrollWidth, behavior: "instant" });
    });
    await page.waitForTimeout(450);
    const end = await table.evaluate((el) => ({
      atEnd: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1.5,
      moreFade: el.parentElement.hasAttribute("data-more-right"),
      divider: getComputedStyle(el.querySelector("tbody tr").children[Number(el.dataset.frozen) - 1]).borderRightWidth,
    }));
    if (!end.atEnd) problems.push(`${label}: scroll cannot reach the end (a snap position stops short)`);
    if (end.moreFade) problems.push(`${label}: the right-hand fade is still on at the end of the scroll`);
    if (end.divider !== "1px") problems.push(`${label}: no divider at the frozen edge once scrolled`);
    if (seen <= 5) await table.screenshot({ path: join(outDir, `${slug(route)}-${width}-${scheme}-table-${t + 1}-end.png`) });
    if (seen === 1) {
      const aria = await table.ariaSnapshot();
      const group = /group "([^"]+)"/.exec(aria)?.[1];
      const named = /table "([^"]+)"/.exec(aria)?.[1];
      if (group !== "Scrolls sideways" || !named || named === group) problems.push(`${label}: accessibility snapshot needs a group labelled "Scrolls sideways" around a table with its own name:\n${aria.slice(0, 200)}`);
    }
  }
  await context.close();
  return { problems, seen };
}

// The footer with data: /api/v1/meta is answered (mocked: no API runs here) so the footer reads "Data to <day>, checked <age> ago". Every other shot shows the no-API state.
async function footerWithData(browser, origin, route, scheme, width) {
  const problems = [];
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: scheme, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  // 27 weekdays from Nov 4: the mocked window's session list (its length must match `sessions`).
  const sessionDates = [];
  for (let d = new Date("2026-11-04T00:00:00Z"); sessionDates.length < 27; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6 !== 0) sessionDates.push(d.toISOString().slice(0, 10));
  await page.route("**/api/v1/meta", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ generated_at_utc: new Date(Date.now() - 5 * 60_000).toISOString(), source: "live", data_as_of: day, commit: null, data_through: null, live_window: { start: "2026-11-04", end: "2026-12-11", today: day, sessions: 27, sessions_done: 8, session_dates: sessionDates }, progress: null, models: [] }),
    }),
  );
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  await page.goto(origin + route, { waitUntil: "load" });
  await settle(page);
  await page.evaluate(() => document.fonts.ready);
  const text = await page.locator("footer").innerText();
  if (!/Data to \w{3}, \w{3} \d+, checked \d+ minutes? ago/.test(text.replace(/\u00A0/g, " ")) || !/moves, Nov 4 to Dec 11, 2026\./.test(text.replace(/\u00A0/g, " "))) problems.push(`footer does not show the data: ${JSON.stringify(text.slice(0, 160))}`);
  problems.push(...(await page.evaluate(audit, { scalePx: SCALE_PX, families: FAMILIES })));
  await page.locator("footer").screenshot({ path: join(outDir, `${slug(route)}-${width}-${scheme}-footer-data.png`) });
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"]).analyze();
  for (const v of results.violations) problems.push(`axe ${v.id}: ${v.help}`);
  await context.close();
  return problems;
}

// The chart gallery (/styleguide/charts): each chart on the real payload, once with a mark picked (by the keyboard, the
// path every input method ends in) so its readout is showing, and once with the table view open.
// A wide chart (the event field, the heatmap, the break) uses the plate; every other one is held to 45rem. `still` charts open on a
// default pick, so their band shows a real readout at rest and never a hint; `motion` charts play an animation when they appear.
const CHARTS = [
  // The ledger, the running error and the baseline open on a default pick (a real row, never an instruction); the scoreboard and the break (its stepper and facts say which report it shows) have no readout band.
  { id: "ledger", still: true },
  { id: "scoreboard", noBand: true },
  { id: "running", still: true },
  { id: "baseline", still: true },
  { id: "break", wide: true, noBand: true, motion: true },
  { id: "gap", still: true },
  { id: "gap-cisco", still: true },
  { id: "gaps", still: true },
  { id: "events", wide: true, still: true },
  // The technology split has no default pick (CHARTS.md chart 6: a pick at rest sat on the median tick and read as a bug); at rest its band
  // states the two medians and the hint, like any chart that opens without a pick.
  { id: "tech" },
  { id: "heat", wide: true, still: true },
  { id: "history", still: true },
];

// A screenshot of a whole gallery entry, from its top to the last line of its source note, however tall it is. (An element
// screenshot under mobile emulation can stop at the visual viewport and cut the note's last line.)
async function snap(page, locator, path) {
  const box = await locator.boundingBox();
  if (!box) return;
  const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  // A few px around, so a focus frame drawn just outside the chart is in the picture.
  const pad = 4;
  const x = Math.max(0, box.x + scroll.x - pad);
  await page.screenshot({ path, fullPage: true, animations: "disabled", clip: { x, y: box.y + scroll.y - pad, width: box.width + (box.x + scroll.x - x) + pad, height: box.height + 2 * pad } });
}
// Limits for the readout band (docs/v1/CHARTS.md, Shared anatomy 8): about 120px at 390px, no more than about 140px at 320px.
const BAND_LIMIT = (width) => (width <= 360 ? 142 : 126);
// A phone is a touch device: its hint says "Tap", never the keyboard sentence.
const TOUCH_WIDTH = 768;

async function chartStates(browser, origin, scheme, width) {
  const problems = [];
  const touch = width <= TOUCH_WIDTH;
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  const page = await context.newPage();
  await page.goto(origin + "/styleguide/charts", { waitUntil: "load" });
  await settle(page);
  await page.evaluate(() => document.fonts.ready);
  for (const chart of CHARTS) {
    const { id } = chart;
    const demo = page.locator(`[data-demo="${id}"]`);
    await demo.scrollIntoViewIfNeeded();
    const svg = demo.locator("svg[role=group], svg[role=img]").first();
    if (chart.noBand) {
      if ((await demo.locator("[data-readout]").count()) > 0) problems.push(`${id}: has a readout band, which it should not`);
      await snap(page, demo, join(outDir, `charts-${id}-${width}-${scheme}-rest.png`));
      const noBox = await svg.boundingBox();
      if (noBox && noBox.width > width + 1) problems.push(`${id}: the chart is wider than the screen (${Math.round(noBox.width)} > ${width})`);
      // The table view is checked below, with the others.
    }
    // The rest state: a default pick, never an empty slot; for the others (still: false) the legend and a one-line hint that matches the device.
    const rest = chart.noBand ? "" : (await demo.locator("[role=status]").first().innerText()).trim();
    if (chart.still && !chart.noBand) {
      if (!rest) problems.push(`${id}: the readout is an empty slot on first load`);
      if (/^(Select a|Tap a)/.test(rest) || /arrow keys/i.test(rest)) problems.push(`${id}: the readout shows instructions, not a row: ${JSON.stringify(rest.slice(0, 60))}`);
    }
    if (!chart.still && !chart.noBand) {
      if (touch && !/Tap a/.test(rest)) problems.push(`${id}: the hint on a touch device is not "Tap ...": ${JSON.stringify(rest.slice(0, 60))}`);
      if (touch && /arrow keys/i.test(rest)) problems.push(`${id}: a touch device shows the keyboard hint`);
      if (!touch && !/Select a/.test(rest)) problems.push(`${id}: the hint on a keyboard device is not "Select ...": ${JSON.stringify(rest.slice(0, 60))}`);
    }
    if (chart.motion) await page.waitForTimeout(800);
    if (!chart.noBand) {
    await snap(page, demo, join(outDir, `charts-${id}-${width}-${scheme}-rest.png`));
    const band = await demo.locator("[data-readout]").first().boundingBox();
    const limit = chart.bandLimit ?? BAND_LIMIT(width);
    if (band && band.height > limit) problems.push(`${id}: the readout band is ${Math.round(band.height)}px tall (limit ${limit}px at ${width}px)`);
    await svg.focus();
    // The chart must not move while rows are picked: step through up to 19 rows (and the last) and compare its top.
    const top0 = (await svg.boundingBox())?.y;
    for (let step = 0; step < 19; step += 1) {
      await page.keyboard.press("ArrowDown");
      const top = (await svg.boundingBox())?.y;
      if (top0 !== undefined && top !== undefined && Math.abs(top - top0) > 0.5) {
        problems.push(`${id}: the chart moved ${Math.round(top - top0)}px when row ${step + 1} was picked (the readout changed height)`);
        break;
      }
    }
    await page.keyboard.press("End");
    {
      const top = (await svg.boundingBox())?.y;
      if (top0 !== undefined && top !== undefined && Math.abs(top - top0) > 0.5) problems.push(`${id}: the chart moved ${Math.round(top - top0)}px when the last row was picked`);
    }
    // The readout, picked: at most four short lines, inside the band.
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(150);
    const readout = (await demo.locator("[role=status]").first().innerText()).trim();
    if (!readout || (!chart.still && /^(Select a|Tap a)/.test(readout))) problems.push(`${id}: picking with the keyboard did not fill the readout`);
    const fits = await demo.evaluate((root) => {
      const bandEl = root.querySelector("[data-readout]");
      const live = bandEl?.querySelector("[role=status]");
      return bandEl && live ? live.getBoundingClientRect().height <= bandEl.getBoundingClientRect().height : true;
    });
    if (!fits) problems.push(`${id}: the picked readout is taller than its band`);
    const box = await svg.boundingBox();
    if (box && box.width > width + 1) problems.push(`${id}: the chart is wider than the screen (${Math.round(box.width)} > ${width})`);
    if (chart.motion) await page.waitForTimeout(800);
    await snap(page, demo, join(outDir, `charts-${id}-${width}-${scheme}-picked.png`));

    // The ledger, with Cisco picked (filed a day later: the note must be visible and fit the band) and with NBIS picked.
    if (id === "ledger" && (width === 320 || width === 390)) {
      for (const [name, downs, needle] of [["csco", 1, /Thu, Nov 12, after close.*the results came a day later, so the move is measured on Fri, Nov 13/], ["nbis", 2, /No official filing was found/]]) {
        await page.keyboard.press("Home");
        for (let i = 0; i < downs; i += 1) await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(100);
        const text = (await demo.locator("[role=status]").first().innerText()).replace(/\s+/g, " ");
        if (!needle.test(text)) problems.push(`ledger ${name}: the readout does not say ${needle}: ${JSON.stringify(text.slice(0, 160))}`);
        const ok = await demo.evaluate((root) => {
          const bandEl = root.querySelector("[data-readout]");
          const live = bandEl?.querySelector("[role=status]");
          const note = [...(live?.querySelectorAll("p") ?? [])].at(-1);
          if (!bandEl || !note) return false;
          const b = bandEl.getBoundingClientRect();
          const n = note.getBoundingClientRect();
          return n.bottom <= b.bottom + 0.5 && n.top >= b.top;
        });
        if (!ok) problems.push(`ledger ${name}: the note does not fit inside the readout band`);
        await snap(page, demo, join(outDir, `charts-ledger-${width}-${scheme}-${name}.png`));
      }
    }

    }
    // Every figure, chart and table view alike, is held to one 45rem measure starting on the plate's left edge.
    const figureBox = await demo.locator("figure").first().boundingBox();
    const pageScale = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize) / 16);
    if (!chart.wide && figureBox && figureBox.width > 720 * pageScale + 1) problems.push(`${id}: the figure is wider than 45rem (${Math.round(figureBox.width)}px)`);
    await demo.getByRole("button", { name: "View as table" }).click();
    await page.waitForTimeout(150);
    if ((await demo.locator("table").count()) === 0) problems.push(`${id}: the table view did not open`);
    // With the table view open: the page does not scroll sideways, no table scrolls (there is no scroller, fade or frozen
    // column), no text is cut, dates and numbers do not wrap, and every row has one height.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) problems.push(`${id}: the page scrolls sideways by ${overflow}px with the table view open`);
    const tableChecks = await demo.evaluate((root) => {
      const out = [];
      if (root.querySelector(".table-scroll, .table-fade, .table-edge")) out.push({ scroller: true });
      for (const table of root.querySelectorAll("table")) {
        const frame = table.parentElement.getBoundingClientRect();
        const t = table.getBoundingClientRect();
        // Rows are as tall as their own content, never under about 3rem (48px less the missing top border of the first row).
        const tooShort = [...table.querySelectorAll("tbody tr")].filter((tr) => tr.getBoundingClientRect().height < 46).length;
        // Text is cut when it runs past the cell's content box. The text is measured, not the cell's scrollWidth: a ticker link's 44px touch
        // target is an absolute ::after that may stand wider than a short ticker (QCOM in a narrow first column) without hiding a letter.
        const cut = [...table.querySelectorAll("th, td")].filter((c) => {
          const range = document.createRange();
          range.selectNodeContents(c);
          const text = range.getBoundingClientRect();
          if (text.width === 0) return false;
          const box = c.getBoundingClientRect();
          const cs = getComputedStyle(c);
          return text.left < box.left + parseFloat(cs.paddingLeft) - 1 || text.right > box.right - parseFloat(cs.paddingRight) + 1;
        }).length;
        // A number or a date wraps if its text takes more than one line.
        const lineCount = (el) => {
          // Lines of text only (an icon beside the text is not a line).
          const tops = new Set();
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const rect of range.getClientRects()) tops.add(Math.round(rect.top / 4));
          }
          return tops.size;
        };
        const wraps = [...table.querySelectorAll("td[data-kind=num], td[data-nowrap]")].filter((c) => lineCount(c) > 1 && !c.querySelector(".sub-line")).length;
        // Headers: two lines at most.
        const tallHeads = [...table.querySelectorAll("thead th")].filter((th) => lineCount(th) > 2).length;
        // Numbers are at least 16px apart: the text of each numeric cell against the next one's, row by row.
        const crowded = [...table.querySelectorAll("tbody tr")].filter((tr) => {
          const cells = [...tr.querySelectorAll("td[data-kind=num]")];
          const rects = cells.map((c) => {
            const r = document.createRange();
            r.selectNodeContents(c.querySelector(".block") ?? c);
            const box = r.getBoundingClientRect();
            return { left: box.left, right: box.right };
          });
          return rects.some((r, i) => i > 0 && r.left - rects[i - 1].right < 16);
        }).length;
        out.push({
          scroller: false,
          overflows: t.right > frame.right + 1 || table.scrollWidth > frame.width + 1,
          cut,
          wraps,
          tooShort,
          tallHeads,
          crowded,
        });
      }
      return out;
    });
    for (const [i, t] of tableChecks.entries()) {
      if (t.scroller) problems.push(`${id}: a chart table view has a scroller, fade or frozen column`);
      else {
        if (t.overflows) problems.push(`${id}: table ${i + 1} is wider than its frame (it would scroll or clip)`);
        if (t.cut > 0) problems.push(`${id}: table ${i + 1}: ${t.cut} cell(s) have text cut off`);
        if (t.wraps > 0) problems.push(`${id}: table ${i + 1}: ${t.wraps} number or date cell(s) can wrap`);
        if (t.tooShort > 0) problems.push(`${id}: table ${i + 1}: ${t.tooShort} row(s) are under 3rem tall`);
        if (t.tallHeads > 0) problems.push(`${id}: table ${i + 1}: a header takes more than two lines`);
        if (t.crowded > 0) problems.push(`${id}: table ${i + 1}: ${t.crowded} row(s) have numbers under 16px apart`);
      }
    }
    const tableFigure = await demo.locator("figure").first().boundingBox();
    if (figureBox && tableFigure && Math.abs(tableFigure.x - figureBox.x) > 1) problems.push(`${id}: the table view does not start where the chart did`);
    if (!chart.wide && tableFigure && tableFigure.width > 721) problems.push(`${id}: the table view is wider than 45rem (${Math.round(tableFigure.width)}px)`);
    await snap(page, demo, join(outDir, `charts-${id}-${width}-${scheme}-table.png`));
    // The round trip: "View as chart" brings the chart back drawn at its width (an element that was unmounted and mounted again is
    // measured again): it has width, and marks, axes and text, not a blank frame.
    await demo.getByRole("button", { name: "View as chart" }).click();
    await page.waitForTimeout(200);
    const back = await demo.evaluate((root) => {
      const svg = root.querySelector("svg[role=group], svg[role=img]");
      const canvas = root.querySelector("canvas");
      return { width: svg?.getBoundingClientRect().width ?? 0, drawn: svg ? svg.querySelectorAll("line, rect, path, circle, text").length : 0, canvasWidth: canvas ? canvas.width : null };
    });
    if (back.width < 100 || back.drawn < 10) problems.push(`${id}: after "View as table" and "View as chart" the chart is blank (width ${Math.round(back.width)}px, ${back.drawn} marks)`);
    if (back.canvasWidth !== null && back.canvasWidth < 100) problems.push(`${id}: after the table view the canvas is ${back.canvasWidth}px wide`);
    if (id === "heat") {
      // A cell with no value (VRSK, Nov 6) and one with a value (ARM, Nov 4) give the readout band the same height, so the chart
      // does not move; and the missing cell says why in plain words, never the pipeline's codes.
      await svg.focus();
      await page.keyboard.press("Home");
      const withValue = await svg.boundingBox();
      for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      const empty = await svg.boundingBox();
      const said = (await demo.locator("[role=status]").first().innerText()).replace(/\s+/g, " ");
      if (withValue && empty && Math.abs(withValue.y - empty.y) > 0.5) problems.push(`heat: picking a cell with no value moved the chart by ${Math.round(empty.y - withValue.y)}px`);
      if (!/No usable option quote in either snapshot that day\./.test(said) || /\dZ|quotes:|_/.test(said)) problems.push(`heat: the empty cell's readout is not plain words: ${JSON.stringify(said.slice(0, 120))}`);
    }
    if (id === "events") {
      // The event field's keyboard: a year at a time.
      await svg.focus();
      await page.keyboard.press("Home");
      const year = (await demo.locator("[role=status]").first().innerText()).trim();
      if (!/^2004/.test(year)) problems.push(`events: Home did not go to 2004 (the band says ${JSON.stringify(year.slice(0, 40))})`);
    }
  }
  // The running error with nothing scored: one sentence in the plot, no readout band (so no hint), and no tab stop.
  const empty = page.locator('[data-demo="running-edge-Nothing scored yet"]');
  await empty.scrollIntoViewIfNeeded();
  const emptyChecks = await empty.evaluate((root) => ({ band: root.querySelector("[data-readout]") !== null, focusable: root.querySelector("svg[tabindex], svg[role=group]") !== null, sentence: root.querySelector("svg[role=img]")?.textContent ?? "" }));
  if (emptyChecks.band) problems.push("running, nothing scored: a readout band (and a hint) is shown with nothing to pick");
  if (emptyChecks.focusable) problems.push("running, nothing scored: the chart is a tab stop with nothing to pick");
  if (!/No scores yet/.test(emptyChecks.sentence)) problems.push("running, nothing scored: the in-plot sentence is missing");
  await snap(page, empty, join(outDir, `charts-running-${width}-${scheme}-empty.png`));
  await context.close();
  return problems;
}

// The break on four real reports (the keys step the stepper from its first report, APP, or from its last, AMAT, the newest), at the
// widths checked for the break: the outcome must be the first thing the eye lands on. One is a rise (APP), one has no v0 (MELI).
const BREAK_REPORTS = [
  ["AMAT", []],
  ["CSCO", ["End", "ArrowLeft"]],
  ["MELI", ["Home", "ArrowRight", "ArrowRight"]],
  ["APP", ["Home"]],
];
// What the first screen of the story must hold (docs/v1/CHARTS.md chart 10): on a phone (390 x 844) the landing value's label, whole; at 1440 x 900
// the whole plot of the break, its x axis included. Measured before anything is scrolled.
async function firstScreen(page, width) {
  if (width !== 390 && width !== 1440) return [];
  try {
    await page.waitForSelector(".story-fig-break svg[role=group]", { timeout: 15000 });
  } catch {
    return ["the break did not draw on the first screen"];
  }
  await page.waitForTimeout(300);
  const m = await page.evaluate(() => {
    const svg = document.querySelector(".story-fig-break svg[role=group]");
    const land = svg?.querySelector("text.font-serif");
    return { vh: window.innerHeight, scroll: window.scrollY, svgBottom: svg?.getBoundingClientRect().bottom ?? null, landBottom: land?.getBoundingClientRect().bottom ?? null };
  });
  if (width === 390 && (m.landBottom === null || m.landBottom > m.vh)) return [`the landing value of the break ends at ${Math.round(m.landBottom ?? 0)}px, below the first screen (${m.vh}px)`];
  if (width === 1440 && (m.svgBottom === null || m.svgBottom > m.vh)) return [`the break's plot (with its x axis) ends at ${Math.round(m.svgBottom ?? 0)}px, below the first screen (${m.vh}px)`];
  console.log(`      first screen at ${width}: landing ends ${Math.round(m.landBottom ?? 0)}px, plot ends ${Math.round(m.svgBottom ?? 0)}px of ${m.vh}px`);
  return [];
}

// Rhythm: between the blocks of a page, a chapter, a section and a figure the space is a value of the spacing scale (0.25 to 7rem) and
// nothing else. It runs on every route: the story's chapters and figures, and on the other pages the page body, each section and each figure.
async function rhythm(page) {
  return page.evaluate(() => {
    // The steps in px at the page scale (base.css grows the root past 1440 x 900).
    const pageScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const scale = [0, 4, 8, 12, 16, 24, 32, 48, 72, 112].map((v) => v * pageScale);
    const problems = [];
    const name = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(" ")[0] : ""}`;
    const parts = [...document.querySelectorAll("main .page-body, main section, main .story section.chapter, main .story section.opening, main figure:not([aria-busy])")];
    for (const box of parts) {
      let prev = null;
      for (const el of box.children) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.position === "absolute" || cs.position === "fixed" || el.hasAttribute("aria-hidden") || el.tagName === "SCRIPT" || el.classList.contains("sr-only")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height === 0) continue;
        if (prev) {
          const gap = Math.round((rect.top - prev.rect.bottom) * 10) / 10;
          if (gap > 0 && !scale.some((v) => Math.abs(v - gap) <= 1)) problems.push(`${Math.round(gap)}px between ${name(prev.el)} and ${name(el)} in ${box.id || name(box)} is not a step of the spacing scale`);
        }
        prev = { el, rect };
      }
    }
    return [...new Set(problems)].slice(0, 8);
  });
}

// The title block of every route is one thing: one h1, 2rem on a phone and 2.75rem from 768px (a company's name, the story's question and the
// not-found pages included), a lede in the serif in full ink at 1.25rem (1.5rem from 768px) on the 34rem measure that breaks like text, with no
// short line in the middle of it and no stranded word at its end, and every table head set alike (12px, semibold, tertiary ink, over cells of
// its own alignment, in at most two lines).
async function titleBlock(page, width) {
  return page.evaluate((width) => {
    const problems = [];
    // Sizes in base px at the page scale (base.css).
    const pageScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
    const h1s = document.querySelectorAll("h1");
    if (h1s.length !== 1) problems.push(`${h1s.length} h1 elements (one is the rule)`);
    const h1 = h1s[0];
    if (h1) {
      const size = Math.round((parseFloat(getComputedStyle(h1).fontSize) / pageScale) * 100) / 100;
      const want = width >= 768 ? 44 : 32;
      if (size !== want) problems.push(`the page title is ${size}px, not ${want}px at ${width}px`);
      if (!getComputedStyle(h1).fontFamily.startsWith('"Source Serif 4"')) problems.push("the page title is not in the serif");
    }
    const ink = getComputedStyle(document.documentElement).getPropertyValue("--ink").trim();
    const toRgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
    const ledes = document.querySelectorAll(".lede");
    if (ledes.length > 1) problems.push(`${ledes.length} ledes on one page`);
    for (const lede of ledes) {
      const cs = getComputedStyle(lede);
      const size = Math.round((parseFloat(cs.fontSize) / pageScale) * 100) / 100;
      const want = width >= 768 ? 24 : 20;
      if (size !== want) problems.push(`the lede is ${size}px, not ${want}px at ${width}px`);
      if (cs.color !== toRgb(ink)) problems.push(`the lede is ${cs.color}, not full ink ${toRgb(ink)}`);
      if (!cs.fontFamily.startsWith('"Source Serif 4"')) problems.push("the lede is not in the serif");
      const box = lede.getBoundingClientRect();
      if (box.width > 544 * pageScale + 1) problems.push(`the lede is ${Math.round(box.width)}px wide (measure ${Math.round(544 * pageScale)}px)`);
      if (!["pretty", "balance"].includes(cs.textWrapStyle)) problems.push(`the lede's text-wrap is ${cs.textWrapStyle}`);
      if (h1 && box.top < h1.getBoundingClientRect().bottom) problems.push("the lede is not under the title");
      // Lines of the lede: a line in the middle that is under half the widest line is a short forced line; a last line of one word is stranded.
      if (lede.querySelector(".skeleton-bar, [aria-busy]")) continue;
      const walker = document.createTreeWalker(lede, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const lines = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement?.closest("[aria-hidden]")) continue;
        for (let i = 0; i < n.length; i += 1) {
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getBoundingClientRect();
          if (r.width === 0) continue;
          let line = lines.find((l) => Math.abs(l.top - r.top) < 4);
          if (!line) lines.push((line = { top: r.top, left: r.left, right: r.right, text: "" }));
          line.left = Math.min(line.left, r.left);
          line.right = Math.max(line.right, r.right);
          line.text += n.data[i];
        }
      }
      lines.sort((a, b) => a.top - b.top);
      const widest = Math.max(...lines.map((l) => l.right - l.left));
      lines.forEach((l, i) => {
        const w = l.right - l.left;
        if (i < lines.length - 1 && lines.length > 2 && w < widest * 0.5) problems.push(`the lede has a short line in the middle (${Math.round(w)}px of ${Math.round(widest)}px): "${l.text.trim()}"`);
        if (i === lines.length - 1 && lines.length > 1 && l.text.trim().split(/[\s\u00A0]+/).length === 1) problems.push(`the lede ends on a stranded word: "${l.text.trim()}"`);
      });
    }
    if (!document.querySelector("h1") || !document.querySelector(".lede")) {
      // A page with no lede (a failed load) has the title alone; the title is still checked above.
    }
    // Table heads.
    const sizes = new Set();
    for (const table of document.querySelectorAll("main table")) {
      const body = table.querySelector("tbody tr");
      for (const th of table.querySelectorAll("thead th:not([data-filler])")) {
        if (th.getBoundingClientRect().width === 0 || !th.textContent.trim()) continue;
        const cs = getComputedStyle(th);
        sizes.add(`${cs.fontSize}/${cs.fontWeight}/${cs.color}`);
        const label = th.textContent.trim().slice(0, 24);
        const range = document.createRange();
        range.selectNodeContents(th);
        const lineTops = new Set([...range.getClientRects()].map((r) => Math.round(r.top / 4)));
        if (lineTops.size > 2) problems.push(`table head "${label}" takes ${lineTops.size} lines`);
        if (th.scrollWidth > th.clientWidth + 1) problems.push(`table head "${label}" is cut off`);
        const cell = body?.children[th.cellIndex];
        if (cell && cell.textContent.trim() && getComputedStyle(cell).textAlign !== cs.textAlign && cell.dataset.kind === "num") problems.push(`table head "${label}" is ${cs.textAlign}-aligned over ${getComputedStyle(cell).textAlign}-aligned numbers`);
      }
    }
    if (sizes.size > 1) problems.push(`table heads are not set alike: ${[...sizes].join(" | ")}`);
    return problems;
  }, width);
}

// A page is judged and photographed once its data regions have finished loading (or failed): a skeleton's stand-in text is not the page. A region
// that is still loading after the timeout is its own problem, not a screenshot of a skeleton.
async function waitLoaded(page, problems, ms = 20000) {
  const loading = () => document.querySelectorAll('[aria-busy="true"], .skeleton-bar').length;
  try {
    await page.waitForFunction(() => document.querySelectorAll('[aria-busy="true"], .skeleton-bar').length === 0, null, { timeout: ms });
  } catch {
    problems.push(`still loading after ${ms / 1000}s: ${await page.evaluate(loading)} region(s) still show a skeleton`);
  }
  await page.waitForTimeout(150);
}
async function breakReports(browser, origin, scheme, width) {
  const problems = [];
  const touch = width <= TOUCH_WIDTH;
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  const page = await context.newPage();
  await page.goto(origin + "/styleguide/charts", { waitUntil: "load" });
  await settle(page);
  await page.evaluate(() => document.fonts.ready);
  const demo = page.locator('[data-demo="break"]');
  await demo.scrollIntoViewIfNeeded();
  const svg = demo.locator("svg[role=group]").first();
  for (const [ticker, keys] of BREAK_REPORTS) {
    await svg.focus();
    for (const key of keys) await page.keyboard.press(key);
    await page.waitForTimeout(800);
    // The break has no readout band (since 5c1e428): the stepper names the report, its company linked to the company page, and the facts
    // line under it says when the results came. The link is read, since the stepper shows the company's name, not its ticker.
    const shown = await demo.evaluate((root) => {
      const link = root.querySelector('p a[href*="/company/"]');
      return { ticker: decodeURIComponent(link?.getAttribute("href")?.split("/company/")[1] ?? ""), name: link?.closest("p")?.textContent?.trim() ?? "", facts: root.querySelector("[role=status]")?.textContent?.trim() ?? "" };
    });
    if (shown.ticker !== ticker) problems.push(`break: expected the stepper to show ${ticker}, got ${JSON.stringify(shown.ticker || shown.name.slice(0, 40))}`);
    if (!/^(Results came|Scheduled for) /.test(shown.facts)) problems.push(`break ${ticker}: the facts line under the stepper does not say when the results came: ${JSON.stringify(shown.facts.slice(0, 60))}`);
    // The move is the one large figure, in the serif, and inside the picture.
    const move = await demo.evaluate((root) => {
      const text = root.querySelector("svg[role=group] text.font-serif");
      const box = root.querySelector("svg[role=group]")?.getBoundingClientRect();
      const t = text?.getBoundingClientRect();
      return text && box && t ? { text: text.textContent, size: parseFloat(getComputedStyle(text).fontSize), inside: t.left >= box.left - 1 && t.right <= box.right + 1 && t.top >= box.top - 1 && t.bottom <= box.bottom + 1 } : null;
    });
    if (!move) problems.push(`break ${ticker}: no signed move in the picture`);
    else if (!move.inside) problems.push(`break ${ticker}: the signed move runs outside the picture`);
    await snap(page, demo, join(outDir, `break-${ticker}-${width}-${scheme}.png`));
  }
  await context.close();
  return problems;
}

// Fractional glyph advances on every platform, as on a Mac (see smoke.mjs): the same wrapping, so the same heights.
const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });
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
        // No API runs here: /api/v1 and /data/v1 may fail (that is the offline path); nothing else may.
        const expected = (url) => /\/(api|data)\/v1\//.test(url);
        page.on("console", (m) => {
          if (m.type() === "error" && !expected(m.location().url ?? "")) problems.push(`console error: ${m.text()}`);
        });
        page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
        page.on("requestfailed", (r) => {
          if (!expected(r.url())) problems.push(`request failed: ${r.url()}`);
        });
        page.on("response", (r) => {
          if (r.status() >= 400 && !expected(r.url())) problems.push(`HTTP ${r.status()}: ${r.url()}`);
        });
        await page.addInitScript(() => {
          window.__cls = 0;
          new PerformanceObserver((list) => {
            for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
          }).observe({ type: "layout-shift", buffered: true });
        });
        await page.goto(origin + route, { waitUntil: "load" });
        await settle(page);
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(400);
        if (route === "/") problems.push(...(await firstScreen(page, width)));
        if (route === "/") await scrollThroughStory(page);
        await waitLoaded(page, problems);
        if (route.startsWith("/styleguide")) {
          // The gallery is not a page of the site: no title block rules.
        } else {
          problems.push(...(await rhythm(page)));
          problems.push(...(await titleBlock(page, width)));
        }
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
          await page.screenshot({ path: file, fullPage: true, animations: "disabled", clip: { x: 0, y, width, height: Math.min(TILE, total - y) } });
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
          await page.waitForTimeout(400);
          // No cell is left half hidden beside the frozen columns: each scrolling cell is whole or fully tucked away.
          const halves = await table.evaluate(straddlers);
          if (halves.length) problems.push(`table ${t + 1}: cell(s) half hidden beside the frozen columns: ${halves.join(", ")}`);
          await table.screenshot({ path: join(outDir, `${slug(route)}-${width}-${scheme}-table-${t + 1}-scrolled.png`) });
          captured += 1;
          if (t === 0) problems.push(...(await focusRingProblems(page, table, context)));
        }
        console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${label}${cls ? `  (layout shift ${cls.toFixed(4)})` : ""}`);
        for (const p of [...new Set(problems)]) failures.push(`${label}: ${p}`);
        await context.close();
      }
    }
  }

  // The footer with data, on the live page and the home page, at the floor, a phone, a tablet and a desktop.
  for (const route of routes.filter((r) => r === "/live" || r === "/")) {
    for (const scheme of SCHEMES) {
      for (const width of [320, 390, 768, 1440]) {
        const problems = await footerWithData(browser, origin, route, scheme, width);
        console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${route} ${width}px ${scheme} footer with data`);
        for (const p of problems) failures.push(`${route} ${width}px ${scheme} footer with data: ${p}`);
        captured += 1;
      }
    }
  }

  // The chart gallery with a mark picked and with the table view open, at every width.
  if (routes.includes("/styleguide/charts") && !noStates) {
    for (const scheme of SCHEMES) {
      for (const { width } of WIDTHS) {
        const problems = await chartStates(browser, origin, scheme, width);
        console.log(`${problems.length === 0 ? "ok  " : "FAIL"} /styleguide/charts ${width}px ${scheme} picked and table views`);
        for (const p of problems) failures.push(`/styleguide/charts ${width}px ${scheme} picked and table views: ${p}`);
        captured += CHARTS.length * 3;
      }
    }
  }

  // The break on AMAT, CSCO, MELI and APP at 320, 390, 768 and 1440.
  if (routes.includes("/styleguide/charts") && !noStates) {
    for (const scheme of SCHEMES) {
      for (const width of [320, 390, 768, 1440]) {
        const problems = await breakReports(browser, origin, scheme, width);
        console.log(`${problems.length === 0 ? "ok  " : "FAIL"} /styleguide/charts ${width}px ${scheme} the break on four reports`);
        for (const p of problems) failures.push(`/styleguide/charts ${width}px ${scheme} the break on four reports: ${p}`);
        captured += BREAK_REPORTS.length;
      }
    }
  }

  // Tables scrolled to the end at the common phone widths (the routes that have tables).
  for (const route of routes.filter((r) => r === "/styleguide")) {
    for (const scheme of SCHEMES) {
      for (const width of END_WIDTHS) {
        const { problems, seen } = await endOfScroll(browser, origin, route, scheme, width);
        console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${route} ${width}px ${scheme} tables scrolled to the end (${seen} tables)`);
        for (const p of problems) failures.push(`${route} ${p}`);
        captured += Math.min(seen, 4);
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
