import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /api goes to the FastAPI app on this machine. /data (the offline copy) is not served in dev:
// it 404s, which is how the offline fallback is tested (stop the API).
export default defineConfig({
  base: "/",
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:8765", changeOrigin: false } },
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:8765", changeOrigin: false } },
  },
  build: { outDir: "dist", assetsDir: "assets", sourcemap: false },
});
