import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vitest/config";
import { CSP } from "./csp.ts";

// Preload the two text faces (serif and sans, Latin subset) so text does not wait on a late font fetch.
// The mono face is used for short identifiers only and is not preloaded.
function preloadTextFonts(): Plugin {
  return {
    name: "preload-text-fonts",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {}).filter((f) =>
          /(source-serif-4|hanken-grotesk)-latin-[a-z]+-normal-.*\.woff2$/.test(f),
        );
        return files.sort().map((file) => ({
          tag: "link",
          attrs: { rel: "preload", as: "font", type: "font/woff2", crossorigin: "", href: `/${file}` },
          injectTo: "head" as const,
        }));
      },
    },
  };
}

// Theme script: a classic (non-module) script that runs before first paint. It is a second build entry so it
// is fingerprinted under /assets/ like everything else (no inline script, and no no-cache file on the
// critical path). In dev it is served from src/.
const THEME_ENTRY = "theme-init";
function themeInitScript(): Plugin {
  return {
    name: "theme-init-script",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const built = Object.keys(ctx.bundle ?? {}).find((f) => new RegExp(`^assets/${THEME_ENTRY}-.*\\.js$`).test(f));
        const src = ctx.bundle ? (built ? `/${built}` : null) : "/src/theme-init.js";
        if (!src) throw new Error("theme-init script was not emitted");
        return [{ tag: "script", attrs: { src }, injectTo: "head-prepend" as const }];
      },
    },
  };
}

// The commit shown in the footer: BUILD_COMMIT, else app/web/.build-commit (written by deploy/publish-web.sh,
// because the box has no git checkout), else git. Unknown is null and the footer omits it.
function buildCommit(): string | null {
  const fromEnv = process.env.BUILD_COMMIT?.trim();
  if (fromEnv) return fromEnv;
  if (existsSync(".build-commit")) return readFileSync(".build-commit", "utf8").trim() || null;
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
  } catch {
    return null;
  }
}

// /api goes to the FastAPI app on this machine. /data (the offline copy) is not served in dev or
// preview, which is how the offline fallback is tested (stop the API).
// API_TARGET points the proxy at another local API (a second instance on its own port, as the page screenshots use).
const apiProxy = { "/api": { target: process.env.API_TARGET ?? "http://127.0.0.1:8765", changeOrigin: false } };

export default defineConfig(({ command }) => ({
  base: "/",
  // The /styleguide route is built in dev and when VITE_STYLEGUIDE=1 (npm run shots); the production build drops it.
  define: {
    __STYLEGUIDE__: JSON.stringify(command === "serve" || process.env.VITE_STYLEGUIDE === "1"),
    __BUILD_COMMIT__: JSON.stringify(buildCommit()),
  },
  plugins: [react(), tailwindcss(), themeInitScript(), preloadTextFonts()],
  server: { port: 5173, strictPort: true, proxy: apiProxy },
  preview: { port: 4173, strictPort: true, proxy: apiProxy, headers: { "Content-Security-Policy": CSP } },
  build: {
    outDir: "dist",
    assetsDir: "assets",
    sourcemap: false,
    rollupOptions: { input: { main: "index.html", [THEME_ENTRY]: "src/theme-init.js" } },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    setupFiles: ["./src/test-setup.ts"],
    restoreMocks: true,
  },
}));
