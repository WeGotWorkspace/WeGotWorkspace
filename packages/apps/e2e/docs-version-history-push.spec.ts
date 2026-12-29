// The history panel follows the `FileVersion` push (#3225): a version named or renamed from
// another page of the same account shows in an open panel without a reload.
import type { BrowserContext, Page } from "playwright";
import { expect, test } from "./helpers/live-test";
import { docsUrlForFile } from "./helpers/docs-live";
import { putDoc, removeQuietly } from "./helpers/docs-matrix";
import { api, openUser, OWNER } from "./helpers/live-matrix";

test.describe.configure({ timeout: 180_000 });

const TEAM_ROOT = "/groups/team";
const USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:versions"];

async function nodeIdOf(fileName: string): Promise<string> {
  const session = (await api(OWNER, "GET", "/jmap/session")).json as {
    primaryAccounts: Record<string, string>;
  };
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:filenode"];
  const { json } = await api(OWNER, "POST", "/jmap", {
    using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:filenode"],
    methodCalls: [["FileNode/query", { accountId, filter: { name: fileName } }, "q0"]],
  });
  const ids = (json as { methodResponses: [string, { ids: string[] }][] }).methodResponses[0]![1]
    .ids;
  expect(ids).toHaveLength(1);
  return ids[0] as string;
}

async function setVersion(set: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await api(OWNER, "POST", "/jmap", {
    using: USING,
    methodCalls: [["FileVersion/set", { accountId: OWNER, ...set }, "s"]],
  });
  const [, args] =
    (res.json as { methodResponses?: [string, Record<string, unknown>][] })?.methodResponses?.[0] ??
    [];
  return args ?? {};
}

async function openDoc(context: BrowserContext, apiPath: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
  return page;
}

test("Doc: an open history panel shows a version named, then renamed, in another page", async ({
  browser,
}) => {
  const stamp = Date.now();
  const apiPath = `${TEAM_ROOT}/e2e-history-push-${stamp}.md`;
  const name = `named ${stamp}`;
  const renamed = `renamed ${stamp}`;
  await putDoc(OWNER, apiPath, "# Plan\n\nalpha beta\n");
  const context = await openUser(browser, OWNER);
  try {
    const nodeId = await nodeIdOf(apiPath.split("/").pop() as string);
    const pageA = await openDoc(context, apiPath);
    await openDoc(context, apiPath);

    await pageA.getByRole("button", { name: "Version history" }).click();
    const panel = pageA.getByRole("complementary", { name: "Version history" });
    await expect(panel).toBeVisible({ timeout: 30_000 });

    let versionId = "";
    await expect
      .poll(
        async () => {
          const args = await setVersion({ create: { named: { nodeId, name } } });
          const created = args.created as Record<string, { versionId?: string }> | undefined;
          versionId = created?.named?.versionId ?? "";
          return versionId !== "";
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await expect(panel.getByText(name)).toBeVisible({ timeout: 30_000 });

    await setVersion({ update: { [versionId]: { name: renamed } } });
    await expect(panel.getByText(renamed)).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText(name, { exact: true })).toHaveCount(0);
  } finally {
    await context.close();
    await removeQuietly(OWNER, [apiPath]);
  }
});
