import type { Request } from "@playwright/test";
import { expect, test } from "./helpers/live-test";
import { isJmapCall } from "./helpers/jmap-calls";
import { ADMIN_USING } from "./helpers/admin-settings";
import { api, OWNER } from "./helpers/live-matrix";
import { pushConnected, signedInContext, tokenFor } from "./helpers/notifications-live";

/**
 * The admin Search pane follows the `AdminJob` doorbell (#3231): with push healthy it sends no
 * `AdminJob/get` on a timer; a reindex started elsewhere by the same account rings, and the
 * open pane shows the finished result without a reload. A reload shows it again.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

type MethodResponse = [string, Record<string, unknown>, string];

async function jmap(methodCalls: unknown[]): Promise<MethodResponse[]> {
  const res = await api(OWNER, "POST", "/jmap", { using: ADMIN_USING, methodCalls });
  expect(res.status).toBe(200);
  return (res.json as { methodResponses: MethodResponse[] }).methodResponses;
}

async function lastResultMessage(): Promise<string | null> {
  const [[, got]] = await jmap([
    ["AdminJob/get", { accountId: OWNER, ids: ["search_reindex"] }, "0"],
  ]);
  const job = (got.list as { lastResult?: { message?: string } | null }[])[0];
  return job?.lastResult?.message ?? null;
}

test("the admin Search pane shows a reindex finished in another tab without polling", async ({
  browser,
}) => {
  const context = await signedInContext(browser, await tokenFor(OWNER));
  try {
    const tabA = await context.newPage();
    const jobReads: number[] = [];
    const onRequest = (request: Request) => {
      if (isJmapCall(request, "AdminJob/get")) jobReads.push(Date.now());
    };
    tabA.on("request", onRequest);

    const connected = pushConnected(context);
    await tabA.goto("/admin/search");
    await expect(tabA.getByRole("button", { name: "Rebuild" })).toBeVisible({ timeout: 30_000 });
    await connected;

    // The page's own first reads (and the ring a fresh stream answers with) come first; then
    // push is healthy and no job read follows on a timer.
    await tabA.waitForTimeout(3_000);
    jobReads.length = 0;
    await tabA.waitForTimeout(10_000);
    expect(jobReads, "AdminJob/get while nothing rang").toEqual([]);

    // The same account starts the reindex elsewhere (it runs inside the request).
    const [, created] = (
      await jmap([
        ["AdminJob/set", { accountId: OWNER, create: { job: { kind: "search_reindex" } } }, "0"],
      ])
    )[0];
    expect(created.notCreated, JSON.stringify(created)).toEqual({});

    await expect.poll(lastResultMessage, { timeout: 60_000 }).not.toBeNull();
    const message = (await lastResultMessage()) as string;

    // Tab A learns it from the ring, without a reload.
    await expect(tabA.getByText(message, { exact: false }).first()).toBeVisible({
      timeout: 30_000,
    });
    expect(jobReads.length, "AdminJob/get only after the ring").toBeGreaterThan(0);

    await tabA.reload();
    await expect(tabA.getByText(message, { exact: false }).first()).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    await context.close();
  }
});
