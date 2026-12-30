import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Samples of the tests.
  assetsInclude: ["**/*.m4v", "**/*.at3", "**/*.f32"],
  // The engine's content policy allows no inline files but images.
  build: { assetsInlineLimit: 0 },
  server: {
    host: "127.0.0.1",
    port: 1440,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:19510",
        changeOrigin: true,
        // The engine answers its own page only.
        headers: { origin: "http://127.0.0.1:19510" },
      },
    },
  },
});
