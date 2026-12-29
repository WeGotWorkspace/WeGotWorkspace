import { writeNewTask } from "./tasks-jmap";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { expect } from "./live-test";
import { api, chatMessageId, openUser, passwordFor, type Tab } from "./live-matrix";
import { recordPushRequests, spyOnMesh } from "./mesh-spy";
import { revealTask, showAllTasks, waitForTasks } from "./tasks-matrix";
import { collaboratorWorld, ok, openGuest } from "./project-collaborators";
import {
  createInviteBody,
  createShareBody,
  createdInvite,
  createdShare,
  FILE_SHARE_JMAP_PATH,
} from "./file-shares-jmap";
import { getProject } from "./projects-jmap";

/**
 * Room wakes from the apps (#2983), with four people:
 * - the lead (Team member) writes. Their browser holds the Team room, the Project room (a tab
 *   on the Project channel) and the document's collab room;
 * - the mate (Team member) holds only the Team room;
 * - the collaborator (#2841, external) holds only the Project room;
 * - the guest (#2840, invited to one file) holds only that document's collab room.
 *
 * Works on a production preview build: everything goes through the app's UI or the API.
 */

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const APP = process.env.WGW_APPS_E2E_BASE_URL ?? "http://127.0.0.1:5173";

export type Receiver = "mate" | "collaborator" | "guest";

export type Person = {
  context: BrowserContext;
  /** Start times of the browser's bell reads (`jmap/events`). */
  reads: number[];
  /** Every request the browser made: start time and path. */
  requests: { at: number; path: string }[];
};

export type WakeWorld = {
  run: string;
  lead: string;
  mate: string;
  collaborator: string;
  guest: string;
  projectId: string;
  taskId: string;
  taskTitle: string;
  docPath: string;
  people: Record<"lead" | Receiver, Person>;
  /** The lead's tabs: the Project channel (holds the Project room), the task, the document. */
  leadChannel: Tab;
  leadTask: Tab;
  leadDoc: Tab;
  mateTask: Tab;
  collaboratorTask: Tab;
  guestDoc: Tab;
  close(): Promise<void>;
};

function watch(context: BrowserContext): Person {
  const reads = recordPushRequests(context);
  const requests: { at: number; path: string }[] = [];
  context.on("request", (request) => {
    if (request.serviceWorker()) return;
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) requests.push({ at: Date.now(), path: url.pathname });
  });
  return { context, reads, requests };
}

/** A Drive file written as `user` over WebDAV (the lead owns the Project folder's Team). */
async function putFileAs(user: string, apiPath: string, content: string): Promise<void> {
  const encoded = apiPath
    .replace(/^\/+/, "")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const response = await fetch(`${API}/files/${encoded}`, {
    method: "PUT",
    headers: {
      Authorization: `Basic ${Buffer.from(`${user}:${passwordFor(user)}`).toString("base64")}`,
      "Content-Type": "text/markdown",
    },
    body: content,
  });
  if (!response.ok) throw new Error(`PUT ${apiPath}: ${response.status} ${await response.text()}`);
}

/** Shares the file, invites a guest by email and accepts the invite; returns their token. */
async function inviteGuest(
  browser: Browser,
  owner: string,
  apiPath: string,
  run: string,
): Promise<{ username: string; accessToken: string }> {
  const share = createdShare(
    await ok(
      api(
        owner,
        "POST",
        FILE_SHARE_JMAP_PATH,
        createShareBody(owner, { path: apiPath, kind: "member", defaultAccess: "view" }),
      ),
    ),
  );
  const invited = createdInvite(
    await ok(
      api(
        owner,
        "POST",
        FILE_SHARE_JMAP_PATH,
        createInviteBody(owner, share.id, `guest-${run}@outside.example`, "edit"),
      ),
    ),
  );
  const token = /#token=([a-f0-9]{64})/.exec(invited.inviteLink ?? "")?.[1];
  if (!token) throw new Error(`no invite link: ${invited.inviteLink}`);
  const accepting = await browser.newContext();
  try {
    const accepted = await accepting.request.post(`${API}/api/v1/auth/guest-invitations/accept`, {
      data: { token, displayName: `Gus ${run}` },
    });
    expect(accepted.ok(), await accepted.text()).toBeTruthy();
    const body = (await accepted.json()) as { username: string; access_token: string };
    return { username: body.username, accessToken: body.access_token };
  } finally {
    await accepting.close();
  }
}

