// Docs comments after an expired sync state (live app, #1930).
//
// When the server no longer knows the state the comment pull sends as
// `sinceQueryState` (expired, or from before a server reset), ThreadEntry/queryChanges
// answers `cannotCalculateChanges`; the open document then queries its comments
// once more and pulls on the fresh state, instead of never updating again until
// a reload. Push is the doorbell (#2286, #3224): each step adds a comment from
// the API session, and its push makes the page pull.
import { expect, test } from "./helpers/live-test";
import {
  docsUrlForFile,
  E2E_USERNAME,
  expectCommentInPopover,
  seedDocAtPath,
} from "./helpers/docs-live";
import { pushConnected } from "./helpers/mesh-spy";
import {
  callsThreadMethod,
  jmapCall,
  jmapResponseFor,
  queriesThread,
  postThreadEntry,
  type JmapInvocation,
} from "./helpers/threads-jmap";

const BODY = "Plan for the expired state check";

// The comment poll goes through the traffic governor in the service worker (#2291), and a
// worker's own requests are not routable. Without the worker the page's `fetch` is the
// request, so the route below sees every poll.
test.use({ serviceWorkers: "block" });

/** A comment from another session, straight to the API. */
async function addComment(apiPath: string, text: string): Promise<void> {
  await postThreadEntry(
    "file",
    apiPath,
    { kind: "comment", body: text, anchorText: "expired state" },
    E2E_USERNAME,
  );
}

test("comments added after the sync state expired still appear", async ({ page, context }) => {
  const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const apiPath = `/users/${E2E_USERNAME}/Expired comments ${run}.md`;
  await seedDocAtPath(apiPath, `${BODY}\n`);
  // A first comment gives the document a thread store with a real sync state.
  await addComment(apiPath, `Before the reset ${run}`);

  // The test marks the state the pull is on as expired. A pull on it reaches
  // the real API with a state the API cannot read, so the API answers
  // `cannotCalculateChanges` itself. The rewrite stops once the app has
  // started over (a fresh ThreadEntry/query of the whole thread, for its
  // state or its entries): from then on that state is valid again, even when
  // the fresh state has the same value.
  let expiredState: string | null = null;
  let resynced = false;
  // The state the next pull will send as `sinceQueryState`: the
  // `newQueryState` of the last answer to a pull.
  let nextSince: string | null = null;
  let expiredAnswers = 0;
  await page.route(
    (url) => url.pathname === "/api/v1/jmap",
    async (route) => {
      const request = route.request();
      const pull = jmapCall(request, "ThreadEntry/queryChanges");
      if (!pull || !callsThreadMethod(request, "ThreadEntry/queryChanges", apiPath)) {
        if (expiredState !== null && queriesThread(request, apiPath)) resynced = true;
        await route.fallback();
        return;
      }
      const since = pull.sinceQueryState as string | undefined;
      if (expiredState !== null && !resynced && since === expiredState) {
        const body = JSON.parse(request.postData() ?? "{}") as { methodCalls: JmapInvocation[] };
        for (const [name, args] of body.methodCalls) {
          if (name === "ThreadEntry/queryChanges") args.sinceQueryState = `expired-${since}`;
        }
        const response = await route.fetch({ postData: JSON.stringify(body) });
        const answer = jmapResponseFor(await response.json(), request, "ThreadEntry/queryChanges");
        if (answer?.name === "error" && answer.args.type === "cannotCalculateChanges") {
          expiredAnswers += 1;
        }
        await route.fulfill({ response });
        return;
      }
      const response = await route.fetch();
      if (response.ok()) {
        const answer = jmapResponseFor(await response.json(), request, "ThreadEntry/queryChanges");
        if (answer?.name === "ThreadEntry/queryChanges") {
          nextSince = answer.args.newQueryState as string;
        }
      }
      await route.fulfill({ response });
    },
  );

  const connected = pushConnected(context);
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator(".ProseMirror")).toContainText(BODY, { timeout: 30_000 });
  await expectCommentInPopover(page, `Before the reset ${run}`);
  await connected;

  // Push is the only doorbell: a comment from another session makes the page
  // pull. Ring until a pull on a state has been answered.
  for (let attempt = 1; nextSince === null; attempt += 1) {
    expect(attempt, "no pull on a sync state after a push").toBeLessThanOrEqual(4);
    const text = `Warm-up ${attempt} ${run}`;
    await addComment(apiPath, text);
    await expectCommentInPopover(page, text);
    await expect
      .poll(() => nextSince, { timeout: 8_000 })
      .not.toBeNull()
      .catch(() => undefined);
  }

  // Another session comments; its push sends the expired state, so only the
  // full reload after `cannotCalculateChanges` can bring that comment in.
  expiredState = nextSince;
  await addComment(apiPath, `After the reset ${run}`);
  await expectCommentInPopover(page, `After the reset ${run}`);
  expect(expiredAnswers).toBeGreaterThan(0);
  expect(resynced).toBe(true);

  // The fresh state keeps working: the next comment arrives on a normal pull.
  const answersBefore = expiredAnswers;
  await addComment(apiPath, `On the fresh state ${run}`);
  await expectCommentInPopover(page, `On the fresh state ${run}`);
  expect(expiredAnswers).toBe(answersBefore);
});
