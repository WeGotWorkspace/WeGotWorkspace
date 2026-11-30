import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./helpers/live-test";
import { OWNER } from "./helpers/live-matrix";
import {
  decodingLinks,
  hintUsers,
  linkStats,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
  type LinkStats,
} from "./helpers/meet-video-stats";

/**
 * Manual measurement for #2463, skipped unless `WGW_MEET_MEASURE=1`: a docked
 * grid (default layout, sidebar and chat open, 1440 × 900) of 4 and 6 people,
 * once on the main build ("before") and once on this build ("after"), both on
 * the same API. It reports inbound and outbound kbps and encode and decode ms
 * per second per person, averaged over everyone in the call.
 *
 *   WGW_MEET_MEASURE=1 \
 *   WGW_MEET_MEASURE_BEFORE_URL=http://127.0.0.1:<main app port> \
 *   WGW_APPS_E2E_BASE_URL=http://127.0.0.1:<this app port> \
 *   pnpm --filter @wgw/apps exec playwright test --config playwright.live.config.mjs \
 *     e2e/meet-video-hints-measure.spec.ts
 *
 * Optional: `WGW_MEET_MEASURE_DPR` (default 2), `WGW_MEET_MEASURE_SETTLE_S`
 * (default 15), `WGW_MEET_MEASURE_WINDOW_S` (default 20), and
 * `WGW_MEET_MEASURE_OUT` for the JSON reports (default
 * `test-results/meet-video-hints`). A fake camera file can be passed with the
 * usual Chromium flag through `WGW_MEET_FAKE_VIDEO` (a `.y4m` path).
 */

const MEASURE = process.env.WGW_MEET_MEASURE === "1";
const BEFORE_URL = process.env.WGW_MEET_MEASURE_BEFORE_URL;
const DPR = Number(process.env.WGW_MEET_MEASURE_DPR ?? 2);
const SETTLE_MS = Number(process.env.WGW_MEET_MEASURE_SETTLE_S ?? 15) * 1000;
const WINDOW_MS = Number(process.env.WGW_MEET_MEASURE_WINDOW_S ?? 20) * 1000;
const OUT = process.env.WGW_MEET_MEASURE_OUT ?? path.join("test-results", "meet-video-hints");
const FAKE_VIDEO = process.env.WGW_MEET_FAKE_VIDEO;
const VIEWPORT = { width: 1440, height: 900 };

test.skip(!MEASURE, "manual measurement: set WGW_MEET_MEASURE=1");
test.describe.configure({ mode: "serial" });
test.use({
  storageState: { cookies: [], origins: [] },
  actionTimeout: 15_000,
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      ...(FAKE_VIDEO ? [`--use-file-for-fake-video-capture=${FAKE_VIDEO}`] : []),
    ],
  },
});

type Row = {
  label: string;
  people: number;
  outKbps: number;
  inKbps: number;
  encodeMsPerS: number;
  decodeMsPerS: number;
  freezes: number;
  sentHeights: number[];
  receivedHeights: number[];
  params: Array<LinkStats["params"]>;
  tiles: Array<{ w: number; h: number }>;
};

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: number[]) => (values.length ? sum(values) / values.length : 0);
const round = (value: number) => Math.round(value * 10) / 10;

