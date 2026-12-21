// Web app manifest, served at /manifest.webmanifest. The PNG renditions in
// public/ are rasterized from the brand mark (public/icon.svg).
import type { APIRoute } from "astro";
import { SITE_DESCRIPTION } from "../lib/site";

const manifest = {
  name: "tuhdoo: local-first task tracker & MCP daemon",
  short_name: "tuhdoo",
  description: SITE_DESCRIPTION,
  start_url: "/",
  display: "minimal-ui",
  // Manifest colors cannot vary by color scheme; these are the light-theme
  // surface. Dark browser chrome is handled by the theme-color meta pair in
  // src/layouts/Base.astro.
  background_color: "#ffffff",
  theme_color: "#ffffff",
  icons: [
    { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
  ],
};

export const GET: APIRoute = () =>
  new Response(JSON.stringify(manifest), {
    headers: { "content-type": "application/manifest+json" },
  });
