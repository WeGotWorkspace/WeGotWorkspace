import { expect, test, type BrowserContext } from "./helpers/live-test";
import { openUser, OWNER, TEAMMATE } from "./helpers/live-matrix";
import type { Tab } from "./helpers/live-matrix";
import { meshConnections, meshOpen, spyOnMesh } from "./helpers/mesh-spy";

/**
 * A second tab on one account does not take the presence mesh from the first.
 *
 * Tab ids decide the principal tab (the smallest id wins). The first owner tab
 * gets ids that start with `f`, the second ones that start with `0`, so the
 * newcomer sorts first. It must still follow: the first tab keeps its peer
 * connections, the newcomer dials none, and the teammate keeps its channels.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/** Init script: every random UUID starts with the given character. */
function prefixUuids(prefix: string) {
  const original = crypto.randomUUID.bind(crypto);
  crypto.randomUUID = () =>
    `${prefix}${original().slice(1)}` as `${string}-${string}-${string}-${string}-${string}`;
}

test("a second tab on the same account leaves the mesh with the first", async ({ browser }) => {
  test.setTimeout(180_000);
  const contexts: BrowserContext[] = [];
  try {
    const mateContext = await openUser(browser, TEAMMATE);
    const ownerContext = await openUser(browser, OWNER);
    contexts.push(mateContext, ownerContext);
    await mateContext.addInitScript(spyOnMesh);
    await ownerContext.addInitScript(spyOnMesh);

    const mate = (await mateContext.newPage()) as Tab;
    await mate.goto("/meet");

    const tab1 = (await ownerContext.newPage()) as Tab;
    await tab1.addInitScript(prefixUuids, "f");
    await tab1.goto("/meet");

    const dot = mate.locator('.meet-direct-message-row [data-presence="online"]');
    await expect.poll(() => meshOpen(tab1), { timeout: 60_000 }).toBeGreaterThan(0);
    await expect(dot.first()).toBeVisible({ timeout: 60_000 });

    const before1 = await meshConnections(tab1);
    const beforeMate = await meshConnections(mate);
    const openBefore = await meshOpen(mate);

    const tab2 = (await ownerContext.newPage()) as Tab;
    await tab2.addInitScript(prefixUuids, "0");
    await tab2.goto("/meet");

    // Well past the election grace and a few ping intervals.
    await tab2.waitForTimeout(10_000);

    const after1 = await meshConnections(tab1);
    expect(after1.created, "tab 1 dialled again").toBe(before1.created);
    expect(after1.closed, "tab 1 closed a connection").toBe(before1.closed);
    expect((await meshConnections(tab2)).created, "tab 2 dialled").toBe(0);
    expect(await meshOpen(mate), "teammate opened more channels").toBe(openBefore);
    expect((await meshConnections(mate)).created, "teammate dialled again").toBe(
      beforeMate.created,
    );
    await expect(dot.first()).toBeVisible();
  } finally {
    for (const context of contexts) await context.close();
  }
});
