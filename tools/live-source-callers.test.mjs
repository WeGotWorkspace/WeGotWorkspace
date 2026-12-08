import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Guard for live sources (#2586). Every ring listener goes through
 * `LIVE_SOURCES` (`useLiveSource` or `useLivePull` in `src/lib/live/`), so push
 * types, coalescing and cleanup live in one place. A file outside
 * `src/lib/live/` that calls `useJmapStateChange` itself fails. The allowlist
 * of direct callers is empty and must stay empty.
 */
const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "packages",
  "apps",
  "src",
);

/** Files that may call `useJmapStateChange` directly. Empty on purpose. */
const ALLOWED_DIRECT_CALLERS = [];

const CALL = /\buseJmapStateChange\s*[(<]/;

/** @param {string} dir @returns {string[]} */
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "node_modules" ? [] : sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.(test|spec)\.tsx?$/.test(entry.name))
      return [];
    return [path];
  });
}

test("no file outside lib/live calls useJmapStateChange", () => {
  const direct = sourceFiles(SRC)
    .map((file) => relative(SRC, file).split("\\").join("/"))
    .filter(
      (rel) =>
        !rel.startsWith("lib/live/") &&
        rel !== "lib/api/wgw/use-jmap-state-change.ts",
    )
    .filter((rel) => {
      const text = readFileSync(join(SRC, rel), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .join("\n");
      return CALL.test(text);
    })
    .filter((rel) => !ALLOWED_DIRECT_CALLERS.includes(rel));
  assert.deepEqual(
    direct,
    [],
    "Declare the source in src/lib/live/sources.ts and use useLiveSource or useLivePull.",
  );
});
