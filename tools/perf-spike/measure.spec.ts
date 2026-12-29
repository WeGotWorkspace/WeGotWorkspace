// Perf spike: per-app load, interaction, render and request measurements.
// Measurement only; see README.md for the run recipe. Output: $SPIKE_OUT/<pass>.json
import { test, type BrowserContext, type Page, type Request } from "@playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openUser, OWNER } from "../../packages/apps/e2e/helpers/live-matrix";
import { endpointGroup } from "../../packages/apps/e2e/helpers/traffic-meter";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.env.SPIKE_OUT ?? "/tmp/perf-spike";
const PASS = process.env.SPIKE_PASS ?? "timing"; // "timing" | "renders"
const BASE = process.env.SPIKE_BASE ?? "http://127.0.0.1:4173";
const IDLE_MS = Number(process.env.SPIKE_IDLE_MS ?? 60_000);
const ONLY = process.env.SPIKE_ONLY?.split(",");
const CHANNEL = process.env.SPIKE_CHANNEL ?? "chat-spike-general-yceeyz";
const PROBE = readFileSync(path.join(here, "probe.js"), "utf8");

type Take = {
  longtasks: [number, number][];
  events: [number, number, string, number][];
  commits: number;
  rendered: number;
  mounted: number;
  top: [string, number][];
  lcp: number;
  fcp: number;
  cls: number;
  now: number;
};

// --- request meter: what reaches the server (service worker fetches included, SW cache hits excluded)
class Meter {
  hits: { url: string; group: string; asset: boolean; at: number }[] = [];
  constructor(context: BrowserContext) {
    const settle = async (request: Request, failed: boolean) => {
      if (!request.serviceWorker()) {
        const response = failed ? null : await request.response().catch(() => null);
        if (response?.fromServiceWorker()) return;
      }
      const url = request.url();
      if (!url.startsWith("http")) return;
      const group = endpointGroup(request);
      this.hits.push({ url: `${request.method()} ${url}`, group, asset: group === "asset", at: Date.now() });
    };
    context.on("requestfinished", (r) => void settle(r, false));
    context.on("requestfailed", (r) => void settle(r, true));
  }
  take() {
    const hits = this.hits.splice(0);
    const api = hits.filter((h) => !h.asset);
    const seen = new Map<string, number>();
    for (const h of api) seen.set(h.url, (seen.get(h.url) ?? 0) + 1);
    const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([u, n]) => `${n}x ${u.replace(/^(\w+) https?:\/\/[^/]+/, "$1 ")}`);
    const groups = new Map<string, number>();
    for (const h of api) groups.set(h.group, (groups.get(h.group) ?? 0) + 1);
    return {
      total: hits.length,
      api: api.length,
      assets: hits.length - api.length,
      duplicates: dupes.slice(0, 12),
      duplicateCount: dupes.reduce((n, d) => n + Number(d.split("x")[0]) - 1, 0),
      groups: [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15),
    };
  }
}

function summarize(t: Take, from = 0) {
  const lts = t.longtasks.filter(([s]) => s >= from);
  const tbt = lts.reduce((n, [, d]) => n + Math.max(0, d - 50), 0);
  // INP-like: per interaction, the longest event entry; report the worst and the count.
  const byInteraction = new Map<number, number>();
  for (const [, d, , id] of t.events) byInteraction.set(id, Math.max(byInteraction.get(id) ?? 0, d));
  const inter = [...byInteraction.values()].sort((a, b) => b - a);
  return {
    longTasks: lts.length,
    longTaskMs: Math.round(lts.reduce((n, [, d]) => n + d, 0)),
    maxLongTask: Math.round(Math.max(0, ...lts.map(([, d]) => d))),
    tbt: Math.round(tbt),
    interactions: inter.length,
    worstEvent: Math.round(inter[0] ?? 0),
    p75Event: Math.round(inter[Math.floor(inter.length * 0.25)] ?? 0),
    commits: t.commits,
    rendered: t.rendered,
    mounted: t.mounted,
    top: t.top.slice(0, 60),
  };
}

const take = (page: Page) => page.evaluate(() => (window as unknown as { __spike: { take(): Take } }).__spike.take());

