// How fast the event field (about 7,000 dots on a canvas) draws and answers, on this machine and with the CPU slowed to
// phone class.
//
//   node scripts/perf-events.mjs            1x, 4x and 6x CPU slowdown
//   node scripts/perf-events.mjs 6          just 6x
//
// It builds the site with the /styleguide route (like `npm run shots`) into .perf-build, serves it with `vite preview`, opens
// the event field on /styleguide/charts at a 390px phone viewport and a 1440px desktop one, and reports, per slowdown and size:
//   draw          from the canvas being cleared to the frame after the last dot is filled (the first draw after load, and
//                 the redraw when a group is chosen)
//   pick          from a click on a dot to the readout showing it
//   scrub         the frame times (median and worst) while the pointer sweeps across the chart (an overlay moves, the
//                 canvas is not redrawn)
// Numbers are milliseconds on the machine that ran it; run it again after a change and compare.
import { chromium } from "@playwright/test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const slowdowns = process.argv[2] ? [Number(process.argv[2])] : [1, 4, 6];
process.env.VITE_STYLEGUIDE = "1";
await build({ root, logLevel: "warn", build: { outDir: ".perf-build", emptyOutDir: true } });
const server = await preview({ root, logLevel: "warn", build: { outDir: ".perf-build" }, preview: { port: 4175, strictPort: true, open: false } });
const origin = server.resolvedUrls?.local[0]?.replace(/\/$/, "") ?? "http://localhost:4175";
const browser = await chromium.launch();

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const ms = (v) => `${v.toFixed(1)} ms`;

try {
  for (const [label, viewport, touch] of [
    ["phone 390px", { width: 390, height: 844 }, true],
    ["desktop 1440px", { width: 1440, height: 900 }, false],
  ]) {
    for (const rate of slowdowns) {
      const context = await browser.newContext({ viewport, deviceScaleFactor: touch ? 2 : 1, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
      const page = await context.newPage();
      // Record when a draw starts (clearRect) and when its last dot is filled.
      await page.addInitScript(() => {
        window.__draws = [];
        const proto = CanvasRenderingContext2D.prototype;
        const clear = proto.clearRect;
        const fill = proto.fill;
        proto.clearRect = function (...args) {
          window.__draws.push({ start: performance.now(), fills: 0, last: 0 });
          return clear.apply(this, args);
        };
        proto.fill = function (...args) {
          const d = window.__draws[window.__draws.length - 1];
          if (d) {
            d.fills += 1;
            d.last = performance.now();
          }
          return fill.apply(this, args);
        };
      });
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate });
      await page.goto(`${origin}/styleguide/charts`, { waitUntil: "load" });
      const demo = page.locator('[data-demo="events"]');
      await demo.waitFor();
      await page.waitForFunction(() => window.__draws.some((d) => d.fills > 5000), null, { timeout: 60000 });
      await demo.scrollIntoViewIfNeeded();
      const frameAfter = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now())))));

      // The draw after load: the last one that painted every dot.
      await frameAfter();
      const first = await page.evaluate(() => {
        const d = window.__draws.filter((x) => x.fills > 5000).at(-1);
        return { fills: d.fills, queued: d.last - d.start, at: performance.now() - d.start };
      });

      // Choosing a group redraws the canvas.
      const before = await page.evaluate(() => window.__draws.length);
      await demo.getByRole("button", { name: "Tech", exact: true }).click();
      const doneAt = await frameAfter();
      const redraw = await page.evaluate((n) => window.__draws.slice(n).at(-1), before);

      // A click on a dot to the readout showing it.
      const svg = demo.locator("svg[role=group]");
      const box = await svg.boundingBox();
      const band = demo.locator("[role=status]").first();
      const x = box.x + box.width * 0.5;
      const y = box.y + box.height * 0.72;
      const t0 = Date.now();
      await page.mouse.click(x, y);
      await page.waitForFunction(() => !/^(Select a|Tap a)/.test(document.querySelector('[data-demo="events"] [role=status]')?.textContent ?? ""), null, { timeout: 10000 });
      const pick = Date.now() - t0;
      void band;

      // Frame times while the pointer sweeps across the chart.
      await page.evaluate(() => {
        window.__frames = [];
        let last = performance.now();
        const tick = () => {
          const now = performance.now();
          window.__frames.push(now - last);
          last = now;
          window.__raf = requestAnimationFrame(tick);
        };
        window.__raf = requestAnimationFrame(tick);
      });
      await page.mouse.move(box.x + 40, y);
      await page.mouse.down();
      for (let i = 0; i <= 60; i += 1) await page.mouse.move(box.x + 40 + (i / 60) * (box.width - 120), y + Math.sin(i / 4) * 40);
      await page.mouse.up();
      const frames = await page.evaluate(() => {
        cancelAnimationFrame(window.__raf);
        return window.__frames.slice(1);
      });
      console.log(
        `${label}, CPU ${rate}x  draw ${ms(first.at)} for ${first.fills} dots (${ms(first.queued)} to queue them)  redraw on a group ${ms(redraw.last - redraw.start)} to queue, ${ms(doneAt - redraw.start)} to the next frames  pick ${pick} ms  scrub frames: median ${ms(median(frames))}, worst ${ms(Math.max(...frames))} over ${frames.length}`,
      );
      await context.close();
    }
  }
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}
