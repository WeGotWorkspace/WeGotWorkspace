#!/usr/bin/env node
/**
 * JS bundle-size ratchet for `packages/apps/dist` (#2781, spec 2780 "1. JS bundle").
 *
 * Run after `pnpm run build`. Keys:
 * - `entry`: the static import closure of the module script in `index.html`;
 * - `route:<app>`: the static closure of the app's lazy chunk minus the entry closure;
 * - `total`: every `.js` file in `dist/assets` (workers and parsers included).
 *
 * A key's size is the sum of its chunks, each compressed on its own: gzip level 9
 * (the gate) and brotli quality 11 (recorded next to it, not gated). The commit in the
 * inlined build label and the hashes in imported file names are measured as fixed values,
 * so the same code measures the same size on every commit (`stableForMeasure`).
 *
 * Baseline `tools/bundle-size-baseline.json`: `{ key: { gzip, brotli, reason } }`.
 * `check` fails when a key's gzip size grows more than 1% or 2 KiB (whichever is
 * larger) over its baseline. A shrink past that margin is only a warning (the job
 * summary and log say to run `update`), so a smaller bundle on main never bounces a PR
 * in the merge queue. It also fails when a measured key is not on the baseline, when a
 * baselined key is no longer measured, and when a route chunk from ROUTE_CHUNKS is
 * missing from the build. ROUTE_CHUNKS is also checked against the
 * `lazyRouteComponent` targets in `wegotworkspace-routes.tsx`, so a new lazy app
 * cannot ship without a key. `update` only lowers numbers and removes keys: it never
 * raises a number and never adds a key. Raising or adding is a hand edit with a
 * `reason`, and the baseline file needs code-owner review.
 */
import {
  appendFileSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const baselinePath = path.join(repoRoot, "tools/bundle-size-baseline.json");
const distRoot = path.join(repoRoot, "packages/apps/dist");
const routeTableSource =
  "packages/apps/src/wegotworkspace/src/wegotworkspace-routes.tsx";
const updateCommand = "pnpm run bundle-size:update";

/**
 * App name -> the file name Vite gives the lazy chunk (`<name>-<hash>.js`), from the
 * `lazyRouteComponent` targets in `wegotworkspace-routes.tsx`. Renaming one of those
 * modules renames its chunk: update this table in the same change.
 */
export const ROUTE_CHUNKS = Object.freeze({
  admin: "admin-app",
  calendar: "calendar-app",
  contacts: "contacts-app",
  docs: "docs-app",
  drive: "drive-app-with-docs",
  mail: "mail-app",
  meet: "wegotworkspace-meet-live-route",
  notes: "notes-app",
  settings: "settings-app",
  sheets: "sheets-app",
  tasks: "tasks-app",
});

/**
 * Lazy routes in `wegotworkspace-routes.tsx` that are not app routes and get no key:
 * the public RSVP page, the installer and the public share page. Their code still
 * counts in `total`.
 */
export const UNBUDGETED_ROUTE_MODULES = Object.freeze([
  "calendar-rsvp-page",
  "installer-app",
  "share-public-route",
]);

/**
 * Cross-check the route table against the `lazyRouteComponent` targets in the routes
 * source, so a new lazy app cannot ship without a key. Pure: pass the source in.
 * @param {string} source
 * @param {Record<string, string>} [routes]
 * @param {readonly string[]} [unbudgeted]
 */
export function routeTableErrors(
  source,
  routes = ROUTE_CHUNKS,
  unbudgeted = UNBUDGETED_ROUTE_MODULES,
) {
  const targets = new Set();
  for (const match of source.matchAll(
    /lazyRouteComponent\(\s*\(\)\s*=>\s*import\(\s*["']([^"']+)["']\s*\)/g,
  )) {
    targets.add(path.posix.basename(match[1]).replace(/\.[jt]sx?$/, ""));
  }
  const known = new Set([...Object.values(routes), ...unbudgeted]);
  const errors = [];
  for (const target of [...targets].sort()) {
    if (known.has(target)) continue;
    errors.push(
      `lazy route ${target} in ${routeTableSource} has no bundle-size key. ` +
        "Add it to ROUTE_CHUNKS (or UNBUDGETED_ROUTE_MODULES) in tools/bundle-size-ratchet.mjs.",
    );
  }
  for (const [app, prefix] of Object.entries(routes)) {
    if (targets.has(prefix)) continue;
    errors.push(
      `route:${app}: ${prefix} is not a lazyRouteComponent target in ${routeTableSource}. ` +
        "Update ROUTE_CHUNKS in tools/bundle-size-ratchet.mjs.",
    );
  }
  return errors;
}

export const TOLERANCE = Object.freeze({ ratio: 0.01, minBytes: 2048 });

export const BUNDLE_SIZE_RULE =
  "A change that grows the gzip size of the app entry, an app route or all app JS by more than 1% or 2 KiB (whichever is larger) over `tools/bundle-size-baseline.json` is a merge block. A shrink past that margin is only a warning; lower the baseline with `pnpm run bundle-size:update`.";

const docPaths = [".agents/POLICY.md", ".agents/skills/code-review/SKILL.md"];

/** Allowed growth or shrink, in bytes, around a baseline number. */
export function margin(baseline, tolerance = TOLERANCE) {
  return Math.max(Math.ceil(baseline * tolerance.ratio), tolerance.minBytes);
}

/** @param {Buffer} buffer */
export function compressedSizes(buffer) {
  return {
    gzip: gzipSync(buffer, { level: 9 }).length,
    brotli: brotliCompressSync(buffer, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).length,
  };
}

const staticImport =
  /(?:^|[;\s}])import\s*(?:[^"'()]*?from\s*)?["']\.\/([^"']+\.js)["']/g;

/** Relative `./x.js` static imports (and re-exports) in a minified chunk. */
export function staticImports(source) {
  const found = new Set();
  for (const match of source.matchAll(staticImport)) found.add(match[1]);
  for (const match of source.matchAll(
    /(?:^|[;\s}])export\s*[^"'()]*?from\s*["']\.\/([^"']+\.js)["']/g,
  )) {
    found.add(match[1]);
  }
  return found;
}

/** The module script `index.html` loads, as a file name inside `assets/`. */
export function entryChunk(html) {
  const match = html.match(
    /<script[^>]*type="module"[^>]*src="\/?assets\/([^"]+\.js)"/,
  );
  if (!match) throw new Error("index.html has no module script under /assets/");
  return match[1];
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * What a chunk would be if only its code counted. Two things in a chunk change with every
 * commit while the code stays the same, and each compresses a few dozen bytes differently:
 * - the build label `__WGW_BUILD_VERSION__` (`0.1.133 (7fefc3d35)`, see
 *   `packages/apps/scripts/wgw-build-version.ts`), inlined into the entry;
 * - the content hash in each file name a chunk imports (`index-CV0lHsHv.js`), which follows
 *   the entry's hash into every chunk that imports it.
 * Both are measured as fixed values, so the same code measures the same size on every commit.
 * @param {string} source
 */
