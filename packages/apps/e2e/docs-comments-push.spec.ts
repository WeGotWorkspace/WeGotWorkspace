// Docs comments arrive by push, with the poll as the backup (#2286, #3224).
//
// While the push stream is connected, an open document pulls its comment
// changes (ThreadEntry/queryChanges) on a `DocThread` or `ThreadEntry` push and
// does not poll. With push down, the 4 s poll takes over. The comments come
// from a second user the document is shared with, over JMAP.
import { DOCS_THREADS_POLL_MS } from "../src/docs-core/src/collab/use-docs-threads-source";
import { expect, test } from "./helpers/live-test";
import {
  docsUrlForFile,
  E2E_USERNAME,
  expectCommentInPopover,
  seedDocAtPath,
} from "./helpers/docs-live";
import { api, TEAMMATE } from "./helpers/live-matrix";
import { createShareBody, createdShare, FILE_SHARE_JMAP_PATH } from "./helpers/file-shares-jmap";
import { pushConnected } from "./helpers/mesh-spy";
import { callsThreadMethod, postThreadEntry } from "./helpers/threads-jmap";

const BODY = "Plan for the push check";

/** A comment from the second user, straight to the API. */
async function addComment(apiPath: string, text: string): Promise<void> {
  await postThreadEntry(
    "file",
    apiPath,
    { kind: "comment", body: text, anchorText: "push check" },
    TEAMMATE,
  );
}

test("a second user's comments reach an open document by push, and by the poll when push is down", async ({
  page,
  context,
}) => {
  test.setTimeout(150_000);
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const apiPath = `/users/${E2E_USERNAME}/Push comments ${run}.md`;
  await seedDocAtPath(apiPath, `${BODY}\n`);
  const shared = await api(
    E2E_USERNAME,
    "POST",
    FILE_SHARE_JMAP_PATH,
    createShareBody(E2E_USERNAME, {
      path: apiPath,
      kind: "member",
      defaultAccess: "view",
      shareWith: { [TEAMMATE]: { access: "edit" } },
    }),
  );
  expect(shared.status, JSON.stringify(shared.json)).toBeLessThan(300);
  createdShare(shared.json);

  let changesRequests = 0;
  page.on("request", (request) => {
    if (callsThreadMethod(request, "ThreadEntry/queryChanges", apiPath)) changesRequests += 1;
  });

  const connected = pushConnected(context);
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator(".ProseMirror")).toContainText(BODY, { timeout: 30_000 });
  await connected;

  // No 4 s polling while push is connected: at most the first-push pull.
  const before = changesRequests;
  await page.waitForTimeout(DOCS_THREADS_POLL_MS * 2 + 1_000);
  expect(changesRequests - before).toBeLessThanOrEqual(1);

  // The second user's comment arrives without a reload while the page does
  // not poll: only the push can bring it.
  await addComment(apiPath, `By push ${run}`);
  await expectCommentInPopover(page, `By push ${run}`, 15_000);

  // Push down: new event-stream requests fail, so the hub reports disconnected
  // after its failures and the poll starts. Wait for the first poll request.
  await context.route("**/jmap/events/**", (route) => route.abort());
  const afterPush = changesRequests;
  await expect
    .poll(() => changesRequests, { timeout: 60_000, intervals: [1_000] })
    .toBeGreaterThan(afterPush);

  await addComment(apiPath, `By poll ${run}`);
  await expectCommentInPopover(page, `By poll ${run}`, 15_000);
});
