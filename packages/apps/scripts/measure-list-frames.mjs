#!/usr/bin/env node
/**
 * One place to measure list performance (#1641 step d).
 *
 * Drives a real app build in headless Chromium and records every long animation
 * frame (LoAF, > 50 ms) from the first interaction of a scenario until 2.5 s after
 * its last one. Prints long frames / worst ms / total ms, and the page's DOM node
 * count and mounted list rows, per run.
 *
 * Usage (against a production build: `vite build && vite preview`, live API):
 *   node scripts/measure-list-frames.mjs --app notes --base-url http://127.0.0.1:4461 \
 *     --api-url http://127.0.0.1:9461 [--scenario all|open|scroll|keys|…] [--runs 3] [--cpu 4]
 *   Apps and their scenarios: notes (open, scroll, keys, type), contacts (open, scroll, keys, search),
 *   drive (open, scroll, keys, rename, search; `--drive-view grid|list`, `--drive-path "My Drive/…"`),
 *   tasks (open, scroll, keys, tick, type; `--tasks-list <list id>`),
 *   docs (Docs home All Docs: open, scroll, keys; `--docs-view grid|list`),
 *   chat (a DM's messages: open, scroll, receive; `--chat-dm <user>`, `--chat-newest "<text>"`).
 *
 * Each run uses a fresh browser context (no cache, no IndexedDB): a cold first visit.
 * Scenarios find rows by position on screen, never by DOM index, so the numbers
 * compare a list that keeps every row in the DOM with one that windows them.
 */
import { chromium } from "@playwright/test";
import { parseArgs } from "node:util";

const LONG_FRAME_MS = 50;
const TAIL_MS = 2500;
const KEY_DELAY_MS = 110;
const ROW_SELECTOR = "[data-list-item-id]";

const { values } = parseArgs({
  options: {
    app: { type: "string", default: "notes" },
    scenario: { type: "string", default: "all" },
    runs: { type: "string", default: "3" },
    cpu: { type: "string", default: "1" },
    "base-url": { type: "string", default: "http://127.0.0.1:4173" },
    "api-url": { type: "string", default: "http://127.0.0.1:9080" },
    username: { type: "string", default: process.env.WGW_E2E_USERNAME ?? "admin" },
    password: { type: "string", default: process.env.WGW_E2E_PASSWORD ?? "storybook-dev" },
    json: { type: "boolean", default: false },
    "drive-view": { type: "string", default: "list" },
    "drive-path": { type: "string", default: "My Drive/List bench" },
    "docs-view": { type: "string", default: "grid" },
    "tasks-list": { type: "string", default: "list-bench" },
    "chat-dm": { type: "string", default: "member" },
    "chat-newest": { type: "string", default: "Message 0997" },
  },
});

/** Starts the LoAF observer before any app code runs. */
function installFrameObserver() {
  window.__wgwLongFrames = [];
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__wgwLongFrames.push({ start: entry.startTime, duration: entry.duration });
      }
    }).observe({ type: "long-animation-frame", buffered: true });
  } catch {
    // No LoAF in this browser: the report says so (frames stay empty).
  }
}

