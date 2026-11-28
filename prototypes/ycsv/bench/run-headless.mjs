// Spike 12: the same bench page in Playwright's headless Chromium (a foreground page, no
// background-tab throttling). Needs the bench server: vite --config bench/vite.config.ts --port 5196.
// Usage: node bench/run-headless.mjs [name] [plan]
import { chromium } from "playwright";

const name = process.argv[2] ?? "headless";
const sizes = [10000, 50000, 200000];
const variants = ["cell-num", "cell-bare", "col"];
const plan = process.argv[3] ?? Array.from({ length: 3 }, () => sizes.flatMap((n) => variants.map((v) => `${n}:${v}:time`))).flat().join(",");
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(`http://localhost:5196/?name=${name}&plan=${plan}`);
await page.waitForFunction(() => window.__done === true, null, { timeout: 3_600_000, polling: 2000 });
console.log(await page.evaluate(() => navigator.userAgent));
await browser.close();