export function stableForMeasure(source) {
  return source
    .replace(
      /(\d+\.\d+\.\d+[0-9A-Za-z.+-]* \()[0-9a-f]{9}(\))/g,
      "$1000000000$2",
    )
    .replace(/-[A-Za-z0-9_-]{8}(?=\.(?:js|css|wasm)\b)/g, "-00000000");
}

/**
 * Measure a build. Pure: pass the files in. The build label's commit and the file-name hashes are
 * measured as fixed values (`stableForMeasure`).
 * @param {{ html: string, chunks: Map<string, Buffer>, routes?: Record<string, string> }} input
 * @returns {{ sizes: Map<string, { gzip: number, brotli: number }>, errors: string[] }}
 */
export function measureBundle({ html, chunks, routes = ROUTE_CHUNKS }) {
  /** @type {Map<string, { gzip: number, brotli: number }>} */
  const perFile = new Map();
  /** @type {Map<string, Set<string>>} */
  const imports = new Map();
  for (const [name, buffer] of chunks) {
    const source = buffer.toString("utf8");
    perFile.set(name, compressedSizes(Buffer.from(stableForMeasure(source))));
    imports.set(name, staticImports(source));
  }

  const closure = (start) => {
    const seen = new Set();
    const stack = [start];
    while (stack.length > 0) {
      const file = stack.pop();
      if (seen.has(file) || !perFile.has(file)) continue;
      seen.add(file);
      for (const next of imports.get(file) ?? []) stack.push(next);
    }
    return seen;
  };
  const sum = (files) => {
    let gzip = 0;
    let brotli = 0;
    for (const file of files) {
      gzip += perFile.get(file).gzip;
      brotli += perFile.get(file).brotli;
    }
    return { gzip, brotli };
  };

  /** @type {string[]} */
  const errors = [];
  /** @type {Map<string, { gzip: number, brotli: number }>} */
  const sizes = new Map();
  const entry = entryChunk(html);
  if (!perFile.has(entry))
    throw new Error(
      `index.html loads assets/${entry}, which is not in the build`,
    );
  const entrySet = closure(entry);
  sizes.set("entry", sum(entrySet));

  const names = [...perFile.keys()];
  for (const [app, prefix] of Object.entries(routes)) {
    const pattern = new RegExp(
      `^${escapeRegExp(prefix)}-[A-Za-z0-9_-]{8}\\.js$`,
    );
    const matches = names.filter((name) => pattern.test(name));
    if (matches.length !== 1) {
      const found =
        matches.length === 0
          ? "no chunk"
          : `${matches.length} chunks (${matches.join(", ")})`;
      errors.push(
        `route:${app}: expected one chunk named ${prefix}-<hash>.js, found ${found}. ` +
          `Update ROUTE_CHUNKS in tools/bundle-size-ratchet.mjs to match the lazyRouteComponent targets in ${routeTableSource}.`,
      );
      continue;
    }
    const extra = [...closure(matches[0])].filter(
      (file) => !entrySet.has(file),
    );
    sizes.set(`route:${app}`, sum(extra));
  }
  sizes.set("total", sum(names));
  return { sizes, errors };
}