async function guestContext(browser: Browser, accessToken: string): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: APP,
    storageState: { cookies: [], origins: [] },
    viewport: { width: 1400, height: 900 },
  });
  await context.addInitScript((access) => {
    localStorage.setItem("wgw.api.access_token", access);
    localStorage.setItem("wgw.api.session_kind", "member");
  }, accessToken);
  return context;
}

async function newTab(context: BrowserContext, url: string): Promise<Tab> {
  const page = (await context.newPage()) as Tab;
  await page.goto(url);
  return page;
}

export const commentsPanel = (tab: Page) => tab.getByRole("region", { name: "Comments" });

/** Opens the task's detail view (the comments panel shows under it). */
export async function openTaskDetail(tab: Tab, title: string): Promise<void> {
  await tab.goto("/tasks");
  await waitForTasks(tab);
  await showAllTasks(tab);
  await expect.poll(() => revealTask(tab, title), { timeout: 60_000 }).toBe(true);
  await tab
    .locator(".tasks-list-row")
    .filter({ has: tab.locator(".list-item__title").getByText(title, { exact: true }) })
    .locator(".list-item__button")
    .click();
  await expect(commentsPanel(tab)).toBeVisible({ timeout: 20_000 });
}

/** Opens the document and the popover of its one comment. */
export async function openDocComment(tab: Tab, docPath: string, anchor: string): Promise<void> {
  await tab.goto(`/docs?file=${encodeURIComponent(docPath.replace(/^\/+/, ""))}`);
  await expect(tab.locator(".ProseMirror")).toContainText(anchor, { timeout: 60_000 });
  const dot = tab.getByRole("button", { name: "Open comment" }).first();
  await expect(dot).toBeVisible({ timeout: 30_000 });
  await dot.click();
  await expect(tab.getByRole("textbox", { name: "Reply…" })).toBeVisible({ timeout: 15_000 });
}

/** Installed once per tab: records when a text first shows anywhere on the page. */
export async function watchForText(tab: Tab, text: string): Promise<void> {
  await tab.evaluate((wanted) => {
    const w = window as unknown as { __seenAt?: Record<string, number> };
    const seen = (w.__seenAt ??= {});
    const check = () => {
      if (seen[wanted] === undefined && document.body.innerText.includes(wanted)) {
        seen[wanted] = Date.now();
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    check();
  }, text);
}

export function seenAt(tab: Tab, text: string): Promise<number | null> {
  return tab
    .evaluate(
      (wanted) =>
        (window as unknown as { __seenAt?: Record<string, number> }).__seenAt?.[wanted] ?? null,
      text,
    )
    .catch(() => null);
}

/** The lead types a comment under the task (the app's own write path). */
export async function leadCommentsOnTask(world: WakeWorld, text: string): Promise<number> {
  const done = world.leadTask.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/threads\/task\/[^/]+\/entries$/.test(new URL(response.url()).pathname),
  );
  const panel = commentsPanel(world.leadTask);
  await panel.locator(".ProseMirror").click();
  await world.leadTask.keyboard.type(text);
  await world.leadTask.keyboard.press("Enter");
  expect((await done).status()).toBeLessThan(300);
  return Date.now();
}

/** The lead replies in the document's comment (the app's own write path). */
export async function leadRepliesInDoc(
  world: WakeWorld,
  text: string,
  tab: Tab = world.leadDoc,
): Promise<number> {
  const done = tab.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/files\/threads\/[^/]+\/replies$/.test(new URL(response.url()).pathname),
  );
  const input = tab.getByRole("textbox", { name: "Reply…" });
  await input.fill(text);
  await input.press("Enter");
  expect((await done).status()).toBeLessThan(300);
  return Date.now();
}

