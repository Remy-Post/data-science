// Smoke test of the production build under the production Content-Security-Policy.
//
//   npm run build && npm run smoke
//
// Serves dist/ with `vite preview` (which sends the exact CSP from csp.ts) and loads every route in Chromium in both colour
// schemes and in the two states the site really has. It needs no API: the browser's `/api/*` and `/data/*` requests are
// answered here from the payload fixtures in the repository (`API answering`), or the API is refused with a 502 and the offline
// copy answers from the same fixtures (`API down`). Any request that is not one of those, an unexpected `/api` or `/data`
// path included (it gets a 404), any console error, page error, failed request, CSP violation or HTTP error fails the run,
// and so does a footer that does not say which of the two states it is in. The theme choice stored before load must also be
// applied before first paint.
import { chromium } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { preview } from "vite";

if (!existsSync("dist/index.html")) {
  console.error("smoke: dist/ is missing; run `npm run build` first.");
  process.exit(2);
}

const fixture = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const meta = fixture("../src/charts/__fixtures__/meta.json");
const live = fixture("../src/charts/__fixtures__/live.json");
const health = fixture("../src/routes/__fixtures__/health.json");
// What the story's chapters read as they are scrolled to.
const events = fixture("../src/charts/__fixtures__/events.json");
const surface = fixture("../src/charts/__fixtures__/surface.json");
const validation = fixture("../src/charts/__fixtures__/validation.json");
const nvda = fixture("../src/story/__fixtures__/NVDA.json");
const jobs = fixture("../src/routes/__fixtures__/jobs.json");
const offlineJobs = JSON.stringify({ ...JSON.parse(jobs), runs_enabled: false });

// What each URL path answers. Nothing else under /api or /data exists in a smoke run.
const API = {
  "/api/v1/meta": meta,
  "/api/v1/live": live,
  "/api/v1/health": health,
  "/api/v1/events": events,
  "/api/v1/surface": surface,
  "/api/v1/validation": validation,
  "/api/v1/companies/NVDA": nvda,
  "/api/jobs": jobs,
};
const OFFLINE = {
  "/data/v1/meta.json": meta,
  "/data/v1/live.json": live,
  "/data/v1/health.json": health,
  "/data/v1/events.json": events,
  "/data/v1/surface.json": surface,
  "/data/v1/validation.json": validation,
  "/data/v1/companies/NVDA.json": nvda,
  "/data/jobs.json": offlineJobs,
};

const safePath = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
};

const STATES = [
  // The API answers; there is no offline copy to ask for.
  { name: "API answering", answers: API, footer: /Data to \w{3}, \w{3} \d+, checked/, expected: () => false },
  // The API is refused (a sleeping Mac behind the tunnel answers 502); the offline copy answers. The refused /api requests are
  // the state under test, so they, and only they, are allowed to fail.
  { name: "API down", answers: OFFLINE, footer: /Offline copy: data to \w{3}, \w{3} \d+, saved/, expected: (url) => /^\/api\//.test(safePath(url)) },
];

const ROUTES = ["/", "/live", "/health", "/runs", "/company/NVDA", "/no/such/page"];
const server = await preview({ root: process.cwd(), logLevel: "error", preview: { port: 4176, strictPort: true, open: false } });
const origin = "http://localhost:4176";
const browser = await chromium.launch();
const failures = [];

// The footer reads /api/v1/meta on every route and says where its data came from; wait for that before judging the page.
async function settle(page) {
  await page.waitForFunction(() => /Data to |Checked |Offline copy|Last live data|No data source can be reached/.test(document.querySelector("footer")?.textContent ?? ""), null, { timeout: 15000 });
}

// The story's chapters and figures load as they come near: scroll through it, as a reader does, until none is waiting, and
// check that every one of them arrived and that the chapter list followed.
async function scrollThroughStory(page, here) {
  for (let round = 0; round < 8; round += 1) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height; y += 500) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(80);
    }
    await page.waitForTimeout(600);
    const waiting = await page.evaluate(() => document.querySelectorAll('[aria-busy="true"], .chapter-body, .chapter-finding [role=status]').length);
    if (waiting === 0) break;
  }
  const state = await page.evaluate(() => ({
    waiting: document.querySelectorAll('[aria-busy="true"], .chapter-body, .chapter-finding [role=status]').length,
    figures: [...document.querySelectorAll(".story-fig svg[role=group], .story-fig svg[role=img]")].length,
    errors: [...document.querySelectorAll('[role=alert]')].map((e) => e.textContent.slice(0, 60)),
    current: document.querySelector('nav[aria-label="Chapters"] [aria-current]')?.textContent ?? null,
  }));
  if (state.waiting > 0) here(`the story still has ${state.waiting} part(s) waiting after it was scrolled through`);
  if (state.errors.length > 0) here(`the story shows an error: ${state.errors.join("; ")}`);
  if (state.figures < 9) here(`the story drew ${state.figures} of its 9 figures`);
  if (state.current !== "Limits") here(`at the end of the page the chapter list marks ${JSON.stringify(state.current)}, not "Limits"`);
}

