import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import {
  cleanUpCase,
  createList,
  createTask,
  ensureTasksTeam,
  openTasksTab,
  openUser,
  OWNER,
  serverTask,
  showAllTasks,
  type Tab,
} from "./helpers/tasks-matrix";

/**
 * #3215: a task's notes typed in one tab reach the server even when the typist closes
 * before saving: a remaining editor saves them. And a normal session sends no extra save.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const LIVE_MS = 15_000;
/** Past the quiet spell and a second tab's stagger (8 s + 3 s), with a margin. */
const PAST_QUIET_MS = 14_000;

async function openTask(tab: Tab, name: string): Promise<void> {
  await showAllTasks(tab);
  await tab.getByText(name, { exact: true }).first().click();
  await expect(tab.getByLabel("Notes", { exact: true })).toBeEditable({ timeout: LIVE_MS });
}

function notes(tab: Tab) {
  return tab.getByLabel("Notes", { exact: true });
}

/** The app sends a PUT as a POST with a method override header. */
function trackTextSaves(page: Page): string[] {
  const saves: string[] = [];
  page.on("request", (request) => {
    if (!/\/api\/v1\/tasks\/items\/[^/]+\/text(\?|$)/.test(request.url())) return;
    const method = request.headers()["x-http-method-override"] ?? request.method();
    if (method === "PUT") saves.push(request.url());
  });
  return saves;
}

async function setUp(browser: Parameters<typeof openUser>[0], id: string) {
  await ensureTasksTeam();
  const listId = await createList(`L ${id}`);
  const task = await createTask(listId, `Orphan ${id}`);
  const events: string[] = [];
  const contexts: BrowserContext[] = [
    await openUser(browser, OWNER),
    await openUser(browser, OWNER),
  ];
  const [a, b] = await Promise.all([
    openTasksTab(contexts[0], "owner-a", events),
    openTasksTab(contexts[1], "owner-b", events),
  ]);
  const aSaves = trackTextSaves(a);
  const bSaves = trackTextSaves(b);
  await openTask(a, task.title);
  await openTask(b, task.title);
  return { task, contexts, a, b, aSaves, bSaves };
}

test("a remaining editor saves the notes a peer left unsaved", async ({ browser }) => {
  const id = `orp${Date.now().toString(36)}`;
  let contexts: BrowserContext[] = [];
  try {
    const s = await setUp(browser, id);
    contexts = s.contexts;
    const token = `TOKEN-${id}`;
    await notes(s.a).click();
    await notes(s.a).pressSequentially(token);
    await expect(notes(s.b)).toHaveValue(token, { timeout: LIVE_MS });

    // Closed like a real tab close, before A's own save went out.
    await s.a.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    expect(s.aSaves).toEqual([]);
    await s.contexts[0].close();

    await expect
      .poll(async () => (await serverTask(s.task.id))?.description ?? "", { timeout: 25_000 })
      .toContain(token);
    await expect(s.b.getByRole("dialog")).toHaveCount(0);
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    await cleanUpCase(id);
  }
});

test("no extra save: the typist saved and stays open", async ({ browser }) => {
  const id = `orq${Date.now().toString(36)}`;
  let contexts: BrowserContext[] = [];
  try {
    const s = await setUp(browser, id);
    contexts = s.contexts;
    const token = `SAVED-${id}`;
    await notes(s.a).click();
    await notes(s.a).pressSequentially(token);
    await expect(notes(s.b)).toHaveValue(token, { timeout: LIVE_MS });
    await expect
      .poll(async () => (await serverTask(s.task.id))?.description ?? "", { timeout: LIVE_MS })
      .toContain(token);

    await s.b.waitForTimeout(PAST_QUIET_MS);
    expect(s.bSaves).toEqual([]);
  } finally {
    for (const context of contexts) await context.close().catch(() => undefined);
    await cleanUpCase(id);
  }
});
