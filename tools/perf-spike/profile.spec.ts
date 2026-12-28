// Perf spike: CPU profile (CDP Profiler) of one load or interaction, with self time
// attributed to original source files through the sourcemap build.
// Env: SPIKE_BASE (a preview of the sourcemap build), SPIKE_PROFILE=<name>, SPIKE_OUT.
import { test, type Page } from "@playwright/test";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { openUser, OWNER } from "../../packages/apps/e2e/helpers/live-matrix";

const require = createRequire(import.meta.url);
const BASE = process.env.SPIKE_BASE ?? "http://127.0.0.1:4175";
const DIST = process.env.SPIKE_DIST ?? "/tmp/dist-sm";
const OUT = process.env.SPIKE_OUT ?? "/tmp/perf-spike";
const CHANNEL = process.env.SPIKE_CHANNEL ?? "chat-spike-general-yceeyz";

type Case = { route: string; ready: (p: Page) => Promise<unknown>; act?: (p: Page) => Promise<void>; idleMs?: number };
const CASES: Record<string, Case> = {
  "calendar-load": { route: "/calendar", ready: (p) => p.getByText(/Spike /).first().waitFor({ timeout: 60_000 }) },
  "calendar-next": {
    route: "/calendar",
    ready: (p) => p.getByText(/Spike /).first().waitFor({ timeout: 60_000 }),
    act: async (p) => { for (let i = 0; i < 3; i += 1) { await p.getByRole("button", { name: /^Next / }).click(); await p.waitForTimeout(500); } },
  },
  "calendar-idle": { route: "/calendar", ready: (p) => p.getByText(/Spike /).first().waitFor({ timeout: 60_000 }), idleMs: 30_000 },
  "notes-load": { route: "/notes/all", ready: (p) => p.getByText(/Spike note/).first().waitFor({ timeout: 60_000 }) },
  "tasks-load": { route: "/tasks", ready: (p) => p.locator(".tasks-list-row").first().waitFor({ timeout: 60_000 }) },
  "contacts-idle": { route: "/contacts/all", ready: (p) => p.getByText("Anna Adams").first().waitFor({ timeout: 60_000 }), idleMs: 30_000 },
  "home-idle": { route: "/", ready: (p) => p.locator("nav[aria-label='Apps']").waitFor(), idleMs: 30_000 },
  "meet-channel": { route: `/meet/channels/${CHANNEL}`, ready: (p) => p.locator("[contenteditable=true], textarea").last().waitFor({ timeout: 60_000 }) },
  "sheets-big": { route: `/sheets?file=${encodeURIComponent("users/admin/Spike Sheets/Spike big 5000x20.ycsv")}`, ready: (p) => p.locator('[role="gridcell"]').first().waitFor({ timeout: 60_000 }) },
  "docs-type": {
    route: `/docs?file=${encodeURIComponent("users/admin/Spike Docs/Spike long 30k words.md")}`,
    ready: (p) => p.getByText(/Section 3/).first().waitFor({ timeout: 60_000 }),
    act: async (p) => { await p.locator(".ProseMirror p").nth(400).click(); await p.keyboard.type(" the quick brown fox jumps over the dog", { delay: 90 }); },
  },
  "docs-long": { route: `/docs?file=${encodeURIComponent("users/admin/Spike Docs/Spike long 30k words.md")}`, ready: (p) => p.getByText(/Section 3/).first().waitFor({ timeout: 60_000 }) },
};

type Node = { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number } };

const consumers = new Map<string, unknown>();
function original(url: string, line: number, col: number): string {
  const file = url.split("/assets/")[1];
  if (!file) return url.includes("://") ? "(other)" : url || "(native)";
  const { SourceMapConsumer } = require("../../node_modules/.pnpm/source-map@0.6.1/node_modules/source-map");
  let c = consumers.get(file) as { originalPositionFor(p: { line: number; column: number }): { source: string | null } } | null | undefined;
  if (c === undefined) {
    try {
      c = new SourceMapConsumer(JSON.parse(readFileSync(path.join(DIST, "assets", file + ".map"), "utf8")));
    } catch {
      c = null;
    }
    consumers.set(file, c);
  }
  if (!c) return file;
  const pos = c.originalPositionFor({ line: line + 1, column: col });
  const src = (pos.source ?? file).replace(/^(\.\.\/)+/, "");
  const nm = src.lastIndexOf("node_modules/");
  return nm >= 0 ? "npm:" + src.slice(nm + 13).split("/").slice(0, src.slice(nm + 13).startsWith("@") ? 2 : 1).join("/") : src.replace(/^.*?src\//, "");
}

for (const name of (process.env.SPIKE_PROFILE ?? Object.keys(CASES).join(",")).split(",")) {
  test(`profile ${name}`, async ({ browser }) => {
    test.setTimeout(5 * 60_000);
    const c = CASES[name]!;
    const context = await openUser(browser, OWNER, { baseURL: BASE });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    if (!c.act && !c.idleMs) await cdp.send("Profiler.start");
    await page.goto(c.route);
    await c.ready(page);
    if (c.act || c.idleMs) {
      await page.waitForTimeout(5000);
      await cdp.send("Profiler.start");
      if (c.act) await c.act(page);
      if (c.idleMs) await page.waitForTimeout(c.idleMs);
    }
    await page.waitForTimeout(2000);
    const { profile } = (await cdp.send("Profiler.stop")) as { profile: { nodes: Node[]; samples: number[]; timeDeltas: number[] } };
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map<string, number>();
    const fileSelf = new Map<string, number>();
    profile.samples.forEach((id, i) => {
      const n = byId.get(id)!;
      const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000;
      const f = n.callFrame;
      if (f.functionName === "(idle)" || f.functionName === "(program)" || f.functionName === "(garbage collector)") {
        self.set(f.functionName, (self.get(f.functionName) ?? 0) + dt);
        return;
      }
      const src = f.url ? original(f.url, f.lineNumber, f.columnNumber) : "(native)";
      const key = `${f.functionName || "(anon)"} @ ${src}`;
      self.set(key, (self.get(key) ?? 0) + dt);
      fileSelf.set(src, (fileSelf.get(src) ?? 0) + dt);
    });
    const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${Math.round(v)} ms  ${k}`);
    const report = `# ${name}\n\n## self time by function\n${top(self, 30).join("\n")}\n\n## self time by source file\n${top(fileSelf, 25).join("\n")}\n`;
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path.join(OUT, `profile-${name}.txt`), report);
    await context.close();
  });
}
