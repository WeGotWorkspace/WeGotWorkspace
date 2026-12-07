// Test matrix for PR #1529 (Drive upload queue) on the production preview build.
// Usage: node matrix1529.mjs [appUrl] [only=M4,M6]
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

const require = createRequire("/Users/woutervroege/Sites/sabre-installer-test/packages/apps/package.json");
const { chromium } = require("playwright");
const APP = process.argv[2] ?? "http://127.0.0.1:4190";
const ONLY = (process.argv[3] ?? "").replace("only=", "").split(",").filter(Boolean);
const DAV = "http://127.0.0.1:9090/files/users/admin";
const DIR = `${process.cwd()}/m1529-files`;
mkdirSync(DIR, { recursive: true });
const results = [];
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const check = (id, name, ok, detail = "") => { results.push({ id, name, ok, detail }); log(ok ? "PASS" : "FAIL", id, name, detail); };
// A documented known limit of the PR: recorded, not counted as pass or fail.
const known = (id, name, detail = "") => { results.push({ id, name, ok: "KNOWN", detail }); log("KNOWN", id, name, detail); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 16);

function makeFile(name, bytes) {
  const p = `${DIR}/${name}`;
  writeFileSync(p, bytes === undefined ? `${name} ${Date.now()}\n` : randomBytes(bytes));
  return p;
}
function serverFile(name, folder = "") {
  try {
    const out = execFileSync("curl", ["-s", "-f", "-u", "admin:storybook-dev", `${DAV}/${folder}${encodeURIComponent(name)}`], { maxBuffer: 200 * 1024 * 1024 });
    return out;
  } catch { return null; }
}
function serverList(folder = "") {
  const xml = execFileSync("curl", ["-s", "-u", "admin:storybook-dev", "-X", "PROPFIND", "-H", "Depth: 1", `${DAV}/${folder}`], { encoding: "utf8" });
  return [...xml.matchAll(/<d:href>([^<]+)<\/d:href>/gi)].map((m) => decodeURIComponent(m[1].split("/").filter(Boolean).pop()));
}
function davDelete(name, folder = "") { execFileSync("curl", ["-s", "-o", "/dev/null", "-u", "admin:storybook-dev", "-X", "DELETE", `${DAV}/${folder}${encodeURIComponent(name)}`]); }
function davMkcol(folder) { execFileSync("curl", ["-s", "-o", "/dev/null", "-u", "admin:storybook-dev", "-X", "MKCOL", `${DAV}/${folder}`]); }
function davPut(name, body, folder = "") { execFileSync("curl", ["-s", "-o", "/dev/null", "-u", "admin:storybook-dev", "-T", "-", `${DAV}/${folder}${encodeURIComponent(name)}`], { input: body }); }

const browser = await chromium.launch({ channel: "chrome", headless: true });
async function session() {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  await page.goto(`${APP}/login`);
  await page.getByPlaceholder("yourname").fill("admin");
  await page.locator("input[type=password]").fill("storybook-dev");
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
  await page.goto(`${APP}/drive`);
  await page.waitForTimeout(8000); // let the service worker precache for offline use
  // The test API rate-limits (429) this many sign-ins in a row; wait it out instead of failing the case.
  for (let attempt = 0; attempt < 6 && (await page.locator("input[type=file]").count()) === 0; attempt += 1) {
    log("drive not loaded (", (await text(page)).replace(/\s+/g, " ").slice(0, 80), "), retrying in 20 s");
    await sleep(20000);
    await page.reload(); await page.waitForTimeout(6000);
  }
  return { ctx, page };
}
const text = (page) => page.evaluate(() => document.body.innerText);
const shows = async (page, name) => (await text(page)).includes(name);
async function upload(page, paths) {
  try {
    await page.locator("input[type=file]").first().setInputFiles(paths, { timeout: 30000 });
  } catch (error) {
    const where = await page.evaluate(() => `${location.pathname}${location.search} :: ${document.body.innerText.replace(/\s+/g, " ").slice(0, 300)}`).catch(() => "?");
    throw new Error(`no file input at ${where}`);
  }
}
async function waitFor(fn, ms = 30000, step = 500) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(step); } return false; }
const rowState = async (page, name) => page.evaluate((n) => {
  const el = [...document.querySelectorAll("*")].find((e) => e.childElementCount === 0 && e.textContent?.trim() === n);
  let row = el;
  while (row?.parentElement && row.parentElement.innerText.length < 160) row = row.parentElement;
  return row ? row.innerText.replace(/\s+/g, " ").slice(0, 160) : null;
}, name);

