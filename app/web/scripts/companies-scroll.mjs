// Every company page, at phone width, must not scroll sideways.
//
//   API_TARGET=http://127.0.0.1:8795 npm run build && API_TARGET=http://127.0.0.1:8795 npm run companies
//
// Asks the API for the company list, serves dist/ with `vite preview` (which proxies /api to API_TARGET) and loads /company/{ticker} for
// every company at 320 and 390 px. It fails (exit 1) when a page is wider than its screen, or when any element sticks out of it outside a
// table's own scroller, or when the page never finishes loading. One company's odd data (a long reason text, a missing value) must not
// be able to break the layout without this noticing.
import { chromium } from "@playwright/test";
import { existsSync } from "node:fs";
import { preview } from "vite";

if (!existsSync("dist/index.html")) {
  console.error("companies: dist/ is missing; run `npm run build` first.");
  process.exit(2);
}
const target = process.env.API_TARGET ?? "http://127.0.0.1:8765";
const list = await fetch(`${target}/api/v1/companies`).then((r) => r.json());
const tickers = list.companies.map((c) => c.ticker);
const WIDTHS = [320, 390];
const PORT = Number(process.env.COMPANIES_PORT ?? 4191);

const server = await preview({ root: process.cwd(), logLevel: "error", preview: { port: PORT, strictPort: true, open: false } });
const browser = await chromium.launch();
const failures = [];
try {
  for (const width of WIDTHS) {
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await context.newPage();
    for (const ticker of tickers) {
      await page.goto(`http://localhost:${PORT}/company/${ticker}`, { waitUntil: "load" });
      try {
        // The navigation under the page is drawn only once the company has loaded.
        await page.waitForSelector('nav[aria-label="Other companies"]', { timeout: 20000 });
      } catch {
        failures.push(`${ticker} at ${width}px: the page did not finish loading`);
        continue;
      }
      await page.evaluate(() => document.fonts.ready);
      const problem = await page.evaluate(() => {
        const vw = window.innerWidth;
        if (document.documentElement.scrollWidth > vw) return `scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`;
        for (const el of document.querySelectorAll("main *")) {
          if (el.closest(".table-scroll, #__react_svg_text_measurement_id")) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.right > vw + 1) return `${el.tagName.toLowerCase()} sticks out (right edge ${Math.round(r.right)} > ${vw}): ${(el.textContent ?? "").slice(0, 40)}`;
        }
        return null;
      });
      if (problem) failures.push(`${ticker} at ${width}px: ${problem}`);
    }
    await context.close();
  }
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}
if (failures.length > 0) {
  console.error(`companies: ${failures.length} problem(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`companies: ${tickers.length} company pages at ${WIDTHS.join(" and ")} px do not scroll sideways.`);
