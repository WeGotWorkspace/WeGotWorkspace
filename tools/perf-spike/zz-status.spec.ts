// One-off probe (#3295 re-count): which idle Mail requests fail, per status and JMAP error type.
// SPIKE_BASE=http://127.0.0.1:<port> npx playwright test zz-status.spec.ts --reporter=line
import { test } from "@playwright/test";
import { openUser, OWNER } from "../../packages/apps/e2e/helpers/live-matrix";

const BASE = process.env.SPIKE_BASE ?? "http://127.0.0.1:4173";
test.use({ launchOptions: { executablePath: "/opt/pw-browsers/chromium" } });

test("mail idle statuses", async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await openUser(browser, OWNER, { baseURL: BASE });
  const page = await context.newPage();
  const counts = new Map<string, number>();
  let counting = false;
  page.on("response", async (res) => {
    const url = new URL(res.url());
    if (!counting || !url.pathname.startsWith("/api/")) return;
    let key = `${res.status()} ${res.request().method()} ${url.pathname.replace(/\/events\/.*/, "/events/*")}`;
    if (url.pathname.endsWith("/jmap") && res.request().method() === "POST") {
      try {
        const req = JSON.parse(res.request().postData() ?? "{}");
        key += " " + (req.methodCalls ?? []).map((c: unknown[]) => c[0]).join("+");
        const body = await res.json();
        const errs = (body.methodResponses ?? []).filter((r: unknown[]) => r[0] === "error").map((r: [string, { type: string }]) => r[1].type);
        if (errs.length) key += ` ERR(${errs.join(",")})`;
      } catch {
        key += " (body unread)";
      }
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  await page.goto(`${BASE}/mail`);
  await page.getByText(/Quarterly plan|Big thread/).first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(5_000);
  counting = true;
  await page.waitForTimeout(60_000);
  counting = false;
  for (const [k, n] of [...counts].sort((a, b) => b[1] - a[1])) console.log(`[status] ${n}\t${k}`);
  await context.close();
});
