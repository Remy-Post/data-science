import { defineConfig } from "vitest/config";

// Checks that read the built dist/ (run after `vite build`; see `npm run check`).
export default defineConfig({
  test: { environment: "node", include: ["tests/dist.spec.ts"] },
});
