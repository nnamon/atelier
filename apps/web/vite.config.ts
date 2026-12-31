import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The server reads the same file.
const server = `127.0.0.1:${loadEnv("", "../..", "ATELIER_").ATELIER_PORT || 4173}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    host: true,
    proxy: {
      "/api": `http://${server}`,
      "/blob": `http://${server}`,
      "/mcp": `http://${server}`,
      "/ws": {
        target: `ws://${server}`,
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
