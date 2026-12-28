// Offline writes for two tasks go out as one Task/set (#3170), and a stale
// etag refuses only its own task (live app and API).
import { expect, test } from "./helpers/live-test";
import {
  cleanUpCase,
  conflictDialog,
  converge,
  createList,
  createTask,
  openTasksTab,
  openUser,
  OWNER,
  patchTask,
  serverState,
  setTabOffline,
  sleep,
  tabCache,
  waitForTasks,
  type Tab,
} from "./helpers/tasks-matrix";

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

type JmapCall = [string, Record<string, unknown>, string];

/** The method calls of a JMAP request the app sent; empty for any other request. */
function jmapCalls(postData: string | null, url: string, method: string): JmapCall[] {
  if (method !== "POST" || !new URL(url).pathname.endsWith("/api/v1/jmap")) return [];
  try {
    return (JSON.parse(postData ?? "{}") as { methodCalls?: JmapCall[] }).methodCalls ?? [];
  } catch {
    return [];
  }
}

function row(tab: Tab, title: string) {
  return tab.locator(".tasks-list-row").filter({
    has: tab.locator(".list-item__title").getByText(title, { exact: true }),
  });
}

test("two queued tasks · one Task/set · the stale one conflicts", async ({ browser }) => {
  const id = Array.from({ length: 6 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join("");
  const events: string[] = [];
  const context = await openUser(browser, OWNER);
  try {
    const listId = await createList(`M ${id}`);
    const t1 = (await createTask(listId, `T1 ${id}`)).id;
    const t2 = (await createTask(listId, `T2 ${id}`)).id;
    const a = await openTasksTab(context, "A", events);
    const b = await openTasksTab(context, "B", events);
    expect(await converge([a, b], id, 30_000), "both tabs hold the tasks").toEqual({});

    await setTabOffline(a, true);
    await row(a, `T1 ${id}`).getByRole("checkbox", { name: "Mark complete" }).click();
    await sleep(1_000);
    await row(a, `T2 ${id}`).locator(".list-item__button").click();
    const detail = a.locator(".tasks-detail-view");
    await detail.getByRole("textbox", { name: "Task name" }).fill(`T2 ${id} mine`);
    await sleep(2_500);
    // Another session changes T2, so the queued etag for it is stale.
    await patchTask(t2, { title: `T2 ${id} theirs` });
    await expect
      .poll(async () => (await tabCache(a, id)).outbox, { message: "both writes are queued" })
      .toEqual(["update", "update"]);

    const sets: JmapCall[][] = [];
    a.on("request", (request) => {
      const calls = jmapCalls(request.postData(), request.url(), request.method());
      if (calls.some(([name]) => name === "Task/set")) sets.push(calls);
    });
    await setTabOffline(a, false);

    await expect
      .poll(async () => (await serverState(id)).tasks.find((t) => t.id === t1)?.status, {
        message: "T1 is completed on the server",
        timeout: 30_000,
      })
      .toBe("completed");
    const batches = sets.filter((calls) =>
      calls.some(([name, args]) => {
        const update = (args.update as Record<string, unknown> | undefined) ?? {};
        return name === "Task/set" && t1 in update && t2 in update;
      }),
    );
    expect(batches, "one Task/set updates both tasks").toHaveLength(1);
    await expect
      .poll(async () => (await tabCache(b, id)).tasks.find((t) => t.id === t1)?.status, {
        message: "tab B shows T1 completed",
        timeout: 30_000,
      })
      .toBe("completed");
    await expect(conflictDialog(a), "T2 conflicts").toBeVisible({ timeout: 15_000 });
    await expect(conflictDialog(a).getByText(`T1 ${id}`)).toHaveCount(0);

    await a.reload();
    await waitForTasks(a);
    const cache = await tabCache(a, id);
    expect(cache.outbox, "only T2's write is still queued").toHaveLength(1);
    expect(cache.tasks.find((t) => t.id === t1)?.status, "T1 stays completed").toBe("completed");
  } finally {
    await context.close().catch(() => undefined);
    await cleanUpCase(id);
  }
});
