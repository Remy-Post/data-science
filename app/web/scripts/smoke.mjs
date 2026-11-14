// Smoke test of the production build under the production Content-Security-Policy.
//
//   npm run build && npm run smoke
//
// Serves dist/ with `vite preview` (which sends the exact CSP from csp.ts), loads every route in Chromium and
// fails on any console error, page error, failed request, CSP violation or HTTP error, and when the
// theme choice stored before load is not applied before first paint. Requests to /api/v1 and /data/v1 may fail
// (no API runs here: that is the offline path); nothing else may.
import { chromium } from "@playwright/test";
import { existsSync } from "node:fs";
import { preview } from "vite";

if (!existsSync("dist/index.html")) {
  console.error("smoke: dist/ is missing; run `npm run build` first.");
  process.exit(2);
}

const ROUTES = ["/", "/live", "/health", "/runs", "/company/NVDA", "/no/such/page"];
const server = await preview({ root: process.cwd(), logLevel: "error", preview: { port: 4176, strictPort: true, open: false } });
const origin = "http://localhost:4176";
const browser = await chromium.launch();
const failures = [];

// The footer reads /api/v1/meta on every route. `vite preview` never finishes its 404 for a proxied API that is
// not running, so "network idle" cannot be used: wait for the footer to say where its data came from instead.
async function settle(page) {
  await page.waitForFunction(() => /Live data|Offline copy|Last live data|No data source can be reached/.test(document.querySelector("footer")?.textContent ?? ""), null, { timeout: 15000 });
}

const expected = (url) => /\/(api|data)\/v1\//.test(url);

try {
  for (const scheme of ["light", "dark"]) {
    for (const route of ROUTES) {
      const context = await browser.newContext({ colorScheme: scheme, viewport: { width: 390, height: 800 } });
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
      const here = (message) => failures.push(`${scheme} ${route}: ${message}`);
      page.on("console", (m) => {
        if (m.type() === "error" && !expected(m.location().url ?? "")) here(`console error: ${m.text()}`);
      });
      page.on("pageerror", (e) => here(`page error: ${e.message}`));
      page.on("requestfailed", (r) => {
        if (!expected(r.url())) here(`request failed: ${r.url()}`);
      });
      page.on("response", (r) => {
        // The unknown route is served index.html with 200 by the preview server; nothing else may fail.
        if (r.status() >= 400 && !expected(r.url())) here(`HTTP ${r.status()}: ${r.url()}`);
      });
      await page.goto(origin + route, { waitUntil: "load" });
      await settle(page);
      const h1 = await page.locator("h1").first().innerText();
      if (!h1) here("page has no h1");
      const theme = await page.evaluate(() => ({ first: window.__themeAtFirstState, now: document.documentElement.getAttribute("data-theme") }));
      if (theme.first !== "dark" || theme.now !== "dark") here(`stored dark theme not applied before first paint (${JSON.stringify(theme)})`);
      await context.close();
    }
  }
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}

if (failures.length > 0) {
  console.error(`smoke: ${failures.length} problem(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`smoke: ${ROUTES.length} routes x 2 colour schemes load under the production CSP with no errors.`);
