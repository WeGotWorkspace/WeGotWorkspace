// One browser on the build before #3144 and one on this build, against this
// API (#3144). The old build sends and reads the kebab-case signal names
// (since-ack, ice-batch, yjs-sv, relay-hint, udp-blocked); this build sends
// the snake_case names and reads both. The server reads both and, until the
// removal release (#3146), speaks the old names.
//
// Meet: the two join one call and each plays the other's camera.
// Docs: the two edit one document over the mesh, then with no data channel at
// all (relay forced, no relay configured), so the edits travel through the
// collab mailbox and each side asks the other for its state under its own
// name for it (yjs-sv from the old build, yjs_sv from this one).
//
// Needs `WGW_SIGNAL_NAMES_OLD_APP_URL`: a build of main from before #3144,
// served on that URL against the same API (for example `vite preview` with
// the API proxy). Skipped without it.
import type { Request } from "@playwright/test";
import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import { openUser, OWNER, putDoc, removeQuietly, TEAMMATE } from "./helpers/docs-matrix";
import { docsUrlForFile } from "./helpers/docs-live";
import { deleteTeam, tilePlays } from "./helpers/meet-relay-tree";
import {
  hintUsers,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import { setRtcTestOverrides } from "./helpers/rtc-test-overrides";

const OLD_APP = process.env.WGW_SIGNAL_NAMES_OLD_APP_URL;

test.skip(!OLD_APP, "set WGW_SIGNAL_NAMES_OLD_APP_URL to a build from before #3144");
test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: "serial", timeout: 5 * 60_000 });

type Sent = { joinCaps: string[][]; types: string[] };

/** Records the caps each join advertises and the type of every signal this context sends. */
function recordSignals(context: BrowserContext): Sent {
  const sent: Sent = { joinCaps: [], types: [] };
  context.on("request", (request: Request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    const body = request.postDataJSON() as { caps?: string[]; type?: string } | null;
    if (/\/rooms\/[^/]+\/participants$/.test(path) && body?.caps) sent.joinCaps.push(body.caps);
    if (/\/rooms\/[^/]+\/events$/.test(path) && body?.type) sent.types.push(body.type);
  });
  return sent;
}

const flat = (sent: Sent) => sent.joinCaps.flat();

test("Meet: an old and a new build in one call each play the other's camera", async ({
  browser,
}) => {
  const [oldUser, newUser] = await hintUsers(2);
  const group = `e2e-names-${Date.now().toString(36)}`;
  const tabs: CallTab[] = [];
  try {
    const channelId = await teamChannel(group, [oldUser!, newUser!]);
    let oldSent: Sent | null = null;
    let newSent: Sent | null = null;
    const old = await openCallTab(browser, oldUser!, channelId, {
      baseURL: OLD_APP,
      beforeOpen: async (context) => {
        oldSent = recordSignals(context);
      },
    });
    tabs.push(old);
    const fresh = await openCallTab(browser, newUser!, channelId, {
      beforeOpen: async (context) => {
        newSent = recordSignals(context);
      },
    });
    tabs.push(fresh);

    await startCall([old, fresh]);
    await expect
      .poll(() => tilePlays(old.page, "Hint 2", "any"), {
        timeout: 90_000,
        message: "the old build plays the new build's camera",
      })
      .toBe(true);
    await expect
      .poll(() => tilePlays(fresh.page, "Hint 1", "any"), {
        timeout: 90_000,
        message: "the new build plays the old build's camera",
      })
      .toBe(true);

    // Each build spoke its own names, so this really was a mixed call.
    expect(flat(oldSent!)).toContain("since-ack");
    expect(flat(oldSent!)).not.toContain("since_ack");
    expect(flat(newSent!)).toContain("since_ack");
    expect(flat(newSent!)).not.toContain("since-ack");
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});

async function editorText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as
      | (HTMLElement & {
          editor?: {
            state: {
              doc: {
                textBetween: (from: number, to: number, sep: string) => string;
                content: { size: number };
              };
            };
          };
        })
      | null;
    const doc = root?.editor?.state.doc;
    return doc ? doc.textBetween(0, doc.content.size, "\n").replace(/\u00a0/g, " ") : "";
  });
}

async function typeAtEnd(page: Page, line: string): Promise<void> {
  const editor = page.locator(".ProseMirror[contenteditable='true']").first();
  await editor.waitFor({ timeout: 30_000 });
  await editor.click();
  await page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as
      (HTMLElement & { editor?: { commands: { focus: (at: "end") => boolean } } }) | null;
    root?.editor?.commands.focus("end");
  });
  await page.keyboard.press("Enter");
  await page.keyboard.type(line, { delay: 15 });
}

async function bothWays(a: Page, b: Page, stamp: string, label: string): Promise<void> {
  const fromOld = `Old ${label} ${stamp}`;
  await typeAtEnd(a, fromOld);
  await expect
    .poll(() => editorText(b), {
      timeout: 60_000,
      message: `${label}: new build sees the old line`,
    })
    .toContain(fromOld);
  const fromNew = `New ${label} ${stamp}`;
  await typeAtEnd(b, fromNew);
  await expect
    .poll(() => editorText(a), {
      timeout: 60_000,
      message: `${label}: old build sees the new line`,
    })
    .toContain(fromNew);
}

for (const lane of ["mesh", "mailbox"] as const) {
  test(`Docs: an old and a new build edit one document over the ${lane}`, async ({ browser }) => {
    const stamp = Date.now().toString(36);
    const apiPath = `/groups/team/e2e-signal-names-${lane}-${stamp}.md`;
    const owner = await openUser(browser, OWNER, { baseURL: OLD_APP });
    const teammate = await openUser(browser, TEAMMATE);
    try {
      if (lane === "mailbox") {
        // Relay only and no relay configured: no data channel ever opens.
        for (const context of [owner, teammate]) {
          await setRtcTestOverrides(context, { debug: false, forceRelay: true });
        }
      }
      const oldSent = recordSignals(owner);
      const newSent = recordSignals(teammate);
      await putDoc(OWNER, apiPath, "# Names\n\nShared intro.\n");
      const a = await owner.newPage();
      const b = await teammate.newPage();
      await a.goto(docsUrlForFile(apiPath));
      await b.goto(docsUrlForFile(apiPath));
      for (const page of [a, b]) {
        await expect(page.locator(".ProseMirror")).toContainText("Shared intro.", {
          timeout: 30_000,
        });
      }

      await bothWays(a, b, stamp, lane);

      expect(flat(oldSent)).toContain("ice-batch");
      expect(flat(newSent)).toContain("ice_batch");
      if (lane === "mailbox") {
        expect(oldSent.types).toContain("yjs-sv");
        expect(newSent.types).toContain("yjs_sv");
      }
    } finally {
      await removeQuietly(OWNER, [apiPath]);
      await Promise.all([owner.close(), teammate.close()]);
    }
  });
}