/** @param {string} dist */
export function measureDist(dist = distRoot) {
  const assets = path.join(dist, "assets");
  let files;
  try {
    files = readdirSync(assets).filter((name) => name.endsWith(".js"));
  } catch {
    throw new Error(
      `${path.relative(repoRoot, assets)} is missing; run pnpm run build first`,
    );
  }
  const chunks = new Map(
    files.map((name) => [name, readFileSync(path.join(assets, name))]),
  );
  const html = readFileSync(path.join(dist, "index.html"), "utf8");
  return measureBundle({ html, chunks });
}

/**
 * @param {string} text
 * @returns {Record<string, { gzip: number, brotli: number, reason: string }>}
 */
export function parseBaseline(text) {
  const data = JSON.parse(text);
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("bundle-size baseline must be an object of keys");
  }
  for (const [key, row] of Object.entries(data)) {
    if (
      !row ||
      !Number.isInteger(row.gzip) ||
      !Number.isInteger(row.brotli) ||
      typeof row.reason !== "string"
    ) {
      throw new Error(`malformed baseline row: ${key}`);
    }
  }
  return data;
}

/** @param {Record<string, { gzip: number, brotli: number, reason: string }>} baseline */
export function formatBaseline(baseline) {
  const sorted = Object.fromEntries(
    Object.keys(baseline)
      .sort()
      .map((key) => [
        key,
        {
          gzip: baseline[key].gzip,
          brotli: baseline[key].brotli,
          reason: baseline[key].reason,
        },
      ]),
  );
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KiB`;
const signed = (bytes) =>
  `${bytes > 0 ? "+" : bytes < 0 ? "-" : "±"}${kib(Math.abs(bytes))}`;

/**
 * Pure check of measured sizes against the baseline.
 * @param {Map<string, { gzip: number, brotli: number }>} measured
 * @param {Record<string, { gzip: number, brotli: number, reason: string }>} baseline
 * @param {{ tolerance?: { ratio: number, minBytes: number } }} [options]
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function evaluate(measured, baseline, { tolerance = TOLERANCE } = {}) {
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  for (const [key, row] of Object.entries(baseline)) {
    if (row.reason.trim() === "")
      errors.push(`${key}: baseline reason is empty`);
    const actual = measured.get(key);
    if (actual === undefined) {
      errors.push(
        `${key}: on the baseline but no longer measured; run ${updateCommand}`,
      );
      continue;
    }
    const allowed = margin(row.gzip, tolerance);
    const delta = actual.gzip - row.gzip;
    if (delta > allowed) {
      errors.push(
        `${key}: gzip grew from ${row.gzip} to ${actual.gzip} bytes (${signed(delta)}, margin ${kib(allowed)}). ` +
          "Make it smaller, or raise the baseline by hand with a reason (code-owner review).",
      );
    } else if (-delta > allowed) {
      warnings.push(
        `${key}: gzip shrank from ${row.gzip} to ${actual.gzip} bytes (${signed(delta)}, margin ${kib(allowed)}); run ${updateCommand}`,
      );
    }
  }
  for (const [key, actual] of measured) {
    if (Object.hasOwn(baseline, key)) continue;
    errors.push(
      `${key}: not on the baseline (gzip ${actual.gzip}, brotli ${actual.brotli}); add it to tools/bundle-size-baseline.json by hand with a reason`,
    );
  }
  return { errors, warnings };
}

/**
 * Pure update: lowers numbers and removes keys; never raises a number and never adds a key.
 * @param {Map<string, { gzip: number, brotli: number }>} measured
 * @param {Record<string, { gzip: number, brotli: number, reason: string }>} baseline
 */
export function nextBaseline(measured, baseline) {
  /** @type {Record<string, { gzip: number, brotli: number, reason: string }>} */
  const next = {};
  /** @type {string[]} */
  const errors = [];
  for (const [key, row] of Object.entries(baseline)) {
    const actual = measured.get(key);
    if (actual === undefined) continue;
    next[key] = {
      gzip: Math.min(row.gzip, actual.gzip),
      brotli: Math.min(row.brotli, actual.brotli),
      reason: row.reason,
    };
  }
  return { baseline: next, errors };
}

/**
 * Markdown table for `$GITHUB_STEP_SUMMARY`: every key, baseline, now, delta.
 * @param {Map<string, { gzip: number, brotli: number }>} measured
 * @param {Record<string, { gzip: number, brotli: number, reason: string }>} baseline
 * @param {string[]} errors
 * @param {string[]} [warnings]
 */
export function summaryMarkdown(measured, baseline, errors, warnings = []) {
  const keys = [
    ...new Set([...Object.keys(baseline), ...measured.keys()]),
  ].sort();
  const lines = [
    "## JS bundle size (gzip level 9)",
    "",
    errors.length === 0
      ? "Passed."
      : `Failed (${errors.length}): see the job log.`,
    "",
    ...(warnings.length === 0
      ? []
      : [
          `Warnings (${warnings.length}, not a failure):`,
          "",
          ...warnings.map((warning) => `- ${warning}`),
          "",
        ]),
    "| Key | Baseline | Now | Delta | Brotli now |",
    "|---|---:|---:|---:|---:|",
  ];
  for (const key of keys) {
    const row = baseline[key];
    const actual = measured.get(key);
    const base = row ? kib(row.gzip) : "—";
    const now = actual ? kib(actual.gzip) : "—";
    const delta = row && actual ? signed(actual.gzip - row.gzip) : "—";
    const brotli = actual ? kib(actual.brotli) : "—";
    lines.push(`| \`${key}\` | ${base} | ${now} | ${delta} | ${brotli} |`);
  }
  return `${lines.join("\n")}\n\n`;
}

