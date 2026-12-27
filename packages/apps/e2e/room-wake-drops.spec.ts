import { execFileSync } from "node:child_process";
import {
  chromium,
  expect,
  test,
  type Browser,
  type BrowserServer,
  type CDPSession,
} from "./helpers/live-test";
import { DEFAULT_GOVERNOR_OPTIONS } from "../src/lib/traffic/request-governor";
import { liveBellTiming } from "./helpers/bell-cadence-live";
import type { Tab } from "./helpers/live-matrix";
import { dropMesh } from "./helpers/mesh-spy";
import {
  commentsPanel,
  leadRepliesInDoc,
  openTaskDetail,
  openWakeWorld,
  percentile,
  seenAt,
  watchForText,
  type Person,
  type Receiver,
  type WakeWorld,
} from "./helpers/room-wake-world";

/**
 * Peer-drop cells of #2983 (Epic #2980 spec section 5): while one browser drops out, room wakes
 * must lose no change, delay none by more than one bell interval, and the dropped browser must
 * not make extra requests when it returns. The writer drops in some cells, a receiver in
 * others; the guest and the collaborator are among the receivers.
 *
 * The bound is read from the running install's bell, as the browser reads it (`retry:` and the
 * slow class in `X-WGW-Bell-Cadence`, #2984): the longest interval of a visible tab (a held mesh
 * link, or a user idle for a while, which the receivers in these cells become) plus one pull.
 * On `shared` that is the 15 s slow class.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

type Who = "lead" | Receiver;
const PULL_MS = 1_500;
/**
 * One token of the worker's traffic governor (#2291). A `/changes` pull is in its background
 * class, shared with the room polls; while the writer's links flap, the receiver's mesh polls
 * its rooms and the pull can wait for a token (#2983). Only the flap cell allows for it.
 */
const GOVERNOR_WAIT_MS = 60_000 / DEFAULT_GOVERNOR_OPTIONS.backgroundPerMinute;
const DROP_MS = Number(process.env.WGW_ROOM_WAKE_DROP_MS ?? 40_000);
const WRITE_EVERY_MS = 5_000;
/** The window before the drop and after it that the request counts compare. */
const RATE_WINDOW_MS = 30_000;

type Drop = { restore: () => Promise<void> };

type Cell = {
  mode: string;
  victim: Who;
  /** Who writes during the cell; the lead unless the lead is the one hung. */
  writer: "lead" | "mate";
  /** The victim has a browser of its own (its processes get stopped). */
  ownBrowser?: boolean;
  drop: (world: WakeWorld, ctx: { server: BrowserServer | null }) => Promise<Drop>;
  /** Extra delay this cell allows on top of one bell interval and one pull. */
  slackMs?: number;
};

function processTree(pid: number): number[] {
  const all = [pid];
  for (let i = 0; i < all.length; i += 1) {
    let out = "";
    try {
      out = execFileSync("pgrep", ["-P", String(all[i])], { encoding: "utf8" });
    } catch {
      continue;
    }
    for (const line of out.split("\n")) {
      const child = Number(line.trim());
      if (child > 0 && !all.includes(child)) all.push(child);
    }
  }
  return all;
}

function signal(pids: readonly number[], name: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch {
      // gone already
    }
  }
}

function tabsOf(world: WakeWorld, who: Who): Tab[] {
  switch (who) {
    case "lead":
      return [world.leadChannel, world.leadTask, world.leadDoc];
    case "mate":
      return [world.mateTask];
    case "collaborator":
      return [world.collaboratorTask];
    case "guest":
      return [world.guestDoc];
  }
}

/** Closes the tabs' peer connections now and every `everyMs` until stopped. */
function keepCut(tabs: readonly Tab[], everyMs: number, active: () => boolean = () => true) {
  const cut = () => {
    if (!active()) return;
    for (const tab of tabs) void dropMesh(tab).catch(() => 0);
  };
  cut();
  const timer = setInterval(cut, everyMs);
  return () => clearInterval(timer);
}

