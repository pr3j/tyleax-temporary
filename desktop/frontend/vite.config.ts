import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],

  // Tauri expects a fixed, predictable dev server port.
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Don't reload the frontend for changes under the Python core or the
      // Rust bridge - both are watched/rebuilt by their own toolchains.
      ignored: ["**/src-tauri/**", "**/core/**", "**/data/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    // Tauri v2's webviews (WebView2, modern WKWebView, webkit2gtk) are all
    // comfortably evergreen - no legacy target needed here.
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
