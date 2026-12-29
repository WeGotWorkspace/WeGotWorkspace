// Perf spike: request timeline of a cold Tasks load (what does the list wait for?).
import { test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { openUser, OWNER } from "../../packages/apps/e2e/helpers/live-matrix";

test("tasks cold timeline", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await openUser(browser, OWNER, { baseURL: process.env.SPIKE_BASE ?? "http://127.0.0.1:4173" });
  const page = await context.newPage();
  const t0 = Date.now();
  const lines: string[] = [];
  context.on("request", (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith("/api/")) return;
    let body = "";
    if (u.pathname.endsWith("/jmap")) body = (JSON.parse(r.postData() ?? "{}").methodCalls ?? []).map((c: [string]) => c[0]).join("+");
    lines.push(`${String(Date.now() - t0).padStart(6)} ms  >  ${r.method()} ${u.pathname.replace("/api/v1", "")}${u.search.slice(0, 60)} ${body}${r.serviceWorker() ? " [sw]" : ""}`);
  });
  context.on("requestfinished", async (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith("/api/")) return;
    const res = await r.response();
    lines.push(`${String(Date.now() - t0).padStart(6)} ms  <  ${res?.status()} ${u.pathname.replace("/api/v1", "")} (${Math.round(r.timing().responseEnd)} ms)`);
  });
  await page.goto("/tasks");
  await page.locator(".tasks-list-row").first().waitFor({ timeout: 60_000 });
  lines.push(`${String(Date.now() - t0).padStart(6)} ms  == first row visible`);
  writeFileSync(process.env.SPIKE_OUT ?? "/tmp/tasks-timeline.txt", lines.join("\n"));
  await context.close();
});