const CELLS: Cell[] = [
  {
    mode: "tab-close",
    victim: "mate",
    writer: "lead",
    drop: async (world) => {
      await world.mateTask.close();
      return {
        restore: async () => {
          world.mateTask = (await world.people.mate.context.newPage()) as Tab;
          await openTaskDetail(world.mateTask, world.taskTitle);
        },
      };
    },
  },
  {
    // The writer's tab that holds the Project room goes for good; it keeps writing from Tasks.
    mode: "tab-close",
    victim: "lead",
    writer: "lead",
    drop: async (world) => {
      await world.leadChannel.close();
      return { restore: async () => {} };
    },
  },
  {
    mode: "sleep",
    victim: "collaborator",
    writer: "lead",
    ownBrowser: true,
    drop: async (_world, { server }) => {
      const pids = processTree(server!.process().pid!);
      signal(pids, "SIGSTOP");
      return { restore: async () => signal(pids, "SIGCONT") };
    },
  },
  {
    mode: "sleep",
    victim: "guest",
    writer: "lead",
    ownBrowser: true,
    drop: async (_world, { server }) => {
      const pids = processTree(server!.process().pid!);
      signal(pids, "SIGSTOP");
      return { restore: async () => signal(pids, "SIGCONT") };
    },
  },
  {
    // The writer and relay hangs with its links still up; the mate writes meanwhile.
    mode: "js-pause",
    victim: "lead",
    writer: "mate",
    drop: async (world) => {
      const sessions: CDPSession[] = [];
      for (const tab of tabsOf(world, "lead")) {
        const cdp = await tab.context().newCDPSession(tab);
        await cdp.send("Debugger.enable");
        void cdp.send("Debugger.pause").catch(() => {});
        sessions.push(cdp);
      }
      return {
        restore: async () => {
          for (const cdp of sessions) await cdp.send("Debugger.resume").catch(() => {});
        },
      };
    },
  },
  {
    mode: "offline",
    victim: "guest",
    writer: "lead",
    drop: async (world) => {
      const cdp = await world.guestDoc.context().newCDPSession(world.guestDoc);
      await cdp.send("Network.enable");
      const conditions = { latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
      await cdp.send("Network.emulateNetworkConditions", { offline: true, ...conditions });
      const stop = keepCut([world.guestDoc], 500);
      return {
        restore: async () => {
          stop();
          await cdp.send("Network.emulateNetworkConditions", { offline: false, ...conditions });
        },
      };
    },
  },
  {
    // The mate is cut off from everyone else; both sides keep their own bell.
    mode: "split",
    victim: "mate",
    writer: "lead",
    drop: async (world) => {
      const stop = keepCut([world.mateTask], 500);
      return { restore: async () => stop() };
    },
  },
  {
    // The writer's links drop 3 s of every 6 s.
    mode: "flap",
    victim: "lead",
    writer: "lead",
    slackMs: GOVERNOR_WAIT_MS,
    drop: async (world) => {
      const started = Date.now();
      const stop = keepCut(
        tabsOf(world, "lead"),
        500,
        () => Math.floor((Date.now() - started) / 3_000) % 2 === 0,
      );
      return { restore: async () => stop() };
    },
  },
];

type Write = { text: string; at: number; kind: "task" | "doc"; writer: Who };

async function writeTaskComment(world: WakeWorld, writer: "lead" | "mate", text: string) {
  const tab = writer === "lead" ? world.leadTask : world.mateTask;
  const done = tab.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/threads\/task\/[^/]+\/entries$/.test(new URL(response.url()).pathname),
  );
  await commentsPanel(tab).locator(".ProseMirror").click();
  await tab.keyboard.type(text);
  await tab.keyboard.press("Enter");
  expect((await done).status()).toBeLessThan(300);
  return Date.now();
}

