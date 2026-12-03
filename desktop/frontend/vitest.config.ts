// Component tests (jsdom). Kept separate from vite.config.ts so the app build
// and the Tauri dev server never load it. Run with `npm test`.
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"], testTimeout: 15000 },
});