type Step = { name: string; run: (page: Page) => Promise<void> };
type Scenario = { app: string; route: string; ready: (page: Page) => Promise<unknown>; steps: Step[] };

const wheel = (selector: string | null, times: number, dy = 600) => async (page: Page) => {
  const box = selector ? await page.locator(selector).first().boundingBox({ timeout: 3000 }).catch(() => null) : null;
  if (box) await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 300));
  else await page.mouse.move(900, 450);
  for (let i = 0; i < times; i += 1) {
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(60);
  }
};
const typeInto = (locator: (p: Page) => ReturnType<Page["locator"]>, text: string) => async (page: Page) => {
  await locator(page).click();
  await page.keyboard.type(text, { delay: 90 });
};
const clearSearch = (locator: (p: Page) => ReturnType<Page["locator"]>) => async (page: Page) => {
  await locator(page).fill("");
};
const visible = (p: Page, sel: string) => p.locator(sel).first().waitFor({ state: "visible", timeout: 45_000 });
const text = (p: Page, re: RegExp) => p.getByText(re).first().waitFor({ state: "visible", timeout: 45_000 });

const LONG_DOC = "users/admin/Spike Docs/Spike long 30k words.md";
const BIG_SHEET = "users/admin/Spike Sheets/Spike big 5000x20.ycsv";

