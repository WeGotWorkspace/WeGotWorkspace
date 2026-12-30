#!/usr/bin/env node
/**
 * Spike (#2780): click-through smoke of one build. Per page: cold load to ready, a few real
 * clicks, then page errors and console errors. Run against the base and the compiler build and
 * compare. Usage: BASE=http://127.0.0.1:4194 node smoke.mjs
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
const { chromium } = createRequire(path.join(repo, "packages/apps/package.json"))("playwright");
const BASE = process.env.BASE ?? "http://127.0.0.1:4192";
const API = process.env.API ?? "http://127.0.0.1:9083";
const seed = JSON.parse(readFileSync(path.join(repo, "apps/wegotworkspace/wgw-content/perf-seed.json"), "utf8"));
const { PAGES } = await import(path.join(repo, "tools/perf/pages.mjs"));

const res = await fetch(`${API}/api/v1/auth/token`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "admin", password: "storybook-dev" }) });
const token = (await res.json()).access_token;
const browser = await chromium.launch({ channel: "chromium" });

const steps = {
  contacts: async (p) => {
    await p.locator("button[data-list-item-id]").nth(2).click();
    await p.getByRole("heading", { level: 1 }).or(p.getByRole("heading", { level: 2 })).first().waitFor({ timeout: 10000 });
    await p.getByRole("searchbox").first().fill("smith");
    await p.waitForTimeout(800);
    return `rows after search: ${await p.locator("button[data-list-item-id]").count()}`;
  },
  calendar: async (p) => {
    await p.getByRole("button", { name: /Perf / }).first().click();
    await p.waitForTimeout(1000);
    const dialog = await p.getByRole("dialog").count();
    await p.keyboard.press("Escape");
    return `event popover/dialog open: ${dialog > 0}`;
  },
  mail: async (p) => {
    await p.getByText(/Big (thread|message) \d+/).first().click();
    await p.waitForTimeout(1500);
    return `reading pane text length: ${(await p.locator("main").innerText()).length}`;
  },
  docs: async (p) => {
    const ed = p.locator('[contenteditable="true"]').first();
    await ed.click();
    await p.keyboard.type(" smoke");
    await p.waitForTimeout(800);
    return `editor has typed text: ${(await ed.innerText()).includes("smoke")}`;
  },
  home: async () => "load only",
};

for (const key of ["contacts", "calendar", "mail", "docs", "home"]) {
  const page = PAGES.find((x) => x.key === key);
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 1400, height: 900 } });
  await context.addInitScript((t) => { localStorage.setItem("wgw.api.access_token", t); localStorage.setItem("wgw.api.session_kind", "member"); }, token);
  const tab = await context.newPage();
  const errs = [];
  tab.on("pageerror", (e) => errs.push(`pageerror: ${String(e).slice(0, 160)}`));
  tab.on("console", (m) => { if (m.type() === "error") errs.push(`console: ${m.text().slice(0, 160)}`); });
  let note = "";
  try {
    await tab.goto(page.route(seed));
    await tab.locator(page.ready).filter({ visible: true }).first().waitFor({ timeout: 60000 });
    note = await steps[key](tab);
  } catch (e) {
    note = `FAILED: ${String(e).split("\n")[0].slice(0, 200)}`;
  }
  console.log(`${key}: ${note}; errors ${errs.length}${errs.length ? `\n    ${[...new Set(errs)].slice(0, 6).join("\n    ")}` : ""}`);
  await context.close();
}
await browser.close();
