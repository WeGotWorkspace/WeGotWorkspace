import assert from "node:assert/strict";
import test from "node:test";

import {
  BUNDLE_SIZE_RULE,
  compressedSizes,
  entryChunk,
  errorKey,
  evaluate,
  formatBaseline,
  margin,
  measureBundle,
  nextBaseline,
  parseBaseline,
  routeTableErrors,
  ROUTE_CHUNKS,
  stableForMeasure,
  staticImports,
  summaryMarkdown,
  TOLERANCE,
} from "./bundle-size-ratchet.mjs";

const reason = "seeded from CI";

function sizes(entries) {
  return new Map(
    entries.map(([key, gzip, brotli = gzip]) => [key, { gzip, brotli }]),
  );
}

function baseline(entries) {
  return Object.fromEntries(
    entries.map(([key, gzip, brotli = gzip]) => [
      key,
      { gzip, brotli, reason },
    ]),
  );
}

test("tolerance is 1% or 2 KiB, whichever is larger", () => {
  assert.deepEqual({ ...TOLERANCE }, { ratio: 0.01, minBytes: 2048 });
  assert.equal(margin(1000), 2048);
  assert.equal(margin(204_800), 2048);
  assert.equal(margin(626_583), 6266);
});

test("rule sentence names the margin and says a shrink is only a warning", () => {
  assert.match(BUNDLE_SIZE_RULE, /1% or 2 KiB/);
  assert.match(BUNDLE_SIZE_RULE, /shrink past that margin is only a warning/);
});

test("fails when a key grows past the margin", () => {
  const { errors } = evaluate(
    sizes([["entry", 700_000]]),
    baseline([["entry", 600_000]]),
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^entry: gzip grew from 600000 to 700000 bytes/);
  assert.match(errors[0], /raise the baseline by hand with a reason/);
});

test("tolerance edge: growth equal to the margin passes, one byte more fails", () => {
  const base = baseline([["route:docs", 400_000]]);
  assert.deepEqual(evaluate(sizes([["route:docs", 404_000]]), base).errors, []);
  assert.equal(
    evaluate(sizes([["route:docs", 404_001]]), base).errors.length,
    1,
  );
  const small = baseline([["route:settings", 1300]]);
  assert.deepEqual(
    evaluate(sizes([["route:settings", 1300 + 2048]]), small).errors,
    [],
  );
  assert.equal(
    evaluate(sizes([["route:settings", 1300 + 2049]]), small).errors.length,
    1,
  );
});

test("a shrink past the margin is a warning, never an error", () => {
  const { errors, warnings } = evaluate(
    sizes([["total", 2_000_000]]),
    baseline([["total", 2_800_000]]),
  );
  assert.deepEqual(errors, []);
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /^total: gzip shrank from 2800000 to 2000000 bytes/,
  );
  assert.match(warnings[0], /pnpm run bundle-size:update/);
  assert.deepEqual(
    evaluate(sizes([["total", 2_772_000]]), baseline([["total", 2_800_000]]))
      .warnings,
    [],
  );
});

test("brotli is recorded but not gated", () => {
  const { errors } = evaluate(
    sizes([["entry", 600_000, 900_000]]),
    baseline([["entry", 600_000, 500_000]]),
  );
  assert.deepEqual(errors, []);
});

test("fails on a measured key missing from the baseline and on a stale baseline key", () => {
  const { errors } = evaluate(
    sizes([["route:new", 10]]),
    baseline([["route:gone", 10]]),
  );
  assert.equal(errors.length, 2);
  assert.match(
    errors[0],
    /^route:gone: on the baseline but no longer measured/,
  );
  assert.match(errors[1], /^route:new: not on the baseline/);
});

test("fails on an empty reason", () => {
  const { errors } = evaluate(sizes([["entry", 10]]), {
    entry: { gzip: 10, brotli: 10, reason: " " },
  });
  assert.deepEqual(errors, ["entry: baseline reason is empty"]);
});

