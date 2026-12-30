// Spike only: CDP CPU profile with self time attributed to original sources through the
// sourcemap build (same method as tools/perf-spike/profile.spec.ts on perf/remeasure-3263).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { SourceMapConsumer } = require(path.resolve("/Users/woutervroege/Sites/sabre-installer/.claude/worktrees/awesome-sinoussi-a414cc/node_modules/.pnpm/source-map@0.6.1/node_modules/source-map"));
const DIST = process.env.SPIKE_DIST ?? "/tmp/dist-nomin";
const consumers = new Map();

function original(url, line, col) {
  const file = url.split("/assets/")[1];
  if (!file) return url.includes("://") ? "(other)" : url || "(native)";
  let c = consumers.get(file);
  if (c === undefined) {
    try {
      c = new SourceMapConsumer(JSON.parse(fs.readFileSync(path.join(DIST, "assets", file + ".map"), "utf8")));
    } catch {
      c = null;
    }
    consumers.set(file, c);
  }
  if (!c) return file;
  const pos = c.originalPositionFor({ line: line + 1, column: col });
  const src = (pos.source ?? file).replace(/^(\.\.\/)+/, "");
  const nm = src.lastIndexOf("node_modules/");
  if (nm >= 0) {
    const rest = src.slice(nm + 13);
    return "npm:" + rest.split("/").slice(0, rest.startsWith("@") ? 2 : 1).join("/");
  }
  return src.replace(/^.*?src\//, "");
}

export async function startProfile(cdp) {
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 250 });
  await cdp.send("Profiler.start");
}

/** Stops the profiler; returns ms of self time by source (package or app file) and by function. */
export async function stopProfile(cdp, top = 25) {
  const { profile } = await cdp.send("Profiler.stop");
  if (process.env.SPIKE_RAW) fs.writeFileSync(`${process.env.SPIKE_RAW}-${Date.now()}.cpuprofile`, JSON.stringify(profile));
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const bySource = new Map();
  const byFn = new Map();
  let busy = 0;
  profile.samples.forEach((id, i) => {
    const f = byId.get(id).callFrame;
    const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
    if (f.functionName === "(idle)") return;
    busy += dt;
    const src = ["(program)", "(garbage collector)"].includes(f.functionName) ? f.functionName : f.url ? original(f.url, f.lineNumber, f.columnNumber) : "(native)";
    bySource.set(src, (bySource.get(src) ?? 0) + dt);
    const key = `${f.functionName || "(anon)"} @ ${src}`;
    byFn.set(key, (byFn.get(key) ?? 0) + dt);
  });
  const sorted = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => [k, Math.round(v)]);
  return { busyMs: Math.round(busy), bySource: sorted(bySource), byFunction: sorted(byFn) };
}