// Upload queue items in this tab's IndexedDB (for failure details).
const dumpQueue = (page) => page.evaluate(async () => {
  const out = [];
  for (const d of await indexedDB.databases()) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(d.name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    for (const store of [...db.objectStoreNames].filter((n) => /upload_items/.test(n))) {
      const rows = await new Promise((res) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); });
      out.push(...rows.map((x) => ({ name: x.name, status: x.status, retryAt: x.retryAt ? new Date(x.retryAt).toISOString().slice(11, 19) : undefined, error: x.error?.message, fails: x.transientFailures })));
    }
    db.close();
  }
  return JSON.stringify(out);
}).catch((e) => String(e));

// Mark the tile/row of `name` so locators can be scoped to it.
const markRow = async (page, name) => page.evaluate((n) => {
  document.querySelectorAll("[data-m1529-row]").forEach((e) => e.removeAttribute("data-m1529-row"));
  const el = [...document.querySelectorAll("*")].find((e) => e.childElementCount === 0 && e.textContent?.trim() === n);
  let row = el;
  while (row?.parentElement && row.parentElement.innerText.length < 160) row = row.parentElement;
  if (!row) return false;
  row.setAttribute("data-m1529-row", "1");
  return true;
}, name);
const rowHasButton = async (page, name, label) =>
  (await markRow(page, name)) && (await page.locator(`[data-m1529-row] [aria-label="${label}"]`).count()) > 0;
const setView = async (page, mode) => {
  await page.getByRole("button", { name: mode === "list" ? "List view" : "Grid view", exact: true }).first().click();
  await sleep(800);
};
// Status text on the row, in grid and list view. Ends in grid view.
async function checkStatusBothViews(id, page, name, expected, label) {
  for (const mode of ["grid", "list"]) {
    await setView(page, mode);
    const state = (await rowState(page, name)) ?? "no row";
    check(id, `${label} (${mode} view)`, state.includes(expected), state);
    check(id, `no "Make available offline" on the row (${mode} view)`, !(await rowHasButton(page, name, "Make available offline")));
  }
  await setView(page, "grid");
}