/** Who should see a write, with the tab that shows it. */
function receiversOf(world: WakeWorld, write: Write): { who: Who; tab: () => Tab }[] {
  if (write.kind === "doc") return [{ who: "guest", tab: () => world.guestDoc }];
  const all: { who: Who; tab: () => Tab }[] = [
    { who: "lead", tab: () => world.leadTask },
    { who: "mate", tab: () => world.mateTask },
    { who: "collaborator", tab: () => world.collaboratorTask },
  ];
  return all.filter((receiver) => receiver.who !== write.writer);
}

function requestsBetween(person: Person, from: number, to: number): number {
  return person.requests.filter((request) => request.at >= from && request.at < to).length;
}

for (const cell of CELLS) {
  test(`${cell.mode}, ${cell.victim} drops: no change lost, none later than one bell interval`, async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    let server: BrowserServer | null = null;
    let own: Browser | null = null;
    if (cell.ownBrowser) {
      server = await chromium.launchServer({ headless: true });
      own = await chromium.connect(server.wsEndpoint());
    }
    const world = await openWakeWorld(browser, {
      browserFor: own ? { [cell.victim]: own } : {},
    });
    let restored = false;
    const bell = await liveBellTiming();
    const bound = bell.intervalMs + PULL_MS + (cell.slackMs ?? 0);
    let drop: Drop | null = null;
    try {
      const victim = world.people[cell.victim];
      await world.leadTask.waitForTimeout(20_000);
      const writes: Write[] = [];
      const late: string[] = [];
      const delays: number[] = [];
      let dropAt = Number.POSITIVE_INFINITY;
      let backAt = Number.POSITIVE_INFINITY;
      const dropped = (who: Who) => who === cell.victim && Date.now() < backAt && dropAt < backAt;
      const write = async (kind: "task" | "doc", text: string) => {
        const w: Write = { text, at: 0, kind, writer: cell.writer };
        const watched = receiversOf(world, w).filter((receiver) => !dropped(receiver.who));
        for (const receiver of watched) await watchForText(receiver.tab(), text);
        w.at =
          kind === "task"
            ? await writeTaskComment(world, cell.writer, text)
            : await leadRepliesInDoc(world, text);
        writes.push(w);
        // Everyone not dropped: within one bell interval of the write.
        for (const receiver of watched) {
          const tab = receiver.tab();
          let at: number | null = null;
          await expect
            .poll(async () => (at = await seenAt(tab, text)), {
              timeout: bound + 2_000,
              intervals: [100],
            })
            .not.toBeNull()
            .catch(() => {});
          const ms = at === null ? null : at - w.at;
          if (ms === null || ms > bound) {
            // What the receiver did around the write, to tell a slow bell from a slow pull.
            const person = world.people[receiver.who];
            const around = (list: number[]) =>
              list.filter((t) => t >= w.at - 6_000 && t <= w.at + 12_000).map((t) => t - w.at);
            const trail = person.requests
              .filter(
                (r) =>
                  r.at >= w.at - 1_000 && r.at <= w.at + 12_000 && !r.path.includes("/events/"),
              )
              .map((r) => `+${r.at - w.at} ${r.path}`);
            late.push(
              `${text} → ${receiver.who}: ${ms ?? "never"} (bell reads ${around(person.reads).join(",")}; ${trail.join(", ")})`,
            );
          }
          if (ms !== null) delays.push(ms);
        }
      };

      // Before: one change of each kind, as a baseline.
      await write("task", `before ${cell.mode} ${world.run}`);
      if (cell.writer === "lead") await write("doc", `before doc ${cell.mode} ${world.run}`);

      dropAt = Date.now();
      drop = await cell.drop(world, { server });
      const dropEnd = dropAt + DROP_MS;
      let n = 0;
      while (Date.now() < dropEnd - WRITE_EVERY_MS) {
        await world.leadTask.waitForTimeout(WRITE_EVERY_MS);
        await write("task", `during ${cell.mode} ${world.run} ${n}`);
        if (cell.writer === "lead" && cell.victim !== "lead") {
          await write("doc", `during doc ${cell.mode} ${world.run} ${n}`);
        }
        n += 1;
      }
      await world.leadTask.waitForTimeout(Math.max(0, dropEnd - Date.now()));
      await drop.restore();
      restored = true;
      backAt = Date.now();
      await world.leadTask.waitForTimeout(WRITE_EVERY_MS);
      await write("task", `after ${cell.mode} ${world.run}`);

      // The victim, once back: every change it missed shows, within one interval of its return.
      const victimMissed: string[] = [];
      for (const w of writes.filter((x) => x.at >= dropAt && x.at < backAt)) {
        const receiver = receiversOf(world, w).find((r) => r.who === cell.victim);
        if (!receiver) continue;
        const tab = receiver.tab();
        // A thread folds older replies away; open them, as a reader would.
        const shown = async () => {
          const earlier = tab.getByRole("button", { name: /^Show \d+ earlier repl/ });
          if (await earlier.count().catch(() => 0))
            await earlier
              .first()
              .click()
              .catch(() => {});
          return await tab
            .evaluate((text) => document.body.innerText.includes(text), w.text)
            .catch(() => false);
        };
        await expect
          .poll(shown, { timeout: bound + 10_000, intervals: [200] })
          .toBe(true)
          .catch(() => victimMissed.push(w.text));
      }

      // No storm from the victim: its requests after the drop against before it.
      const before = requestsBetween(victim, dropAt - RATE_WINDOW_MS, dropAt);
      const after = requestsBetween(victim, backAt, backAt + RATE_WINDOW_MS);
      const during = requestsBetween(victim, dropAt, backAt);

      const summary =
        `${cell.mode} (${cell.victim} drops, ${cell.writer} writes): ${writes.length} changes, ` +
        `delay p50 ${percentile(delays, 50)} / p95 ${percentile(delays, 95)} / max ${Math.max(...delays)} ms; ` +
        `bound ${bound} ms (bell ${bell.intervalMs}, slow class ${bell.slowClassMs ?? "none"}); ` +
        `late ${late.length}; victim missed ${victimMissed.length}; ` +
        `victim requests ${before} in 30 s before, ${during} during, ${after} in 30 s after`;
      test.info().annotations.push({ type: "drop", description: summary });
      console.log(`[room-wake-drops] ${summary}`);
      if (late.length) console.log(`[room-wake-drops] late: ${late.join("; ")}`);
      if (victimMissed.length) {
        const trail = victim.requests
          .filter((request) => request.at >= backAt - 2_000)
          .map((request) => `+${request.at - backAt} ${request.path}`);
        console.log(`[room-wake-drops] victim requests from its return: ${trail.join(", ")}`);
        const page = await world.people[cell.victim].context.pages()[0];
        const state = await page
          ?.evaluate(() => ({
            reply: Boolean(document.querySelector('[placeholder="Reply…"], [aria-label="Reply…"]')),
            text: document.body.innerText.slice(-1500),
          }))
          .catch((error: unknown) => ({ reply: false, text: String(error) }));
        console.log(`[room-wake-drops] victim page: ${JSON.stringify(state)}`);
      }

      expect(late, "changes later than one bell interval").toEqual([]);
      expect(victimMissed, "changes the victim never got").toEqual([]);
      // One catch-up read and its pulls, not a burst: at most twice the quiet rate, plus the
      // reopen of a closed tab.
      expect(after, "victim requests after the drop").toBeLessThanOrEqual(before * 2 + 25);
    } finally {
      if (drop && !restored) await drop.restore().catch(() => {});
      await world.close();
      await own?.close().catch(() => {});
      await server?.close().catch(() => {});
    }
  });
}
