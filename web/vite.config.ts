import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const proxyTarget = process.env.TUHDOO_URL || "http://127.0.0.1:7420";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": proxyTarget,
      "/mcp": proxyTarget,
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