async function tokenSession(apiUrl, username, password) {
  const response = await fetch(`${apiUrl}/api/v1/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) throw new Error(`Login failed (${response.status}): ${await response.text()}`);
  const tokens = await response.json();
  return tokens.access_token;
}

async function now(page) {
  return page.evaluate(() => performance.now());
}

async function framesBetween(page, from, to) {
  return page.evaluate(
    ({ from, to, min }) =>
      window.__wgwLongFrames.filter(
        (frame) =>
          frame.duration > min && frame.start + frame.duration >= from && frame.start <= to,
      ),
    { from, to, min: LONG_FRAME_MS },
  );
}

async function pageShape(page, rowSelector = ROW_SELECTOR) {
  return page.evaluate((rowSelector) => {
    const lists = Array.from(document.querySelectorAll("[data-workspace-list-rows]"));
    return {
      nodes: document.getElementsByTagName("*").length,
      rows: document.querySelectorAll(rowSelector).length,
      // Rows the windowed lists hold in all, mounted or not (`-` without one).
      listRows: lists.length
        ? lists.reduce(
            (sum, list) => sum + Number(list.getAttribute("data-workspace-list-rows")),
            0,
          )
        : "-",
    };
  }, rowSelector);
}

/** A client message id: 26 characters of Crockford base32, time first. */
function ulid() {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let time = Date.now();
  let head = "";
  for (let i = 0; i < 10; i += 1) {
    head = alphabet[time % 32] + head;
    time = Math.floor(time / 32);
  }
  let tail = "";
  for (let i = 0; i < 16; i += 1) tail += alphabet[Math.floor(Math.random() * 32)];
  return head + tail;
}

/** The DM's messages URL and headers, as the other person. */
async function dmPeerChannel() {
  const api = `${values["api-url"]}/api/v1`;
  const token = await tokenSession(values["api-url"], values["chat-dm"], values.password);
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const dm = await fetch(`${api}/chat/dms`, {
    method: "POST",
    headers,
    body: JSON.stringify({ principal: values.username }),
  });
  if (!dm.ok) throw new Error(`open DM: ${dm.status}`);
  const { id } = await dm.json();
  return { url: `${api}/chat/channels/${encodeURIComponent(id)}/messages`, headers };
}

/**
 * The start of the DM's newest message, as plain text. Runs of `receive` add
 * messages, and a windowed log does not mount old ones, so `--chat-newest` is
 * only the fallback.
 */
async function newestChatText() {
  const { url, headers } = await dmPeerChannel();
  const res = await fetch(url, { headers });
  if (!res.ok) return values["chat-newest"];
  const { list } = await res.json();
  const body = list?.at(-1)?.body;
  return body
    ? body
        .split(/[*_`[\]]/)[0]
        .trim()
        .slice(0, 40)
    : values["chat-newest"];
}

/** Posts a chat message as `--chat-dm` into its DM with the signed-in user. */
async function postAsDmPeer(body) {
  const { url, headers } = await dmPeerChannel();
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ id: ulid(), body }),
  });
  if (!res.ok) throw new Error(`post message: ${res.status}`);
}

/** The chat's scrolling message log. */
async function scrollChat(page, top) {
  await page.evaluate((top) => {
    const log = document.querySelector(".chat-message-list__scroll");
    if (log) log.scrollTop = top;
  }, top);
}

/** The scrolling element around the app's list rows. */
async function scrollList(page, top) {
  await page.evaluate(
    ({ rowSelector, top }) => {
      const row = document.querySelector(rowSelector);
      let node = row?.parentElement ?? null;
      while (
        node &&
        !(
          node.scrollHeight > node.clientHeight + 1 &&
          /auto|scroll/.test(getComputedStyle(node).overflowY)
        )
      ) {
        node = node.parentElement;
      }
      if (node) node.scrollTop = top;
    },
    { rowSelector: ROW_SELECTOR, top },
  );
}

/** Clicks the list row shown in the middle of the list's scroller. */
async function clickRowInMiddle(page) {
  const point = await page.evaluate((rowSelector) => {
    const row = document.querySelector(rowSelector);
    let node = row?.parentElement ?? null;
    while (
      node &&
      !(
        node.scrollHeight > node.clientHeight + 1 &&
        /auto|scroll/.test(getComputedStyle(node).overflowY)
      )
    ) {
      node = node.parentElement;
    }
    if (!node) return null;
    const box = node.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, ROW_SELECTOR);
  if (!point) throw new Error("No list scroller found");
  await page.mouse.click(point.x, point.y);
}

/** Scroll the list through its whole height in 20 steps. */
async function scrollThrough(page) {
  const start = await now(page);
  const total = await page.evaluate((rowSelector) => {
    const row = document.querySelector(rowSelector);
    let node = row?.parentElement ?? null;
    while (node && !(node.scrollHeight > node.clientHeight + 1)) node = node.parentElement;
    return node?.scrollHeight ?? 0;
  }, ROW_SELECTOR);
  for (let step = 1; step <= 20; step += 1) {
    await scrollList(page, (total * step) / 20);
    await page.waitForTimeout(100);
  }
  return { start, interactions: 20 };
}

/** Click the first row, then ArrowDown 30 times at typing speed. */
async function arrowDownThrough(page) {
  await page.locator(ROW_SELECTOR).first().click();
  await page.waitForTimeout(1000);
  const start = await now(page);
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(KEY_DELAY_MS);
  }
  return { start, interactions: 30 };
}

