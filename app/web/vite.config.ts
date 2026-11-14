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

// /api goes to the FastAPI app on this machine. /data (the offline copy) is not served in dev or
// preview, which is how the offline fallback is tested (stop the API).
const apiProxy = { "/api": { target: "http://127.0.0.1:8765", changeOrigin: false } };

export default defineConfig(({ command }) => ({
  base: "/",
  // The /styleguide route is built in dev and when VITE_STYLEGUIDE=1 (npm run shots); the production build drops it.
  define: { __STYLEGUIDE__: JSON.stringify(command === "serve" || process.env.VITE_STYLEGUIDE === "1") },
  plugins: [react(), tailwindcss(), preloadTextFonts()],
  server: { port: 5173, strictPort: true, proxy: apiProxy },
  preview: { port: 4173, strictPort: true, proxy: apiProxy, headers: { "Content-Security-Policy": CSP } },
  build: { outDir: "dist", assetsDir: "assets", sourcemap: false },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    setupFiles: ["./src/test-setup.ts"],
    restoreMocks: true,
  },
}));