// Every chapter and figure of the story holds, until it has loaded, the room styles/story-heights.css reserves for it (measured by hand
// on the real payloads). A text change that makes a part taller or shorter than its reservation moves everything below it when it
// arrives, so here every part, loaded, is measured against its reservation at 390 and 1440 px on the fixture payloads. A part off by
// more than a fortieth of the screen's height (the layout-shift budget of 0.02, with a little slack for the fixtures) fails the run.
async function checkReservedHeights(browser, origin, width, height, failures) {
  const context = await browser.newContext({ viewport: { width, height } });
  await context.route(isApiOrData, (r) => {
    const body = API[new URL(r.request().url()).pathname];
    return body === undefined ? r.fulfill({ status: 404, contentType: "text/plain", body: "Not found" }) : r.fulfill({ status: 200, contentType: "application/json", body });
  });
  const page = await context.newPage();
  const here = (message) => failures.push(`reserved heights at ${width}px: ${message}`);
  await page.goto(origin + "/", { waitUntil: "load" });
  await settle(page);
  await scrollThroughStory(page, here);
  const rows = await page.evaluate(() => {
    const px = (name) => parseFloat(getComputedStyle(document.querySelector(".story")).getPropertyValue(name));
    const out = [];
    for (const section of document.querySelectorAll("section.chapter")) {
      const h2 = section.querySelector("h2");
      out.push({ name: `chapter ${section.id}`, real: section.getBoundingClientRect().bottom - h2.getBoundingClientRect().bottom, reserved: px(`--body-${section.id}`) });
    }
    for (const box of document.querySelectorAll(".story-fig")) {
      const kind = box.dataset.figure;
      // A figure that is empty, failed or showing its table is as tall as it is; only a drawn chart is held to its reservation.
      if (box.querySelector("figure[aria-label], table")) continue;
      out.push({ name: `figure ${kind}`, real: box.getBoundingClientRect().height, reserved: px(`--fig-${kind}`) });
    }
    return out;
  });
  const allowed = height / 40;
  for (const r of rows) {
    if (!Number.isFinite(r.reserved)) here(`${r.name} has no reserved height`);
    else if (Math.abs(r.real - r.reserved) > allowed) here(`${r.name} is ${Math.round(r.real)}px tall and reserves ${Math.round(r.reserved)}px (more than ${Math.round(allowed)}px apart: re-measure styles/story-heights.css)`);
  }
  await context.close();
}

const isApiOrData = (url) => url.origin === origin && /^\/(api|data)\//.test(url.pathname);

try {
  for (const state of STATES) {
    for (const scheme of ["light", "dark"]) {
      for (const route of ROUTES) {
        const context = await browser.newContext({ colorScheme: scheme, viewport: { width: 390, height: 800 } });
        // Every /api and /data request is answered here, never by a server: from the fixtures, a 502 for the API when it is down,
        // and a 404 for any path that is not one the pages are known to ask for (which then fails the run below).
        await context.route(isApiOrData, (r) => {
          const path = new URL(r.request().url()).pathname;
          const body = state.answers[path];
          if (body !== undefined) return r.fulfill({ status: 200, contentType: "application/json", body });
          const down = state === STATES[1] && path.startsWith("/api/");
          return r.fulfill({ status: down ? 502 : 404, contentType: "text/plain", body: down ? "Bad gateway" : "Not found" });
        });
        // A reader who forced dark on a light system: the stored choice must win before first paint.
        await context.addInitScript(() => {
          try {
            localStorage.setItem("earnings-theme", "dark");
          } catch {
            /* blocked storage */
          }
          document.addEventListener("readystatechange", () => {
            window.__themeAtFirstState ??= document.documentElement.getAttribute("data-theme");
          });
        });
        const page = await context.newPage();
        const here = (message) => failures.push(`${state.name}, ${scheme} ${route}: ${message}`);
        page.on("console", (m) => {
          if (m.type() === "error" && !state.expected(m.location().url ?? origin)) here(`console error: ${m.text()}`);
        });
        page.on("pageerror", (e) => here(`page error: ${e.message}`));
        page.on("requestfailed", (r) => {
          if (!state.expected(r.url())) here(`request failed: ${r.url()}`);
        });
        page.on("response", (r) => {
          // The unknown route is served index.html with 200 by the preview server; nothing else may fail.
          if (r.status() >= 400 && !state.expected(r.url())) here(`HTTP ${r.status()}: ${r.url()}`);
        });
        await page.goto(origin + route, { waitUntil: "load" });
        await settle(page);
        const footer = await page.locator("footer").innerText();
        if (!state.footer.test(footer)) here(`the footer does not say ${state.footer} (${JSON.stringify(footer.slice(0, 120))})`);
        const h1 = await page.locator("h1").first().innerText();
        if (!h1) here("page has no h1");
        if (route === "/") await scrollThroughStory(page, here);
        const theme = await page.evaluate(() => ({ first: window.__themeAtFirstState, now: document.documentElement.getAttribute("data-theme") }));
        if (theme.first !== "dark" || theme.now !== "dark") here(`stored dark theme not applied before first paint (${JSON.stringify(theme)})`);
        await context.close();
      }
    }
  }
  await checkReservedHeights(browser, origin, 390, 800, failures);
  await checkReservedHeights(browser, origin, 1440, 900, failures);
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}

if (failures.length > 0) {
  console.error(`smoke: ${failures.length} problem(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`smoke: ${ROUTES.length} routes x 2 colour schemes x ${STATES.length} states (${STATES.map((x) => x.name).join(", ")}) load under the production CSP with no errors.`);