/** One call of `users`, each on its own build; stats over the measured window. */
async function measureCall(
  browser: Parameters<typeof openCallTab>[0],
  users: readonly string[],
  baseURLs: ReadonlyArray<string | undefined>,
  label: string,
): Promise<{ row: Row; links: LinkStats[][]; tabs: CallTab[] }> {
  const channelId = await teamChannel(`e2e-hint-measure-${Date.now().toString(36)}`, users);
  const tabs: CallTab[] = [];
  for (const [index, user] of users.entries()) {
    tabs.push(
      await openCallTab(browser, user, channelId, {
        baseURL: baseURLs[index],
        viewport: VIEWPORT,
        dpr: DPR,
      }),
    );
  }
  await startCall(tabs);
  for (const tab of tabs) {
    await expect
      .poll(() => decodingLinks(tab.page), { timeout: 120_000, message: `${tab.user} links` })
      .toBe(users.length - 1);
  }
  await tabs[0]?.page.waitForTimeout(SETTLE_MS);
  const before = await Promise.all(tabs.map((tab) => linkStats(tab.page)));
  const startedAt = Date.now();
  await tabs[0]?.page.waitForTimeout(WINDOW_MS);
  const after = await Promise.all(tabs.map((tab) => linkStats(tab.page)));
  const seconds = (Date.now() - startedAt) / 1000;

  const perPerson = after.map((links, index) => {
    const earlier = before[index] ?? [];
    const delta = (pick: (link: LinkStats) => number) =>
      sum(
        links.map((link) => {
          const was = earlier.find((other) => other.local === link.local);
          return was ? pick(link) - pick(was) : 0;
        }),
      );
    return {
      outKbps: (delta((l) => l.out?.bytes ?? 0) * 8) / seconds / 1000,
      inKbps: (delta((l) => l.in?.bytes ?? 0) * 8) / seconds / 1000,
      encodeMsPerS: (delta((l) => l.out?.encodeTime ?? 0) * 1000) / seconds,
      decodeMsPerS: (delta((l) => l.in?.decodeTime ?? 0) * 1000) / seconds,
      freezes: delta((l) => l.in?.freezes ?? 0),
    };
  });
  const tiles = await tabs[1]!.page.evaluate(() =>
    [...document.querySelectorAll(".meet-peer-tile")].map((node) => {
      const rect = node.getBoundingClientRect();
      return { w: Math.round(rect.width), h: Math.round(rect.height) };
    }),
  );
  const row: Row = {
    label,
    people: users.length,
    outKbps: round(mean(perPerson.map((p) => p.outKbps))),
    inKbps: round(mean(perPerson.map((p) => p.inKbps))),
    encodeMsPerS: round(mean(perPerson.map((p) => p.encodeMsPerS))),
    decodeMsPerS: round(mean(perPerson.map((p) => p.decodeMsPerS))),
    freezes: sum(perPerson.map((p) => p.freezes)),
    sentHeights: after.flat().map((link) => link.out?.height ?? 0),
    receivedHeights: after.flat().map((link) => link.in?.height ?? 0),
    params: after.flat().map((link) => link.params),
    tiles,
  };
  return { row, links: after, tabs };
}

async function closeAll(tabs: readonly CallTab[]): Promise<void> {
  for (const tab of tabs) await tab.context.close();
}

function report(name: string, rows: Row[]): void {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ dpr: DPR, rows }, null, 2));
  const lines = [
    `| ${name} (dpr ${DPR}) | out kbps | in kbps | encode ms/s | decode ms/s | freezes |`,
    "|---|---|---|---|---|---|",
    ...rows.map(
      (row) =>
        `| ${row.label} | ${row.outKbps} | ${row.inKbps} | ${row.encodeMsPerS} | ${row.decodeMsPerS} | ${row.freezes} |`,
    ),
  ];
  console.log(lines.join("\n"));
  test.info().annotations.push({ type: name, description: lines.join("\n") });
}

for (const people of [4, 6]) {
  test(`docked grid of ${people}: before and after`, async ({ browser }) => {
    test.setTimeout(15 * 60_000);
    const users = [OWNER, ...(await hintUsers(people - 1))];
    const rows: Row[] = [];
    if (BEFORE_URL) {
      const before = await measureCall(
        browser,
        users,
        users.map(() => BEFORE_URL),
        "before",
      );
      await closeAll(before.tabs);
      rows.push(before.row);
    }
    const after = await measureCall(
      browser,
      users,
      users.map(() => undefined),
      "after",
    );
    await closeAll(after.tabs);
    rows.push(after.row);
    report(`docked-${people}`, rows);
    expect(after.row.freezes, "no freeze in the measured window").toBe(0);
  });
}

test("a peer on the main build keeps today's parameters", async ({ browser }) => {
  test.skip(!BEFORE_URL, "needs WGW_MEET_MEASURE_BEFORE_URL (a main build on the same API)");
  test.setTimeout(10 * 60_000);
  const users = [OWNER, ...(await hintUsers(3))];
  // The owner runs main and sends no hints; the other three run this build.
  const call = await measureCall(
    browser,
    users,
    users.map((_, index) => (index === 0 ? BEFORE_URL : undefined)),
    "mixed",
  );
  try {
    const [oldTab, ...newTabs] = call.links;
    const today = { scale: 2, maxBitrate: 500_000, maxFramerate: 24 };
    // The main build ignores the hints it receives: every link sends today's profile.
    for (const link of oldTab ?? []) expect(link.params).toMatchObject(today);
    for (const links of newTabs) {
      const toOld = links.filter((link) =>
        (oldTab ?? []).some((other) => other.local === link.remote),
      );
      expect(toOld, "one link to the main-build peer").toHaveLength(1);
      // No hint from the main-build receiver: today's parameters on that link.
      expect(toOld[0]?.params).toMatchObject(today);
      expect(toOld[0]?.params?.active).not.toBe(false);
    }
    report("mixed-4", [call.row]);
    expect(call.row.freezes).toBe(0);
  } finally {
    await closeAll(call.tabs);
  }
});
