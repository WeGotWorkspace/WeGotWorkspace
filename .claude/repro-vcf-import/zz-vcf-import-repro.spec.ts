// Throwaway repro (not for commit): imports a customer's big VCF through the Contacts UI.
import { expect, test } from "@playwright/test";

const FILE = process.env.VCF_FILE ?? "";
const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9188";

test.use({ actionTimeout: 30_000 });

test("big vcf import through the UI", async ({ page }) => {
  test.setTimeout(1_800_000);
  const t0 = Date.now();
  const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);
  page.on("response", async (r) => {
    if (!r.url().includes("/contacts/cards/import")) return;
    let summary = "";
    try {
      const j = await r.json();
      summary = `list=${j.list?.length} errors=${j.errors?.length}`;
    } catch {
      summary = "non-json body";
    }
    log(`IMPORT response status=${r.status()} ${summary}`);
  });
  page.on("requestfailed", (r) => {
    if (r.url().includes("/contacts/cards/import")) log(`IMPORT request FAILED ${r.failure()?.errorText}`);
  });
  page.on("console", (m) => {
    if (m.type() === "error") log(`console.error ${m.text().slice(0, 200)}`);
  });

  const simLimit = Number(process.env.SIM_500_OVER_CARDS ?? "0");
  if (simLimit > 0) {
    await page.route("**/contacts/cards/import**", async (route) => {
      const body = route.request().postData() ?? "";
      const cards = (body.match(/^BEGIN:VCARD\s*$/gim) ?? []).length;
      if (cards <= simLimit) return route.continue();
      // The server does the work, then the answer is lost as a 500 (like a crash after writes).
      await route.fetch();
      log(`SIM 500 for ${cards} cards`);
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Internal server error" }) });
    });
  }
  await page.goto("/contacts/all");
  await page.getByRole("button", { name: /create options|new/i }).first().waitFor();
  const buttons = await page.getByRole("button").allInnerTexts();
  log(`buttons: ${buttons.slice(0, 15).join(" | ")}`);
  const more = page.getByRole("button", { name: "More create options" });
  await more.waitFor({ timeout: 300_000 });
  log("create menu ready");
  await more.click({ timeout: 120_000 });
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Import vCards" }).click();
  await (await chooser).setFiles(FILE);
  const dialog = page.getByRole("dialog", { name: "Import vCards" });
  await expect(dialog).toBeVisible();
  log("dialog open");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  // Wait for the dialog to close or an error to show; poll progress text.
  const deadline = Date.now() + 1_500_000;
  let last = "";
  while (Date.now() < deadline) {
    const visible = await dialog.isVisible().catch(() => false);
    const txt = visible ? (await dialog.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300) : "(dialog closed)";
    if (txt !== last) {
      log(`dialog: ${txt}`);
      last = txt;
    }
    if (!visible) break;
    if (/could not|failed|error/i.test(txt) && !/Imported \d+ of/.test(txt)) break;
    await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(3000);
  const toasts = await page.locator("[role=status], [data-sonner-toast], [role=alert]").allInnerTexts();
  log(`toasts: ${JSON.stringify(toasts)}`);
  await page.screenshot({ path: process.env.VCF_SHOT ?? "/tmp/vcf-after.png" });
  void API;
});
