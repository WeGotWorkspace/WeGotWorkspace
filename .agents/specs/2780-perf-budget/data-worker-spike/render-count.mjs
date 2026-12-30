#!/usr/bin/env node
/**
 * Data-worker spike (#2780), follow-up: how many React commits and component renders does a
 * cold load do, and which components re-render most? Same probe idea as tools/perf/probe.js
 * (stub DevTools hook, works on production React), plus a per-commit log.
 * Not timed: the fiber walk costs main-thread time. Window: navigation until ready + SETTLE_MS.
 * Usage: node render-count.mjs <outDir> <page>
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const { chromium } = createRequire(path.join(repo, "packages/apps/package.json"))("playwright");
const [outDir, pageKey] = process.argv.slice(2);
const BASE = process.env.BASE ?? "http://127.0.0.1:4192";
const API = process.env.API ?? "http://127.0.0.1:9083";
const SETTLE_MS = Number(process.env.SETTLE_MS ?? 10_000);
const seed = JSON.parse(readFileSync(path.join(repo, "apps/wegotworkspace/wgw-content/perf-seed.json"), "utf8"));
const { PAGES } = await import(path.join(repo, "tools/perf/pages.mjs"));
const page = PAGES.find((p) => p.key === pageKey);
mkdirSync(outDir, { recursive: true });

const PROBE = `(() => {
  const S = (window.__rc = { commits: [], byName: new Map(), mountsByName: new Map(), byType: new Map(), byOrigin: new Map() });
  const COMPONENT = new Set([0, 1, 11, 14, 15]);
  const prevByRoot = new WeakMap();
  const nameOf = (f) => { let t = f.type; if (t && (f.tag === 14 || f.tag === 11) && t.type) t = t.type; if (t && f.tag === 11 && t.render) t = t.render; return (t && (t.displayName || t.name)) || "?"; };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(),
    inject(r) { const id = this.renderers.size + 1; this.renderers.set(id, r); return id; },
    checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      const prev = prevByRoot.get(root) || new WeakSet();
      const next = new WeakSet();
      const stack = [[root.current, false, null]];
      let rendered = 0, mounted = 0, fibers = 0;
      const local = new Map();
      while (stack.length) {
        const [f, ancRendered, origin] = stack.pop(); next.add(f); fibers++;
        const isComp = COMPONENT.has(f.tag);
        const did = isComp && !prev.has(f) && (f.flags & 1) !== 0;
        let myOrigin = origin;
        if (did && !ancRendered && f.alternate !== null) {
          let ty = f.type; if (ty && (f.tag === 14 || f.tag === 11) && ty.type) ty = ty.type; if (ty && f.tag === 11 && ty.render) ty = ty.render;
          myOrigin = typeof ty === "function" ? ty : null;
          if (myOrigin) { const o = S.byOrigin.get(myOrigin) || { n: 0, renders: 0 }; o.n++; S.byOrigin.set(myOrigin, o); }
        }
        if (did && myOrigin && f.alternate !== null) S.byOrigin.get(myOrigin).renders++;
        const childAnc = isComp ? did : ancRendered;
        if (did) {
          rendered++; const n = nameOf(f);
          { let ty = f.type; if (ty && (f.tag === 14 || f.tag === 11) && ty.type) ty = ty.type; if (ty && f.tag === 11 && ty.render) ty = ty.render; if (typeof ty === "function") S.byType.set(ty, (S.byType.get(ty) || 0) + 1); }
          local.set(n, (local.get(n) || 0) + 1);
          S.byName.set(n, (S.byName.get(n) || 0) + 1);
          if (f.alternate === null) { mounted++; S.mountsByName.set(n, (S.mountsByName.get(n) || 0) + 1); }
        }
        if (f.sibling) stack.push([f.sibling, ancRendered, origin]); if (f.child) stack.push([f.child, childAnc, did ? myOrigin : origin]);
      }
      prevByRoot.set(root, next);
      S.commits.push({ t: Math.round(performance.now()), rendered, mounted, fibers, top: [...local.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6) });
    },
  };
})();`;

async function signIn() {
  const res = await fetch(`${API}/api/v1/auth/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "storybook-dev" }) });
  const cookie = (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith("wgw_refresh="));
  return { token: (await res.json()).access_token, refresh: cookie?.split(";")[0].slice("wgw_refresh=".length) ?? null };
}
const browser = await chromium.launch({ channel: "chromium" });
const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1400, height: 900 } });
const { token, refresh } = await signIn();
if (refresh) await context.addCookies([{ name: "wgw_refresh", value: refresh, domain: new URL(BASE).hostname, path: "/api/v1/auth", httpOnly: true, sameSite: "Strict" }]);
await context.addInitScript((t) => { localStorage.setItem("wgw.api.access_token", t); localStorage.setItem("wgw.api.session_kind", "member"); }, token);
await context.addInitScript(PROBE);
const tab = await context.newPage();
const t0 = Date.now();
await tab.goto(page.route(seed));
await tab.locator(page.ready).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 120_000 });
const readyMs = Date.now() - t0;
await tab.waitForTimeout(SETTLE_MS);
// Per click: renders and commits caused by 3 clicks after the load settled.
const CLICK = {
  contacts: (i) => tab.locator("button[data-list-item-id]").nth(2 + i * 2).click(),
  mail: (i) => tab.getByText(/Big (thread|message) \d+/).nth(i).click(),
  calendar: (i) => tab.getByRole("button", { name: /Perf / }).nth(i).click(),
  home: (i) => tab.getByRole("region", { name: /^Pick up where you left off$/ }).getByRole("link").nth(i).hover(),
}[pageKey];
let perClick = null;
if (CLICK) {
  const before = await tab.evaluate(() => ({ c: window.__rc.commits.length, r: window.__rc.commits.reduce((n, x) => n + x.rendered, 0) }));
  for (let i = 0; i < 3; i++) { await CLICK(i).catch(() => undefined); await tab.waitForTimeout(800); }
  const after = await tab.evaluate(() => ({ c: window.__rc.commits.length, r: window.__rc.commits.reduce((n, x) => n + x.rendered, 0) }));
  perClick = { commits: (after.c - before.c) / 3, renders: Math.round((after.r - before.r) / 3) };
}
await tab.evaluate(() => { window.__rcTop = [...window.__rc.byType.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).concat([...window.__rc.byOrigin.entries()].sort((a, b) => b[1].renders - a[1].renders).slice(0, 15).map(([f, o]) => [f, `origin ${o.n}x, ${o.renders} re-renders under it`])); });
const cdp = await context.newCDPSession(tab);
await cdp.send("Debugger.enable");
const scripts = new Map();
cdp.on("Debugger.scriptParsed", (e) => scripts.set(e.scriptId, e.url));
await cdp.send("Debugger.disable"); await cdp.send("Debugger.enable");
const topTypes = [];
for (let i = 0; i < 45; i++) {
  const { result } = await cdp.send("Runtime.evaluate", { expression: `window.__rcTop[${i}] && window.__rcTop[${i}][0]` });
  if (!result.objectId) break;
  const count = (await cdp.send("Runtime.evaluate", { expression: `window.__rcTop[${i}][1]`, returnByValue: true })).result.value;
  const props = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
  const loc = props.internalProperties?.find((p) => p.name === "[[FunctionLocation]]")?.value?.value;
  topTypes.push({ count, url: loc ? scripts.get(loc.scriptId) : null, line: loc?.lineNumber, column: loc?.columnNumber });
}
const r = await tab.evaluate(() => ({ commits: window.__rc.commits, byName: [...window.__rc.byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40), mounts: [...window.__rc.mountsByName.entries()].reduce((n, [, v]) => n + v, 0) }));
await browser.close();
// Source-map the component functions.
const { SourceMapConsumer } = createRequire(path.join(repo, "node_modules/.pnpm/source-map-js@1.2.2/node_modules/source-map-js/package.json"))("source-map-js");
const { existsSync } = await import("node:fs");
const maps = new Map();
for (const t of topTypes) {
  const m = t.url?.match(/\/assets\/([^/?#]+\.js)/);
  const f = m && path.join(process.env.DIST ?? path.join(repo, "packages/apps/dist"), "assets", `${m[1]}.map`);
  if (!f || !existsSync(f)) { t.where = t.url; continue; }
  if (!maps.has(f)) maps.set(f, new SourceMapConsumer(JSON.parse(readFileSync(f, "utf8"))));
  const c = maps.get(f);
  const o = c.originalPositionFor({ line: t.line + 1, column: t.column });
  const text = o.source ? c.sourceContentFor(o.source, true)?.split("\n").slice(Math.max(0, o.line - 3), o.line + 1).join(" ") ?? "" : "";
  const name = o.name ?? text.match(/function\s+([\w$]+)/)?.[1] ?? text.match(/(?:const|let|var)\s+([\w$]+)\s*=/)?.[1] ?? "?";
  t.where = `${(o.source ?? "").replace(/^(\.\.\/)+/, "").replace(/.*node_modules\/(\.pnpm\/[^/]+\/node_modules\/)?/, "npm:")}:${o.line} ${name}`;
}
const loadEnd = readyMs + SETTLE_MS;
const loadCommits = r.commits.filter((c) => c.t <= loadEnd);
const rendered = loadCommits.reduce((n, c) => n + c.rendered, 0);
const loadMounts = loadCommits.reduce((n, c) => n + c.mounted, 0);
const out = { page: pageKey, perClick, readyMs, commits: loadCommits.length, rendered, mounted: loadMounts, rerendered: rendered - loadMounts, commitsBeforeReady: r.commits.filter((c) => c.t <= readyMs).length, biggest: [...r.commits].sort((a, b) => b.rendered - a.rendered).slice(0, 8), byName: r.byName, topComponents: topTypes.map((t) => ({ count: t.count, where: t.where })), timeline: r.commits.map((c) => [c.t, c.rendered]) };
writeFileSync(path.join(outDir, `renders-${pageKey}${process.env.TAG ?? ""}.json`), JSON.stringify(out, null, 1));
console.log(`${pageKey}${process.env.TAG ?? ""}: per click ${JSON.stringify(perClick)}; ready ${readyMs}; commits ${out.commits} (${out.commitsBeforeReady} before ready); component renders ${rendered} = ${loadMounts} mounts + ${out.rerendered} re-renders`);
for (const t of topTypes.slice(30)) console.log(`  ORIGIN ${t.count}  ${t.where}`);
for (const t of topTypes.slice(0, 18)) console.log(`  ${String(t.count).padStart(5)}  ${t.where}`);
console.log("  biggest commits:", out.biggest.slice(0, 5).map((c) => `@${c.t}ms ${c.rendered} (${c.top.slice(0, 3).map(([n, k]) => `${n}×${k}`).join(" ")})`).join(" | "));
