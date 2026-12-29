// Perf spike helper: dump an ARIA snapshot and screenshot of each main view (selector discovery).
import { test } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { openUser, OWNER } from "../../packages/apps/e2e/helpers/live-matrix";

const OUT = process.env.SPIKE_OUT ?? "/tmp/perf-spike-explore";
const ROUTES = (process.env.SPIKE_ROUTES ?? "/,/calendar,/contacts/all,/notes/all,/tasks,/drive,/docs,/sheets,/meet").split(",");

test("explore", async ({ browser }) => {
  mkdirSync(OUT, { recursive: true });
  const context = await openUser(browser, OWNER, { baseURL: "http://127.0.0.1:4173" });
  const page = await context.newPage();
  for (const route of ROUTES) {
    await page.goto(route);
    await page.waitForTimeout(6000);
    const name = route.replace(/[^a-z0-9]+/gi, "_") || "root";
    writeFileSync(`${OUT}/${name}.yml`, await page.locator("body").ariaSnapshot());
    await page.screenshot({ path: `${OUT}/${name}.png` });
  }
  await context.close();
});