test("update only lowers: lowers both numbers, keeps the reason, drops stale keys", () => {
  const { baseline: next, errors } = nextBaseline(
    sizes([
      ["entry", 500_000, 400_000],
      ["total", 2_000_000, 1_800_000],
    ]),
    baseline([
      ["entry", 600_000, 450_000],
      ["route:gone", 5, 5],
      ["total", 2_000_000, 1_700_000],
    ]),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(next, {
    entry: { gzip: 500_000, brotli: 400_000, reason },
    total: { gzip: 2_000_000, brotli: 1_700_000, reason },
  });
});

test("update keeps a grown key, lowers a shrunk one and never adds a key", () => {
  const { baseline: next, errors } = nextBaseline(
    sizes([
      ["entry", 600_001],
      ["total", 1_000],
      ["route:new", 10],
    ]),
    baseline([
      ["entry", 600_000],
      ["total", 2_000],
    ]),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(Object.keys(next), ["entry", "total"]);
  assert.equal(next.entry.gzip, 600_000);
  assert.equal(next.total.gzip, 1_000);
});

test("baseline round-trips sorted and rejects malformed rows", () => {
  const text = formatBaseline({
    total: { gzip: 3, brotli: 2, reason },
    entry: { gzip: 1, brotli: 1, reason },
  });
  assert.deepEqual(Object.keys(JSON.parse(text)), ["entry", "total"]);
  assert.deepEqual(parseBaseline(text).total, { gzip: 3, brotli: 2, reason });
  assert.throws(
    () => parseBaseline('{"entry":{"gzip":"1","brotli":1,"reason":""}}'),
    /malformed/,
  );
  assert.throws(() => parseBaseline("[]"), /object of keys/);
});

test("finds static imports and re-exports, not dynamic imports", () => {
  const source =
    'import{a as b}from"./shared-abc.js";import"./side-1.js";export{c}from"./re-2.js";' +
    'const x=()=>import("./lazy-3.js");';
  assert.deepEqual([...staticImports(source)].sort(), [
    "re-2.js",
    "shared-abc.js",
    "side-1.js",
  ]);
});

test("reads the module script from index.html", () => {
  const html =
    '<script type="module" crossorigin src="/assets/index-AbCd1234.js"></script>';
  assert.equal(entryChunk(html), "index-AbCd1234.js");
  assert.throws(() => entryChunk("<html></html>"), /no module script/);
});

const html =
  '<script type="module" crossorigin src="/assets/index-aaaaaaaa.js"></script>';

function chunkMap(entries) {
  return new Map(entries.map(([name, source]) => [name, Buffer.from(source)]));
}

test("route size is its static closure minus the entry closure; total is every chunk", () => {
  const chunks = chunkMap([
    [
      "index-aaaaaaaa.js",
      'import"./react-bbbbbbbb.js";import("./docs-app-cccccccc.js");',
    ],
    ["react-bbbbbbbb.js", "export const react=1;".repeat(20)],
    [
      "docs-app-cccccccc.js",
      'import"./react-bbbbbbbb.js";import"./editor-dddddddd.js";',
    ],
    ["editor-dddddddd.js", "export const editor=2;".repeat(30)],
    ["worker-eeeeeeee.js", "self.onmessage=()=>{};"],
  ]);
  const { sizes: measured, errors } = measureBundle({
    html,
    chunks,
    routes: { docs: "docs-app" },
  });
  assert.deepEqual(errors, []);
  // Each chunk is measured as `stableForMeasure` leaves it.
  const gz = (name) =>
    compressedSizes(
      Buffer.from(stableForMeasure(chunks.get(name).toString("utf8"))),
    ).gzip;
  assert.equal(
    measured.get("entry").gzip,
    gz("index-aaaaaaaa.js") + gz("react-bbbbbbbb.js"),
  );
  assert.equal(
    measured.get("route:docs").gzip,
    gz("docs-app-cccccccc.js") + gz("editor-dddddddd.js"),
  );
  const all = [...chunks.keys()].reduce((sum, name) => sum + gz(name), 0);
  assert.equal(measured.get("total").gzip, all);
  assert.deepEqual([...measured.keys()], ["entry", "route:docs", "total"]);
});

test("a missing route chunk fails and names the route table", () => {
  const chunks = chunkMap([["index-aaaaaaaa.js", "export{};"]]);
  const { sizes: measured, errors } = measureBundle({
    html,
    chunks,
    routes: { calendar: "calendar-app" },
  });
  assert.equal(errors.length, 1);
  assert.match(
    errors[0],
    /^route:calendar: expected one chunk named calendar-app-<hash>\.js, found no chunk/,
  );
  assert.match(errors[0], /ROUTE_CHUNKS in tools\/bundle-size-ratchet\.mjs/);
  assert.match(errors[0], /wegotworkspace-routes\.tsx/);
  assert.equal(measured.has("route:calendar"), false);
});

test("a route prefix does not match a longer chunk name", () => {
  const chunks = chunkMap([
    ["index-aaaaaaaa.js", "export{};"],
    ["docs-app-toolbar-bbbbbbbb.js", "export{};"],
  ]);
  const { errors } = measureBundle({
    html,
    chunks,
    routes: { docs: "docs-app" },
  });
  assert.match(errors[0], /found no chunk/);
});

test("the route table covers the eleven app routes from the spec", () => {
  assert.deepEqual(Object.keys(ROUTE_CHUNKS).sort(), [
    "admin",
    "calendar",
    "contacts",
    "docs",
    "drive",
    "mail",
    "meet",
    "notes",
    "settings",
    "sheets",
    "tasks",
  ]);
});

test("summary lists every key with baseline, now and delta", () => {
  const text = summaryMarkdown(
    sizes([
      ["entry", 2048, 1024],
      ["route:new", 1024],
    ]),
    baseline([["entry", 1024]]),
    [],
  );
  assert.match(
    text,
    /\| `entry` \| 1\.0 KiB \| 2\.0 KiB \| \+1\.0 KiB \| 1\.0 KiB \|/,
  );
  assert.match(text, /\| `route:new` \| — \| 1\.0 KiB \| — \| 1\.0 KiB \|/);
  assert.match(text, /Passed\./);
});

const routesSource = `
const AdminApp = lazyRouteComponent(() => import("@/admin-core/src/admin-app"), "AdminApp");
const DocsApp = lazyRouteComponent(
  () => import("@/docs-core/src/docs-app"),
  "DocsApp",
);
const InstallerApp = lazyRouteComponent(() => import("@/installer-core/src/installer-app"), "X");
`;

test("route table matches the lazyRouteComponent targets", () => {
  const routes = { admin: "admin-app", docs: "docs-app" };
  assert.deepEqual(
    routeTableErrors(routesSource, routes, ["installer-app"]),
    [],
  );
});

test("a new lazy app missing from the route table fails and names the table", () => {
  const errors = routeTableErrors(routesSource, { admin: "admin-app" }, [
    "installer-app",
  ]);
  assert.equal(errors.length, 1);
  assert.match(
    errors[0],
    /^lazy route docs-app in .*wegotworkspace-routes\.tsx has no bundle-size key/,
  );
  assert.match(errors[0], /ROUTE_CHUNKS/);
});

test("a table entry that is no longer a lazy route fails", () => {
  const routes = { admin: "admin-app", docs: "docs-app", gone: "gone-app" };
  const errors = routeTableErrors(routesSource, routes, ["installer-app"]);
  assert.deepEqual(errors.map(errorKey), ["route:gone"]);
});

test("the real routes file matches the route table", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(
    new URL(
      "../packages/apps/src/wegotworkspace/src/wegotworkspace-routes.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.deepEqual(routeTableErrors(source), []);
});

test("error keys keep the colon inside route keys", () => {
  assert.equal(errorKey("route:docs: gzip grew"), "route:docs");
  assert.equal(errorKey("entry: gzip grew"), "entry");
});

test("the build label's commit is measured as a fixed one", () => {
  assert.equal(
    stableForMeasure('const v="0.1.133 (7fefc3d35)";'),
    'const v="0.1.133 (000000000)";',
  );
  assert.equal(
    stableForMeasure(
      'x="0.1.124-beta.3 (abc123def)",y="0.1.124-beta.3 (abc123def)"',
    ),
    'x="0.1.124-beta.3 (000000000)",y="0.1.124-beta.3 (000000000)"',
  );
  assert.equal(
    stableForMeasure(
      'import{a}from"./index-CV0lHsHv.js";m(["assets/meet-B_x-9aQ1.js","assets/meet-DJsvfahk.css"])',
    ),
    'import{a}from"./index-00000000.js";m(["assets/meet-00000000.js","assets/meet-00000000.css"])',
  );
  // Anything that is not the label or a hashed file name stays as it is.
  for (const source of [
    'f("(abc123def)")',
    '"1.2 (abc123def)"',
    '"0.1.133 (abc123de)"',
    '"0.1.133 (ABC123DEF)"',
  ]) {
    assert.equal(stableForMeasure(source), source);
  }
});

test("two builds that differ only in the commit measure the same", () => {
  const build = (commit, hash) => {
    const entry = `index-${hash}.js`;
    return measureBundle({
      html: `<script type="module" src="/assets/${entry}"></script>`,
      routes: { meet: "meet-app" },
      chunks: new Map([
        [
          entry,
          Buffer.from(
            `const label="0.1.133 (${commit})";export{label};`.repeat(20),
          ),
        ],
        [
          `meet-app-${hash.split("").reverse().join("")}.js`,
          Buffer.from(`import{label}from"./${entry}";`.repeat(20)),
        ],
      ]),
    }).sizes;
  };
  const main = build("7fefc3d35", "CV0lHsHv");
  assert.equal(main.has("route:meet"), true);
  assert.deepEqual(build("7f4a4cad6", "BBPjfJI_"), main);
});