function readBaseline() {
  return parseBaseline(readFileSync(baselinePath, "utf8"));
}

function fail(title, errors, hint) {
  console.error(`${title} (${errors.length}):\n`);
  for (const error of errors) console.error(`  - ${error}`);
  if (hint) console.error(`\n${hint}`);
  process.exit(1);
}

/** Messages start with `<key>: `; keys contain `:` but never `: `. */
export function errorKey(error) {
  return error.slice(0, error.indexOf(": "));
}

function check() {
  const { sizes, errors: buildErrors } = measureDist();
  const baseline = readBaseline();
  const tableErrors = routeTableErrors(
    readFileSync(path.join(repoRoot, routeTableSource), "utf8"),
  );
  // A missing route chunk is already reported with the table to fix; do not also
  // tell people to run update for that key.
  const brokenKeys = new Set(buildErrors.map(errorKey));
  const evaluated = evaluate(sizes, baseline);
  const ratchetErrors = evaluated.errors.filter(
    (error) => !brokenKeys.has(errorKey(error)),
  );
  const warnings = evaluated.warnings.filter(
    (warning) => !brokenKeys.has(errorKey(warning)),
  );
  const errors = [...tableErrors, ...buildErrors, ...ratchetErrors];
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      summaryMarkdown(sizes, baseline, errors, warnings),
    );
  }
  for (const [key, { gzip, brotli }] of [...sizes].sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    console.log(
      `${key.padEnd(16)} gzip ${String(gzip).padStart(9)}  brotli ${String(brotli).padStart(9)}`,
    );
  }
  for (const warning of warnings) console.warn(`warning: ${warning}`);
  if (errors.length > 0) {
    fail(
      "Bundle-size ratchet failed",
      errors,
      `Lower the baseline with ${updateCommand}. Raising tools/bundle-size-baseline.json needs a reason and code-owner review.`,
    );
  }
  console.log(`Bundle-size ratchet passed (${sizes.size} keys).`);
}

function update() {
  const { sizes, errors: buildErrors } = measureDist();
  if (buildErrors.length > 0) fail("Bundle-size update stopped", buildErrors);
  const { baseline, errors } = nextBaseline(sizes, readBaseline());
  if (errors.length > 0) fail("Bundle-size update stopped", errors);
  writeFileSync(baselinePath, formatBaseline(baseline));
  console.log(
    `Bundle-size baseline updated (${Object.keys(baseline).length} keys).`,
  );
}

function checkDocs() {
  const missing = docPaths.filter(
    (rel) =>
      !readFileSync(path.join(repoRoot, rel), "utf8").includes(
        BUNDLE_SIZE_RULE,
      ),
  );
  if (missing.length > 0)
    fail("Bundle-size rule sentence missing from", missing);
  console.log(`Bundle-size rule sentence present in ${docPaths.length} docs.`);
}

function main() {
  const [command] = process.argv.slice(2).filter((arg) => arg !== "--");
  if (command === "check") return check();
  if (command === "update") return update();
  if (command === "check-docs") return checkDocs();
  console.error("usage: bundle-size-ratchet.mjs check | update | check-docs");
  process.exit(2);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