export async function openWakeWorld(
  browser: Browser,
  options: {
    init?: (context: BrowserContext) => Promise<void>;
    /** A browser of its own for one person (a cell that stops that browser's processes). */
    browserFor?: Partial<Record<"lead" | Receiver, Browser>>;
  } = {},
): Promise<WakeWorld> {
  const own = (who: "lead" | Receiver) => options.browserFor?.[who] ?? browser;
  const base = await collaboratorWorld();
  const { run, lead, mate, project } = base;
  const full = (await ok(getProject(lead, project.id))) as {
    resources: { taskListId: string; channelId: string; driveFolderPath: string };
  };
  const taskTitle = `Wake task ${run}`;
  const task = (await ok(
    writeNewTask({ taskListIds: { [full.resources.taskListId]: true }, title: taskTitle }, lead),
  )) as { id: string };
  const docPath = `${full.resources.driveFolderPath.replace(/\/+$/, "")}/Brief ${run}.md`;
  await putFileAs(lead, docPath, `# Brief\n\nWake anchor ${run}\n`);
  await ok(
    api(lead, "POST", `/files/threads?path=${encodeURIComponent(docPath)}`, {
      id: chatMessageId(),
      kind: "comment",
      body: `Start ${run}`,
      anchorText: `Wake anchor ${run}`,
    }),
  );
  const guest = await inviteGuest(browser, lead, docPath, run);

  const leadContext = await openUser(own("lead"), lead);
  const mateContext = await openUser(own("mate"), mate);
  const collaboratorContext = await openGuest(own("collaborator"), base.guest);
  const guestCtx = await guestContext(own("guest"), guest.accessToken);
  const contexts = [leadContext, mateContext, collaboratorContext, guestCtx];
  for (const context of contexts) {
    await context.addInitScript(spyOnMesh);
    await options.init?.(context);
  }
  const people = {
    lead: watch(leadContext),
    mate: watch(mateContext),
    collaborator: watch(collaboratorContext),
    guest: watch(guestCtx),
  };

  const leadChannel = await newTab(
    leadContext,
    `/meet/channels/${encodeURIComponent(full.resources.channelId)}`,
  );
  const leadTask = (await leadContext.newPage()) as Tab;
  const leadDoc = (await leadContext.newPage()) as Tab;
  const mateTask = (await mateContext.newPage()) as Tab;
  const collaboratorTask = (await collaboratorContext.newPage()) as Tab;
  const guestDoc = (await guestCtx.newPage()) as Tab;
  await openTaskDetail(leadTask, taskTitle);
  await openTaskDetail(mateTask, taskTitle);
  await openTaskDetail(collaboratorTask, taskTitle);
  await openDocComment(leadDoc, docPath, `Wake anchor ${run}`);
  await openDocComment(guestDoc, docPath, `Wake anchor ${run}`);

  return {
    run,
    lead,
    mate,
    collaborator: base.guest,
    guest: guest.username,
    projectId: project.id,
    taskId: task.id,
    taskTitle,
    docPath,
    people,
    leadChannel,
    leadTask,
    leadDoc,
    mateTask,
    collaboratorTask,
    guestDoc,
    close: async () => {
      for (const context of contexts) await context.close().catch(() => {});
    },
  };
}

/** p-th percentile (nearest rank) of a list of milliseconds. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** The first bell read at or after `at`, or null. */
export function firstReadAfter(reads: readonly number[], at: number): number | null {
  return reads.find((read) => read >= at) ?? null;
}