const APPS = {
  drive: {
    get path() {
      return `/drive?path=${encodeURIComponent(values["drive-path"])}`;
    },
    // An arrow function: Playwright serializes it into the page as written.
    init: (viewMode) => {
      localStorage.setItem("wgw.ui.drive.viewMode", viewMode);
    },
    get initArg() {
      return values["drive-view"];
    },
    async ready(page) {
      await page.locator(ROW_SELECTOR).first().waitFor({ timeout: 60_000 });
      await page.getByText("Loading folder…").waitFor({ state: "detached", timeout: 60_000 });
    },
    scenarios: {
      /** Cold open of a large folder: from navigation until the items have painted. */
      async open(page) {
        await APPS.drive.ready(page);
        return { start: 0, interactions: 1 };
      },
      /** Scroll the whole folder in 20 steps. */
      async scroll(page) {
        await APPS.drive.ready(page);
        await page.waitForTimeout(1500);
        return scrollThrough(page);
      },
      /** Select an item, then ArrowDown 30 times: the selection follows. */
      async keys(page) {
        await APPS.drive.ready(page);
        await page.waitForTimeout(1500);
        return arrowDownThrough(page);
      },
      /**
       * Rename an item near the top with F2: the folder re-renders with the new name
       * in place. Toggles between two names, so runs never depend on whether the
       * last run's write reached the server before its browser closed.
       */
      async rename(page) {
        await APPS.drive.ready(page);
        await page.waitForTimeout(1500);
        const names = ["File 0002", "File 0002 renamed"];
        const itemNamed = (name) =>
          page
            .locator(ROW_SELECTOR)
            .filter({ has: page.getByText(`${name}.csv`, { exact: true }) });
        const fromIndex = (await itemNamed(names[0]).count()) ? 0 : 1;
        const item = itemNamed(names[fromIndex]).first();
        // F2 renames the focused item. Focus it rather than click: near the top it
        // sits under the sticky heading, which would take the click.
        const hit = item.locator(".drive-tile__hit");
        await ((await hit.count()) ? hit : item).focus();
        const start = await now(page);
        await page.keyboard.press("F2");
        await page
          .getByRole("dialog")
          .getByRole("textbox")
          .first()
          .fill(names[1 - fromIndex]);
        await page.keyboard.press("Enter");
        await page.getByRole("dialog").waitFor({ state: "detached", timeout: 15_000 });
        await itemNamed(names[1 - fromIndex])
          .first()
          .waitFor({ timeout: 15_000 });
        return { start, interactions: 1 };
      },
      /** Type a search one letter at a time, then clear it. */
      async search(page) {
        await APPS.drive.ready(page);
        await page.waitForTimeout(1500);
        const search = page.getByPlaceholder("Search in Drive...");
        await search.click();
        const start = await now(page);
        await search.pressSequentially("fil", { delay: KEY_DELAY_MS * 3 });
        for (let i = 0; i < 3; i += 1) {
          await page.keyboard.press("Backspace");
          await page.waitForTimeout(KEY_DELAY_MS * 3);
        }
        return { start, interactions: 6 };
      },
    },
  },
  docs: {
    path: "/docs",
    init: (viewMode) => {
      localStorage.setItem("wgw.ui.docs.viewMode", viewMode);
    },
    get initArg() {
      return values["docs-view"];
    },
    async ready(page) {
      await page.locator(ROW_SELECTOR).first().waitFor({ timeout: 60_000 });
      await page.getByText("Loading documents…").waitFor({ state: "detached", timeout: 60_000 });
    },
    scenarios: {
      /** Cold open of All Docs: from navigation until the first page has painted. */
      async open(page) {
        await APPS.docs.ready(page);
        return { start: 0, interactions: 1 };
      },
      /**
       * Scroll to the end until every page has loaded (50 documents a page), so the
       * list grows to the whole account while it is scrolled.
       */
      async scroll(page) {
        await APPS.docs.ready(page);
        await page.waitForTimeout(1500);
        const start = await now(page);
        let steps = 0;
        while (steps < 60 && (await page.locator(".drive-browser-load-more").count()) > 0) {
          await page.evaluate(() => {
            const scroller = document.querySelector(".docs-home-pane__scroll");
            if (scroller) scroller.scrollTop = scroller.scrollHeight;
          });
          await page.waitForTimeout(300);
          steps += 1;
        }
        return { start, interactions: steps };
      },
      /** Select a document, then ArrowDown 30 times: the selection follows. */
      async keys(page) {
        await APPS.docs.ready(page);
        await page.waitForTimeout(1500);
        return arrowDownThrough(page);
      },
    },
  },
  contacts: {
    path: "/contacts",
    async ready(page) {
      await page.getByRole("button", { name: "New contact" }).first().waitFor({ timeout: 60_000 });
      await page.locator(ROW_SELECTOR).first().waitFor({ timeout: 60_000 });
      await page.getByLabel("Loading contacts…").waitFor({ state: "detached", timeout: 60_000 });
    },
    scenarios: {
      /** Cold open: from navigation until the list has painted and settled. */
      async open(page) {
        await APPS.contacts.ready(page);
        return { start: 0, interactions: 1 };
      },
      /** Scroll the whole book in 20 steps. */
      async scroll(page) {
        await APPS.contacts.ready(page);
        await page.waitForTimeout(1500);
        return scrollThrough(page);
      },
      /** Select a contact, then ArrowDown 30 times: each step opens that contact. */
      async keys(page) {
        await APPS.contacts.ready(page);
        await page.waitForTimeout(1500);
        return arrowDownThrough(page);
      },
      /** Type a search one letter at a time, then clear it: the list re-filters each time. */
      async search(page) {
        await APPS.contacts.ready(page);
        await page.waitForTimeout(1500);
        const search = page.getByPlaceholder("Search contacts...");
        await search.click();
        const start = await now(page);
        await search.pressSequentially("son", { delay: KEY_DELAY_MS * 3 });
        for (let i = 0; i < 3; i += 1) {
          await page.keyboard.press("Backspace");
          await page.waitForTimeout(KEY_DELAY_MS * 3);
        }
        return { start, interactions: 6 };
      },
    },
  },
  tasks: {
    get path() {
      return `/tasks/lists/${encodeURIComponent(values["tasks-list"])}`;
    },
    /** The list has painted and its row count stopped changing (the sync settled). */
    async ready(page) {
      await page.locator(ROW_SELECTOR).first().waitFor({ timeout: 60_000 });
      const total = () =>
        page.evaluate(() => {
          const list = document.querySelector("[data-workspace-list-rows]");
          return Number(
            list?.getAttribute("data-workspace-list-rows") ??
              document.querySelectorAll(".tasks-list-row").length,
          );
        });
      let last = -1;
      for (let stable = 0; stable < 3;) {
        const count = await total();
        stable = count === last ? stable + 1 : 0;
        last = count;
        await page.waitForTimeout(400);
      }
    },
    scenarios: {
      /** Cold open of a long list: from navigation until the tasks have painted. */
      async open(page) {
        await APPS.tasks.ready(page);
        return { start: 0, interactions: 1 };
      },
      /** Scroll the whole list in 20 steps. */
      async scroll(page) {
        await APPS.tasks.ready(page);
        await page.waitForTimeout(1500);
        return scrollThrough(page);
      },
      /** Select a task, then ArrowDown 30 times: each step opens that task. */
      async keys(page) {
        await APPS.tasks.ready(page);
        await page.waitForTimeout(1500);
        return arrowDownThrough(page);
      },
      /**
       * Tick the second task's circle: it plays its exit animation and leaves the
       * list. The task is reopened over the API after the run.
       */
      async tick(page) {
        await APPS.tasks.ready(page);
        await page.waitForTimeout(1500);
        const row = page.locator(".tasks-list-row").nth(1);
        const id = await row.locator(ROW_SELECTOR).getAttribute("data-list-item-id");
        const start = await now(page);
        await row.getByRole("checkbox").click();
        await page
          .locator(`${ROW_SELECTOR}[data-list-item-id="${id}"]`)
          .waitFor({ state: "detached", timeout: 15_000 });
        return {
          start,
          interactions: 1,
          restore: { id, patch: { progress: "needs-action" } },
        };
      },
      /** Open a task about 40 rows down and type 40 characters into its name. */
      async type(page) {
        await APPS.tasks.ready(page);
        await page.waitForTimeout(1500);
        await scrollList(page, 3000);
        await page.waitForTimeout(500);
        await clickRowInMiddle(page);
        const name = page.getByPlaceholder("Task name");
        await name.waitFor({ timeout: 15_000 });
        const title = await name.inputValue();
        const id = await page
          .locator(`${ROW_SELECTOR}[data-active="true"]`)
          .getAttribute("data-list-item-id");
        await name.click();
        await page.keyboard.press("End");
        await page.waitForTimeout(1500);
        const start = await now(page);
        await page.keyboard.type(" typing in a long list stays smooth ok", {
          delay: KEY_DELAY_MS,
        });
        return { start, interactions: 40, restore: id ? { id, patch: { title } } : undefined };
      },
    },
  },
  chat: {
    get path() {
      return `/meet/dms/${encodeURIComponent(values["chat-dm"])}`;
    },
    rowSelector: ".chat-message-list__scroll .chat-message",
    /** The whole channel has synced: its newest message is on screen. */
    async ready(page) {
      await page
        .getByText(await newestChatText(), { exact: false })
        .first()
        .waitFor({ timeout: 90_000 });
    },
    scenarios: {
      /** Cold open of a long DM: from navigation until the newest messages have painted. */
      async open(page) {
        await APPS.chat.ready(page);
        return { start: 0, interactions: 1 };
      },
      /** From the newest message, scroll up to the oldest in 20 steps. */
      async scroll(page) {
        await APPS.chat.ready(page);
        await page.waitForTimeout(1500);
        const start = await now(page);
        const total = await page.evaluate(
          () => document.querySelector(".chat-message-list__scroll")?.scrollHeight ?? 0,
        );
        for (let step = 1; step <= 20; step += 1) {
          await scrollChat(page, total * (1 - step / 20));
          await page.waitForTimeout(100);
        }
        return { start, interactions: 20 };
      },
      /** Five messages arrive from the other person, one a second, while at the newest. */
      async receive(page) {
        await APPS.chat.ready(page);
        await page.waitForTimeout(1500);
        const start = await now(page);
        const run = Date.now().toString(36);
        for (let n = 1; n <= 5; n += 1) {
          const body = `Arriving ${run} ${n}`;
          await postAsDmPeer(body);
          await page.getByText(body, { exact: true }).first().waitFor({ timeout: 30_000 });
          await page.waitForTimeout(1000);
        }
        return { start, interactions: 5 };
      },
    },
  },
  notes: {
    path: "/notes",
    async ready(page) {
      await page.getByRole("button", { name: "New note" }).waitFor({ timeout: 60_000 });
      await page.getByLabel("Loading notes…").waitFor({ state: "detached", timeout: 60_000 });
      await page.locator(ROW_SELECTOR).first().waitFor({ timeout: 60_000 });
    },
    scenarios: {
      /** Cold open: from navigation until the list has painted and settled. */
      async open(page) {
        await APPS.notes.ready(page);
        return { start: 0, interactions: 1 };
      },
      /** Scroll the whole list in 20 steps (a wheel flick through ~1000 rows). */
      async scroll(page) {
        await APPS.notes.ready(page);
        await page.waitForTimeout(1500);
        return scrollThrough(page);
      },
      /** Select a row, then ArrowDown 30 times at typing speed. */
      async keys(page) {
        await APPS.notes.ready(page);
        await page.waitForTimeout(1500);
        return arrowDownThrough(page);
      },
      /** Open a note about 40 rows down and type 40 characters in its body (#1714). */
      async type(page) {
        await APPS.notes.ready(page);
        await page.waitForTimeout(1500);
        await scrollList(page, 4000);
        await page.waitForTimeout(500);
        await clickRowInMiddle(page);
        const editor = page.locator(".ProseMirror");
        await editor.waitFor({ timeout: 15_000 });
        await editor.click();
        await page.keyboard.press("End");
        await page.waitForTimeout(1500);
        const start = await now(page);
        await page.keyboard.type("Typing in a long list stays smooth ok. ", {
          delay: KEY_DELAY_MS,
        });
        return { start, interactions: 40 };
      },
    },
  },
};

