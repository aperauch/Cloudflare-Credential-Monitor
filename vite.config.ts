import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), cloudflare()],
  define: {
    // Fixture code is compiled out of production builds unless VITE_FIXTURES=1 (spec 13.3).
    __FIXTURES__: JSON.stringify(
      mode !== "production" || process.env["VITE_FIXTURES"] === "1",
    ),
  },
}));