const SCENARIOS: Scenario[] = [
  { app: "home", route: "/", ready: (p) => visible(p, "nav[aria-label='Apps']"), steps: [] },
  {
    app: "calendar",
    route: "/calendar",
    ready: (p) => text(p, /Spike /),
    steps: [
      { name: "next period x3", run: async (p) => { for (let i = 0; i < 3; i += 1) { await p.getByRole("button", { name: /^Next / }).click(); await p.waitForTimeout(400); } } },
      { name: "switch to list view", run: async (p) => { await p.getByRole("button", { name: "List view" }).click(); await p.waitForTimeout(1200); } },
      { name: "scroll list", run: wheel("main", 25) },
      { name: "back to calendar view", run: async (p) => { await p.getByRole("button", { name: "Calendar view" }).click(); await p.waitForTimeout(1200); } },
      { name: "open event", run: async (p) => { await p.getByText(/Spike /).first().click(); await p.waitForTimeout(1200); } },
    ],
  },
  {
    app: "contacts",
    route: "/contacts/all",
    ready: (p) => visible(p, "button:has-text('Anna Adams')"),
    steps: [
      { name: "sidebar click", run: async (p) => { await p.getByRole("complementary").getByRole("button", { name: "Personal", exact: true }).click(); await p.waitForTimeout(1200); await p.getByRole("complementary").getByRole("button", { name: "All contacts", exact: true }).click(); await p.waitForTimeout(1200); } },
      { name: "scroll list", run: wheel("button:has-text('Anna Adams')", 40) },
      { name: "type search 'adams'", run: typeInto((p) => p.getByRole("searchbox"), "adams") },
      { name: "clear search", run: clearSearch((p) => p.getByRole("searchbox")) },
      { name: "open contact", run: async (p) => { await p.getByRole("button", { name: / avatar / }).nth(1).click(); await p.waitForTimeout(1000); } },
      { name: "open next contact", run: async (p) => { await p.getByRole("button", { name: / avatar / }).nth(3).click(); await p.waitForTimeout(1000); } },
    ],
  },
  {
    app: "notes",
    route: "/notes/all",
    ready: (p) => text(p, /Spike note|Dev note|note/i),
    steps: [
      { name: "sidebar click", run: async (p) => { await p.getByRole("complementary").getByRole("button", { name: "Starred", exact: true }).click(); await p.waitForTimeout(1200); await p.getByRole("complementary").getByRole("button", { name: "All Items", exact: true }).click(); await p.waitForTimeout(1200); } },
      { name: "scroll list", run: wheel("text=/Spike note/", 40) },
      { name: "type search 'review'", run: typeInto((p) => p.getByRole("searchbox"), "review") },
      { name: "clear search", run: clearSearch((p) => p.getByRole("searchbox")) },
      { name: "open note", run: async (p) => { await p.getByText(/Spike note/).first().click(); await p.waitForTimeout(1500); } },
      { name: "type 40 chars in note", run: async (p) => { await p.locator("[contenteditable=true]").last().click(); await p.keyboard.press("End"); await p.keyboard.type(" the quick brown fox jumps over the dog", { delay: 90 }); } },
      { name: "open other note", run: async (p) => { await p.getByText(/Spike note/).nth(3).click(); await p.waitForTimeout(1500); } },
    ],
  },
  {
    app: "tasks",
    route: "/tasks",
    ready: (p) => visible(p, ".tasks-list-row"),
    steps: [
      { name: "sidebar click", run: async (p) => { await p.getByRole("complementary").getByRole("button", { name: "Today", exact: true }).click(); await p.waitForTimeout(1200); await p.getByRole("complementary").getByRole("button", { name: "All Tasks", exact: true }).click(); await p.waitForTimeout(1200); } },
      { name: "scroll list", run: wheel(".tasks-list-row", 40) },
      { name: "type search 'review'", run: typeInto((p) => p.getByRole("searchbox"), "review") },
      { name: "clear search", run: clearSearch((p) => p.getByRole("searchbox")) },
      { name: "open task", run: async (p) => { await p.locator(".tasks-list-row .list-item__button").first().click(); await p.waitForTimeout(1500); } },
      { name: "open other task", run: async (p) => { await p.locator(".tasks-list-row .list-item__button").nth(4).click(); await p.waitForTimeout(1500); } },
      { name: "switch to board", run: async (p) => { await p.getByRole("group", { name: "View" }).getByRole("button", { name: "Board" }).click(); await p.waitForTimeout(2000); } },
      { name: "switch to list", run: async (p) => { await p.getByRole("group", { name: "View" }).getByRole("button", { name: "List" }).click(); await p.waitForTimeout(2000); } },
    ],
  },
  {
    app: "drive",
    route: "/drive?view=folder&path=My%20Drive%2FSpike%20Big%20Folder",
    ready: (p) => text(p, /file-0\d{3}/),
    steps: [
      { name: "scroll folder (grid)", run: wheel("text=/file-0\\d{3}/", 40) },
      { name: "switch to list view", run: async (p) => { await p.getByRole("button", { name: "List view" }).click(); await p.waitForTimeout(1200); } },
      { name: "scroll folder (list)", run: wheel("text=/file-0\\d{3}/", 40) },
      { name: "type search 'audit'", run: typeInto((p) => p.getByRole("searchbox"), "audit") },
      { name: "clear search", run: clearSearch((p) => p.getByRole("searchbox")) },
      { name: "sidebar click", run: async (p) => { await p.getByRole("complementary").getByRole("button", { name: "Recent", exact: true }).click(); await p.waitForTimeout(1200); await p.getByRole("complementary").getByRole("button", { name: "Starred", exact: true }).click(); await p.waitForTimeout(1200); } },
      { name: "select file", run: async (p) => { await p.getByText(/file-0\d{3}/).first().click(); await p.waitForTimeout(800); } },
    ],
  },
  { app: "docs-home", route: "/docs", ready: (p) => text(p, /doc-\d{3}\.md/), steps: [
      { name: "scroll list", run: wheel("text=/doc-\\d{3}\\.md/", 20) },
      { name: "type search 'doc'", run: typeInto((p) => p.getByRole("searchbox"), "doc-1") },
      { name: "sidebar click", run: async (p) => { await p.getByRole("complementary").getByRole("button", { name: "Recent", exact: true }).click(); await p.waitForTimeout(1200); await p.getByRole("complementary").getByRole("button", { name: "All Docs", exact: true }).click(); await p.waitForTimeout(1200); } },
  ] },
  {
    app: "docs-long",
    route: `/docs?file=${encodeURIComponent(LONG_DOC)}`,
    ready: (p) => text(p, /Section 3/),
    steps: [
      { name: "type 40 chars at top", run: async (p) => { await p.locator(".ProseMirror p").first().click(); await p.keyboard.press("End"); await p.keyboard.type(" the quick brown fox jumps over the dog", { delay: 90 }); } },
      { name: "scroll document", run: wheel(".ProseMirror", 40, 1200) },
      { name: "type 40 chars deep in doc", run: async (p) => { await p.locator(".ProseMirror p").nth(400).click(); await p.keyboard.type(" the quick brown fox jumps over the dog", { delay: 90 }); } },
    ],
  },
  { app: "sheets-home", route: "/sheets", ready: (p) => text(p, /Spike (big|mid)/), steps: [] },
  {
    app: "sheets-big",
    route: `/sheets?file=${encodeURIComponent(BIG_SHEET)}`,
    ready: (p) => visible(p, '[role="gridcell"]'),
    steps: [
      { name: "arrow down x30", run: async (p) => { await p.locator('[role="gridcell"]').first().click(); for (let i = 0; i < 30; i += 1) { await p.keyboard.press("ArrowDown"); await p.waitForTimeout(40); } } },
      { name: "type in cell", run: async (p) => { await p.keyboard.type("12345", { delay: 90 }); await p.keyboard.press("Enter"); } },
      { name: "scroll grid", run: wheel('[role="grid"]', 40, 800) },
    ],
  },
  { app: "meet-home", route: "/meet", ready: (p) => visible(p, "nav[aria-label='Apps']"), steps: [] },
  {
    app: "meet-channel",
    route: `/meet/channels/${CHANNEL}`,
    ready: (p) => visible(p, "[contenteditable=true], textarea"),
    steps: [
      { name: "type 40 chars in composer", run: async (p) => { await p.getByRole("textbox").last().click(); await p.keyboard.type(" the quick brown fox jumps over the dog", { delay: 90 }); } },
      { name: "scroll history up", run: wheel("main", 30, -800) },
    ],
  },
  // Added for the #3263 re-measure (not in run1): Mail against the local test Dovecot,
  // alice seeded with seed-dev-big-mailbox.php (5000 messages, 30 folders); see seed-mail.spec.ts.
  {
    app: "mail",
    route: "/mail",
    ready: (p) => text(p, /Quarterly plan|Big thread/),
    steps: [
      { name: "sidebar click", run: async (p) => { await p.getByRole("complementary").getByRole("button", { name: /^All sent/ }).click(); await p.waitForTimeout(1200); await p.getByRole("complementary").getByRole("button", { name: /^All inboxes/ }).click(); await p.waitForTimeout(1200); } },
      { name: "scroll list", run: wheel("text=/Big thread|Quarterly plan/", 40) },
      { name: "type search 'review'", run: typeInto((p) => p.getByRole("searchbox", { name: "Search mail" }), "review") },
      { name: "clear search", run: clearSearch((p) => p.getByRole("searchbox", { name: "Search mail" })) },
      { name: "open thread", run: async (p) => { await p.getByRole("button", { name: / avatar / }).nth(1).click(); await p.waitForTimeout(1500); } },
      { name: "open other thread", run: async (p) => { await p.getByRole("button", { name: / avatar / }).nth(3).click(); await p.waitForTimeout(1500); } },
      { name: "type 40 chars in compose", run: async (p) => { await p.getByRole("button", { name: "New email" }).click(); await p.waitForTimeout(1500); await p.locator("[contenteditable=true]").last().click(); await p.keyboard.type(" the quick brown fox jumps over the dog", { delay: 90 }); } },
    ],
  },
  { app: "settings", route: "/settings", ready: (p) => visible(p, "nav[aria-label='Apps']"), steps: [] },
];