/**
 * Puts a task the scenario changed back, so every run starts from the same
 * list. `patch` is a JMAP Task patch (draft-ietf-jmap-tasks-07, #3170).
 */
async function restoreTask({ id, patch }, accessToken) {
  const res = await fetch(`${values["api-url"]}/api/v1/jmap`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:tasks"],
      methodCalls: [["Task/set", { accountId: values.username, update: { [id]: patch } }, "s"]],
    }),
  });
  if (!res.ok) throw new Error(`restore task ${id}: ${res.status} ${await res.text()}`);
  const [[name, result]] = (await res.json()).methodResponses;
  if (name === "error" || result.notUpdated?.[id]) {
    throw new Error(`restore task ${id}: ${JSON.stringify(result.notUpdated?.[id] ?? result)}`);
  }
}

async function runOnce(browser, app, scenarioName, accessToken) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(installFrameObserver);
  await context.addInitScript((token) => {
    if (!localStorage.getItem("wgw.api.access_token")) {
      localStorage.setItem("wgw.api.access_token", token);
      localStorage.setItem("wgw.api.session_kind", "member");
    }
  }, accessToken);
  if (app.init) await context.addInitScript(app.init, app.initArg);
  const page = await context.newPage();
  const cpu = Number(values.cpu);
  if (cpu > 1) {
    const session = await context.newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  }
  await page.goto(new URL(app.path, values["base-url"]).toString());
  const { start, restore } = await app.scenarios[scenarioName](page, {});
  const end = (await now(page)) + TAIL_MS;
  await page.waitForTimeout(TAIL_MS);
  const frames = await framesBetween(page, start, end);
  const shape = await pageShape(page, app.rowSelector);
  await context.close();
  if (restore) await restoreTask(restore, accessToken);
  const durations = frames.map((frame) => Math.round(frame.duration));
  return {
    longFrames: durations.length,
    worstMs: durations.length ? Math.max(...durations) : 0,
    totalMs: durations.reduce((sum, d) => sum + d, 0),
    ...shape,
  };
}

async function main() {
  const app = APPS[values.app];
  if (!app) throw new Error(`Unknown app "${values.app}". Known: ${Object.keys(APPS).join(", ")}`);
  const scenarios =
    values.scenario === "all" ? Object.keys(app.scenarios) : values.scenario.split(",");
  const accessToken = await tokenSession(values["api-url"], values.username, values.password);
  const browser = await chromium.launch();
  const results = [];
  try {
    for (const scenario of scenarios) {
      if (!app.scenarios[scenario]) throw new Error(`Unknown scenario "${scenario}"`);
      for (let run = 1; run <= Number(values.runs); run += 1) {
        const result = await runOnce(browser, app, scenario, accessToken);
        results.push({ app: values.app, scenario, run, cpu: Number(values.cpu), ...result });
        if (!values.json) {
          console.log(
            `${values.app} ${scenario} run ${run} (cpu ${values.cpu}x): ` +
              `${result.longFrames} / ${result.worstMs} / ${result.totalMs} ms ` +
              `(long frames / worst / total), ${result.nodes} nodes, ${result.rows} rows mounted ` +
              `of ${result.listRows} list rows`,
          );
        }
      }
    }
  } finally {
    await browser.close();
  }
  if (values.json) console.log(JSON.stringify(results, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