const cases = {
  async M1() { // online small upload + download equals
    const name = "m1-small.txt"; davDelete(name); const p = makeFile(name);
    const { ctx, page } = await session();
    await upload(page, [p]);
    const ok = await waitFor(async () => serverFile(name) !== null);
    check("M1", "online upload lands on server", ok);
    check("M1", "server bytes equal local", ok && sha(serverFile(name)) === sha(readFileSync(p)));
    await page.reload(); await sleep(4000);
    check("M1", "row visible after refresh, once", (await text(page)).split(name).length - 1 === 1, await rowState(page, name) ?? "");
    // Control for the placeholder checks: a real file does offer the offline toggle, and has no upload status.
    check("M1", 'uploaded file offers "Make available offline"', await rowHasButton(page, name, "Make available offline"));
    check("M1", "uploaded file shows no upload status", !/Waiting to upload|Uploading|Upload failed/.test((await rowState(page, name)) ?? ""), (await rowState(page, name)) ?? "");
    await ctx.close();
  },
  async M2() { // large file under limit + over limit
    // Server limit (maxSizeUpload) is 25,000,000 bytes.
    const big = "m2-20mb.bin", huge = "m2-26mb.bin"; davDelete(big); davDelete(huge);
    const pb = makeFile(big, 20 * 1000 * 1000), ph = makeFile(huge, 26 * 1000 * 1000);
    const { ctx, page } = await session();
    await upload(page, [pb]);
    const ok = await waitFor(async () => serverFile(big) !== null, 120000, 2000);
    check("M2", "20 MB upload lands complete", ok && sha(serverFile(big)) === sha(readFileSync(pb)));
    await upload(page, [ph]);
    await sleep(15000);
    check("M2", "26 MB (over server limit) is not on server", serverFile(huge) === null);
    check("M2", "26 MB row shows failed", /fail/i.test((await rowState(page, huge)) ?? ""), (await rowState(page, huge)) ?? "no row");
    await checkStatusBothViews("M2", page, huge, "Upload failed · Too large to upload", 'shows "Upload failed · Too large to upload"');
    await page.reload(); await sleep(5000);
    check("M2", "after refresh: 26 MB row still shows failed", ((await rowState(page, huge)) ?? "").includes("Upload failed"), (await rowState(page, huge)) ?? "no row");
    // Remove the failed upload from its row menu.
    await markRow(page, huge);
    await page.locator("[data-m1529-row]").getByRole("button", { name: "More actions" }).click();
    const items = await page.getByRole("menuitem").allInnerTexts();
    check("M2", "failed row menu offers only Remove", items.length === 1 && items[0].trim() === "Remove", JSON.stringify(items));
    await page.getByRole("menuitem", { name: "Remove" }).click();
    check("M2", "Remove takes the failed row away", await waitFor(async () => !(await shows(page, huge)), 5000));
    await page.reload(); await sleep(5000);
    check("M2", "after refresh: removed row stays gone", !(await shows(page, huge)));
    await ctx.close();
  },
  async M3() { // drop files into the open folder
    davMkcol("M3map/"); const name = "m3-drop.txt"; davDelete(name, "M3map/"); const p = makeFile(name);
    const { ctx, page } = await session();
    // The tile's overlay button takes the pointer, so double-click the tile itself.
    await page.locator(".drive-folder-tile", { hasText: "M3map" }).first().dblclick();
    await waitFor(async () => (await shows(page, "This folder is empty")) || (await page.evaluate(() => decodeURIComponent(location.href).includes("M3map"))), 8000);
    await sleep(1500);
    const content = readFileSync(p, "utf8");
    const dropped = await page.evaluate(({ n, c }) => {
      const target = document.querySelector(".drive-main-pane");
      if (!target) return "no pane";
      const dt = new DataTransfer(); dt.items.add(new File([c], n, { type: "text/plain" }));
      for (const type of ["dragenter", "dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      return `dropped at ${location.pathname}${location.search}`;
    }, { n: name, c: content });
    // 45 s: the test API rate-limits (429) the matrix's many sign-ins; the uploader then waits 30 s before it retries.
    const ok = await waitFor(async () => serverFile(name, "M3map/") !== null, 45000);
    check("M3", "drop into the open folder uploads there", ok, ok ? dropped : `${dropped}; queue ${await dumpQueue(page)}`);
    check("M3", "and not into My Drive", serverFile(name) === null);
    check("M3", "dropped file shows in the open folder", await waitFor(async () => shows(page, name), 10000), (await rowState(page, name)) ?? "");
    await ctx.close();
  },
  async M4() { // offline upload, offline refresh, back online
    const a = "m4-offline-a.txt", b2 = "m4-offline-b.txt"; davDelete(a); davDelete(b2);
    const pa = makeFile(a), pb = makeFile(b2);
    const { ctx, page } = await session();
    await ctx.setOffline(true);
    await upload(page, [pa]); await sleep(2000);
    check("M4", "offline: placeholder shows", await shows(page, a), (await rowState(page, a)) ?? "");
    await checkStatusBothViews("M4", page, a, "Waiting to upload", 'offline: shows "Waiting to upload"');
    await page.reload(); await sleep(5000);
    check("M4", "offline refresh: placeholder still shows", await shows(page, a));
    await checkStatusBothViews("M4", page, a, "Waiting to upload", 'offline refresh: still "Waiting to upload"');
    await upload(page, [pb]); await sleep(2000);
    check("M4", "second offline upload: both show", (await shows(page, a)) && (await shows(page, b2)));
    await page.reload(); await sleep(5000);
    check("M4", "offline refresh again: both still show", (await shows(page, a)) && (await shows(page, b2)));
    check("M4", 'offline refresh again: both say "Waiting to upload"', ((await rowState(page, a)) ?? "").includes("Waiting to upload") && ((await rowState(page, b2)) ?? "").includes("Waiting to upload"));
    await ctx.setOffline(false);
    const up = await waitFor(async () => serverFile(a) !== null && serverFile(b2) !== null, 60000, 1000);
    check("M4", "back online: both upload without refresh", up);
    await page.reload(); await sleep(5000);
    const t = await text(page);
    check("M4", "after refresh: each shows once", t.split(a).length - 1 === 1 && t.split(b2).length - 1 === 1);
    check("M4", "no duplicate copies on server", !serverList().some((n) => /^m4-offline-[ab] \(\d+\)\.txt$/.test(n)));
    await ctx.close();
  },
  async M5() { // refresh while the file is being sent (upload slowed to ~4 MB/s, so ~5 s)
    const name = "m5-refresh-mid.bin"; davDelete(name); davDelete("m5-refresh-mid (1).bin");
    const p = makeFile(name, 20 * 1024 * 1024);
    const { ctx, page } = await session();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 4 * 1024 * 1024 });
    let createSent = false;
    page.on("request", (r) => { if (r.method() === "POST" && /FileNode\/set/.test(r.postData() ?? "") && /"create"/.test(r.postData() ?? "")) createSent = true; });
    await upload(page, [p]);
    const sawUploading = await waitFor(async () => /Uploading/i.test((await rowState(page, name)) ?? ""), 15000, 200);
    await sleep(1500);
    check("M5", 'row says "Uploading" and the file is still being sent at refresh', sawUploading && !createSent, (await rowState(page, name)) ?? "no row");
    await page.reload(); await sleep(3000);
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
    check("M5", "after mid-upload refresh: row still shows", await shows(page, name), (await rowState(page, name)) ?? "");
    const ok = await waitFor(async () => serverFile(name) !== null, 120000, 2000);
    check("M5", "upload completes after refresh", ok && sha(serverFile(name)) === sha(readFileSync(p)));
    await sleep(3000);
    check("M5", "exactly one copy on server", !serverList().some((n) => n.startsWith("m5-refresh-mid (")));
    await ctx.close();
  },
  async M5b() { // known limit (#1519): the server creates the file but its answer never reaches the page
    const name = "m5b-lost-create.bin"; davDelete(name); davDelete("m5b-lost-create (1).bin");
    const p = makeFile(name, 1024 * 1024);
    const { ctx, page } = await session();
    let dropped = false;
    await page.route("**/api/v1/jmap", async (route) => {
      const body = route.request().postData() ?? "";
      if (!dropped && /FileNode\/set/.test(body) && /"create"/.test(body)) {
        dropped = true;
        await route.fetch(); // the server creates the file ...
        await route.abort("connectionreset"); // ... and the page only sees a dropped connection
        return;
      }
      await route.continue();
    });
    await upload(page, [p]);
    await waitFor(async () => dropped, 20000, 100);
    // The uploader retries after 30 s.
    await waitFor(async () => serverList().some((n) => n.startsWith("m5b-lost-create (")), 50000, 2000);
    await sleep(3000);
    const copies = serverList().filter((n) => n.startsWith("m5b-lost-create"));
    known("M5b", `lost create response leaves ${copies.length} cop${copies.length === 1 ? "y" : "ies"} (PR "Known limits"; #1519)`, JSON.stringify(copies));
    await ctx.close();
  },
  async M6() { // two tabs
    const name = "m6-two-tabs.bin"; davDelete(name); const p = makeFile(name, 3 * 1024 * 1024);
    const { ctx, page } = await session();
    const tabB = await ctx.newPage(); await tabB.goto(`${APP}/drive`); await sleep(4000);
    await ctx.setOffline(true);
    await upload(page, [p]); await sleep(2000);
    check("M6", "tab B shows tab A's queued file", await waitFor(async () => shows(tabB, name), 10000), (await rowState(tabB, name)) ?? "");
    await ctx.setOffline(false);
    const ok = await waitFor(async () => serverFile(name) !== null, 60000, 1000);
    await sleep(5000);
    check("M6", "uploaded once (no copy from the other tab)", ok && !serverList().some((n) => n.startsWith("m6-two-tabs (")));
    await ctx.close();
  },
  async M7() { // name conflict keeps both
    const name = "m7-conflict.txt"; davDelete(name); davDelete("m7-conflict (1).txt");
    davPut(name, "original\n"); const p = `${DIR}/${name}`; writeFileSync(p, "new upload\n");
    const { ctx, page } = await session();
    await upload(page, [p]);
    const ok = await waitFor(async () => serverFile("m7-conflict (1).txt") !== null, 20000);
    check("M7", "conflict creates 'm7-conflict (1).txt'", ok);
    check("M7", "original untouched", serverFile(name)?.toString() === "original\n");
    await ctx.close();
  },
  async M8() { // offline upload, close tab, reopen online
    const name = "m8-closed-tab.txt"; davDelete(name); const p = makeFile(name);
    const { ctx, page } = await session();
    await ctx.setOffline(true);
    await upload(page, [p]); await sleep(2000);
    await page.close();
    await ctx.setOffline(false);
    const again = await ctx.newPage(); await again.goto(`${APP}/drive`);
    const ok = await waitFor(async () => serverFile(name) !== null, 60000, 1000);
    check("M8", "queued upload goes through after reopening", ok);
    await ctx.close();
  },
  async M9() { // sign out wipes queue
    const name = "m9-signout.txt"; davDelete(name); const p = makeFile(name);
    const { ctx, page } = await session();
    await ctx.setOffline(true);
    await upload(page, [p]); await sleep(2000);
    await ctx.setOffline(false);
    // sign out before the queue can drain: block uploads first
    await page.route("**/api/v1/jmap/upload/**", (r) => r.abort());
    await page.getByRole("button", { name: "Log out" }).first().click().catch(() => {});
    await page.waitForURL((u) => u.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => {});
    await page.unroute("**/api/v1/jmap/upload/**");
    await page.getByPlaceholder("yourname").fill("admin");
    await page.locator("input[type=password]").fill("storybook-dev");
    await page.keyboard.press("Enter");
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
    await page.goto(`${APP}/drive`); await sleep(10000);
    check("M9", "after sign-out and back in: queued file not uploaded", serverFile(name) === null);
    check("M9", "and not shown as waiting", !(await shows(page, name)));
    await ctx.close();
  },
};

for (const [id, fn] of Object.entries(cases)) {
  if (ONLY.length && !ONLY.includes(id)) continue;
  log("──", id);
  try { await fn(); } catch (e) { check(id, "script error", false, String(e).slice(0, 200)); }
}
await browser.close();
console.log("\nSUMMARY");
for (const r of results) console.log(`${r.ok === "KNOWN" ? "KNOWN" : r.ok ? "PASS" : "FAIL"}  ${r.id}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
