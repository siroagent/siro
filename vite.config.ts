import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [cloudflare()],
  environments: {
    client: {
      build: {
        rollupOptions: {
          // "b" gives every file a new address: on 30 Dec 2026 some browsers cached a 404 for the old ones.
          output: { entryFileNames: "assets/b/[name]-[hash].js", chunkFileNames: "assets/b/[name]-[hash].js", assetFileNames: "assets/b/[name]-[hash][extname]" },
          input: {
            main: "index.html",
            ask: "ask.html",
            budget: "budget.html",
            tools: "tools.html",
            activity: "activity.html",
            docs: "docs.html",
            shipped: "shipped.html",
            siro: "siro.html",
            guideMemoria: "guide-memoria.html",
            guideLeeway: "guide-leeway.html",
            privacy: "privacy.html",
            sell: "sell.html",
            start: "start.html",
            signals: "signals.html",
            rewards: "rewards.html",
            notFound: "404.html",
          },
        },
      },
    },
  },
});
