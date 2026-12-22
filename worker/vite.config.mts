import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  // pnpm dev は今までどおり http://localhost:8787 で動かす
  server: { port: 8787 },
});
