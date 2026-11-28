import { mkdirSync, writeFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const root = new URL(".", import.meta.url).pathname;

/** POST /__save?name=x writes results/spike-12/x.json (the bench page saves its own results). */
const save: Plugin = {
  name: "spike12-save",
  configureServer(server) {
    server.middlewares.use("/__save", (req, res) => {
      const name = new URL(req.url ?? "", "http://x").searchParams.get("name")?.replace(/[^\w.-]/g, "") || "pane";
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        mkdirSync(`${root}../results/spike-12`, { recursive: true });
        writeFileSync(`${root}../results/spike-12/${name}.json`, `${JSON.stringify(JSON.parse(body), null, 1)}\n`);
        res.end("ok");
      });
    });
  },
};

// Spike 12 bench page. COOP/COEP make the page cross-origin isolated (for
// measureUserAgentSpecificMemory, which the pane's Chromium does not offer after all).
export default defineConfig({
  root,
  plugins: [save],
  server: {
    headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
    fs: { allow: [new URL("..", import.meta.url).pathname] },
  },
  worker: { format: "es" },
});
