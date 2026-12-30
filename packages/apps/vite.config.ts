import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { VitePWA } from "vite-plugin-pwa";
import path from "node:path";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { wgwApiViteProxy } from "./scripts/wgw-proxy-target";
import { resolveWgwBuildVersion } from "./scripts/wgw-build-version";
import { shellPrecachePlugin } from "./scripts/sw-shell-entries";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** SPIKE (#2780): WGW_REACT_COMPILER=1 compiles src with the React Compiler; WGW_RC_LOG=<file> logs its events (JSONL). */
const reactCompilerPlugins =
  process.env.WGW_REACT_COMPILER === "1"
    ? [
        [
          "babel-plugin-react-compiler",
          {
            panicThreshold: "none",
            logger: process.env.WGW_RC_LOG
              ? {
                  logEvent(filename: string | null, event: Record<string, unknown>) {
                    const detail = event.detail as Record<string, unknown> | undefined;
                    appendFileSync(
                      process.env.WGW_RC_LOG as string,
                      JSON.stringify({
                        file: filename ? path.relative(__dirname, filename) : null,
                        kind: event.kind,
                        fnName: event.fnName ?? null,
                        reason: event.reason ?? detail?.reason ?? detail?.description ?? null,
                        category: detail?.category ?? null,
                        memoSlots: event.memoSlots ?? null,
                      }) + "\n",
                    );
                  },
                }
              : undefined,
          },
        ],
      ]
    : [];
const wgwMonorepoRoot = path.join(__dirname, "..", "..");

const DEFAULT_DEV_PORT = 5173;
const DEFAULT_PREVIEW_PORT = 4173;

function resolveWgwVitePort(raw: string | undefined, defaultPort: number, envVar: string): number {
  if (raw === undefined || raw.trim() === "") {
    return defaultPort;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    console.warn(`[vite] Ignoring invalid ${envVar}=${JSON.stringify(raw)}; using ${defaultPort}`);
    return defaultPort;
  }
  return parsed;
}

export default defineConfig(({ command, mode }) => {
  const wgwApiProxy = wgwApiViteProxy(mode);
  const wgwEnv = loadEnv(mode, wgwMonorepoRoot, "WGW_");
  // A production app build drops every mock factory gated on `mocksInBuild`
  // (#1628). Storybook overrides this in `.storybook/main.ts`. Building with
  // VITE_WGW_USE_LIVE_API=0 keeps the mocks, as before.
  const viteEnv = loadEnv(mode, wgwMonorepoRoot, "VITE_");
  const mockApiRequested = /^(0|false|no|off)$/i.test(viteEnv.VITE_WGW_USE_LIVE_API?.trim() ?? "");
  const mocksInBuild = !(command === "build" && mode === "production" && !mockApiRequested);
  const devPort = resolveWgwVitePort(
    wgwEnv.WGW_VITE_DEV_PORT,
    DEFAULT_DEV_PORT,
    "WGW_VITE_DEV_PORT",
  );
  const previewPort = resolveWgwVitePort(
    wgwEnv.WGW_VITE_PREVIEW_PORT,
    DEFAULT_PREVIEW_PORT,
    "WGW_VITE_PREVIEW_PORT",
  );

  // Shell first (#3275): the worker installs only what the shell needs; the
  // set is read from this build, see `scripts/sw-shell-entries.ts`.
  const shellPrecache = shellPrecachePlugin();

  return {
    // Absolute base so SPA deep links (e.g. /contacts/all/:id) resolve /assets/* correctly on refresh.
    base: "/",
    envDir: wgwMonorepoRoot,
    define: {
      __WGW_MOCKS__: JSON.stringify(mocksInBuild),
      // Named in Copy diagnostics (#2204), so a bug report says which build failed.
      __WGW_BUILD_VERSION__: JSON.stringify(resolveWgwBuildVersion(wgwMonorepoRoot)),
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "src"),
      },
    },
    plugins: [
      react({
        babel: {
          plugins: reactCompilerPlugins as never,
          parserOpts: reactCompilerPlugins.length ? { plugins: [["decorators", { version: "2023-11" }], "decoratorAutoAccessors"] as never } : undefined,
        },
      }),
      tailwindcss(),
      tsconfigPaths(),
      shellPrecache.plugin,
      VitePWA({
        // Custom SW so push/notificationclick can run; generateSW cannot host those handlers.
        strategies: "injectManifest",
        srcDir: "src",
        filename: "sw.ts",
        // Keep updates passive to avoid cross-tab reload/remount loops when two docs tabs are open.
        registerType: "prompt",
        injectRegister: false,
        // Localhost is a secure origin: enable the injectManifest SW so VAPID
        // push works on `pnpm dev`. type: "module" is required for the TS SW.
        // navigateFallback stays unset so the dev precache is empty.
        devOptions: { enabled: true, type: "module" },
        injectManifest: {
          // No webmanifest. The document requests `/manifests/{app}.webmanifest?v=`,
          // so an unversioned precache entry would never match.
          globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2,mp3}"],
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          // Flags the shell entries (`shell: true`): installed first, the rest
          // fetched later by the worker's paced background fill.
          manifestTransforms: [shellPrecache.transform],
        },
        manifest: false,
      }),
    ],
    optimizeDeps: {
      // The dep scan misses these: `virtual:pwa-register` (a dynamic import in
      // sw-update-register.ts) pulls in workbox-window, and the dev service worker (src/sw.ts)
      // is not a scan entry. Found on first load, they make Vite reload the page
      // twice, which drops whatever the user (or an e2e test) was typing.
      include: ["workbox-window", "workbox-core", "workbox-precaching", "workbox-routing"],
    },
    server: {
      // Bind all interfaces so both http://127.0.0.1 and http://localhost work (Node may otherwise listen on ::1 only).
      host: true,
      port: devPort,
      strictPort: true,
      proxy: wgwApiProxy,
    },
    preview: {
      port: previewPort,
      strictPort: true,
      proxy: wgwApiProxy,
    },
    build: {
      outDir: "dist",
      sourcemap: process.env.WGW_SOURCEMAP === "1" ? "hidden" : false,
      emptyOutDir: true,
      rollupOptions: {
        // Demo modules only build data; once their factories are gated off
        // (`mocksInBuild`), nothing should keep them alive for their top-level code.
        treeshake: {
          moduleSideEffects: (id) => !id.includes("/src/lib/api/mock/"),
        },
        output: {
          manualChunks(id) {
            if (id.includes("scroll-timeline-polyfill")) {
              return "scroll-timeline";
            }
          },
        },
      },
    },
    // The interop worker (sheets import/export) loads its parsers with dynamic
    // imports; code-splitting needs ES output, the default IIFE cannot split.
    worker: { format: "es" },
    publicDir: "public",
  };
});