const NAV_ORDER = ["Calendar", "Contacts", "Notes", "Tasks", "Drive", "Docs", "Sheets", "Meet", "Dashboard"];

async function newContext(browser: Parameters<Parameters<typeof test>[1]>[0]["browser"]) {
  const context = await openUser(browser, OWNER, { baseURL: BASE });
  if (PASS === "renders") await context.addInitScript("window.__SPIKE_RENDERS = true;");
  await context.addInitScript(PROBE);
  return context;
}

async function loadMetrics(page: Page, started: number, readyAt: number) {
  await page.waitForTimeout(3000);
  const t = await take(page);
  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return n ? { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } : null;
  });
  return { readyMs: readyAt - started, fcp: Math.round(t.fcp), lcp: Math.round(t.lcp), cls: Number(t.cls.toFixed(3)), nav, ...summarize(t) };
}

const outFile = () => path.join(OUT, `${PASS}${ONLY ? "-" + ONLY.join("+") : ""}.json`);
function save(key: string, value: unknown): void {
  mkdirSync(OUT, { recursive: true });
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(readFileSync(outFile(), "utf8"));
  } catch {}
  all[key] = value;
  writeFileSync(outFile(), JSON.stringify(all, null, 2));
}
test.describe.configure({ mode: "serial" });

