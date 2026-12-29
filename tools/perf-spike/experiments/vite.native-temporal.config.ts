// Experiment B build config: the normal app config plus one alias.
// Run from packages/apps:  npx vite build --config ../../tools/perf-spike/experiments/vite.native-temporal.config.ts --outDir <dir>
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig, type ConfigEnv, type UserConfig } from "vite";
import base from "../../../packages/apps/vite.config";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(async (env: ConfigEnv) => {
  const resolved = (typeof base === "function" ? await base(env) : base) as UserConfig;
  return mergeConfig(resolved, {
    root: path.resolve(here, "../../../packages/apps"),
    resolve: { alias: [{ find: /^@js-temporal\/polyfill$/, replacement: path.join(here, "temporal-native-shim.ts") }] },
  });
});