for (const sc of SCENARIOS) {
  if (ONLY && !ONLY.includes(sc.app)) continue;
  test(`${PASS} ${sc.app}`, async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const context = await newContext(browser);
    const meter = new Meter(context);
    const page = await context.newPage();
    const r: Record<string, unknown> = { route: sc.route };
    const errors: string[] = [];
    page.on("pageerror", (e) => { if (!String(e).includes("localStorage")) errors.push(String(e).slice(0, 200)); });
    try {
      let started = Date.now();
      await page.goto(sc.route);
      await sc.ready(page);
      r.cold = { ...(await loadMetrics(page, started, Date.now())), requests: meter.take() };
      await page.waitForTimeout(5000);
      meter.take();
      await take(page);
      const steps: Record<string, unknown> = {};
      for (const step of sc.steps) {
        const t0 = Date.now();
        try {
          await step.run(page);
          await page.waitForTimeout(800);
          steps[step.name] = { wallMs: Date.now() - t0, ...summarize(await take(page)), requests: meter.take() };
        } catch (e) {
          steps[step.name] = { error: String(e).split("\n")[0].slice(0, 200) };
          await take(page);
          meter.take();
        }
      }
      r.steps = steps;
      if (PASS === "renders") {
        await page.waitForTimeout(2000);
        meter.take();
        await take(page);
        await page.waitForTimeout(20_000);
        r.idle = { minutes: 20 / 60, requests: meter.take(), ...summarize(await take(page)) };
      }
      if (PASS === "timing") {
        await page.waitForTimeout(2000);
        meter.take();
        await take(page);
        await page.waitForTimeout(IDLE_MS);
        const idle = meter.take();
        const it = await take(page);
        r.idle = { minutes: IDLE_MS / 60_000, requests: idle, ...summarize(it) };
      }
      // Warm: same context (service worker, HTTP cache, IndexedDB populated), reload.
      await page.goto("about:blank");
      meter.take();
      started = Date.now();
      await page.goto(sc.route);
      await sc.ready(page);
      r.warm = { ...(await loadMetrics(page, started, Date.now())), requests: meter.take() };
    } catch (e) {
      r.error = String(e).split("\n")[0].slice(0, 300);
      await page.screenshot({ path: path.join(OUT, `${PASS}-${sc.app}-error.png`) }).catch(() => undefined);
    }
    r.pageErrors = errors.slice(0, 5);
    save(sc.app, r);
    await context.close();
  });
}

if (!ONLY || ONLY.includes("navigation")) {
  test(`${PASS} navigation between apps`, async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const context = await newContext(browser);
    const meter = new Meter(context);
    const page = await context.newPage();
    const out: Record<string, unknown> = {};
    await page.goto("/");
    await visible(page, "nav[aria-label='Apps']");
    await page.waitForTimeout(8000);
    // Two rounds: the first loads each lazy route chunk, the second is a warm switch.
    for (const round of ["first", "second"]) {
      for (const app of NAV_ORDER) {
        meter.take();
        await take(page);
        const t0 = Date.now();
        let shownMs = -1;
        try {
          await page.getByRole("link", { name: new RegExp(`^Open ${app}`) }).click();
          if (app !== "Dashboard") {
            await page.getByRole("button", { name: `${app}, switch apps` }).waitFor({ timeout: 20_000 });
          } else {
            await page.waitForURL((u) => u.pathname === "/", { timeout: 20_000 });
          }
          shownMs = Date.now() - t0;
        } catch (e) {
          out[`${round} → ${app}`] = { error: String(e).split("\n")[0].slice(0, 160) };
          continue;
        }
        await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
        const settled = Date.now() - t0;
        await page.waitForTimeout(1000);
        out[`${round} → ${app}`] = { shownMs, settledMs: settled, ...summarize(await take(page)), requests: meter.take() };
      }
    }
    save("navigation", out);
    await context.close();
  });
}

