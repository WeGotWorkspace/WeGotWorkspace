// Local only (not committed): #1780 Drive inbound sync on an account with >500 files.
// Needs the `big-1726` folder (1012 files) in admin's Drive.
import { expect, test, type Page } from "@playwright/test";
import { E2E_PASSWORD, E2E_USERNAME } from "./helpers/notes-live";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9261";
const DB = `wgw-offline-${E2E_USERNAME}`;
const TOKEN_KEY = "drive:file-node-sync-state";
const BIG = `users/${E2E_USERNAME}/big-1726`;
const basicAuth = `Basic ${Buffer.from(`${E2E_USERNAME}:${E2E_PASSWORD}`).toString("base64")}`;

async function dav(
  method: string,
  path: string,
  init: { body?: string; destination?: string } = {},
) {
  const headers: Record<string, string> = { Authorization: basicAuth };
  if (init.destination) headers.Destination = `${API}/files/${init.destination}`;
  const res = await fetch(`${API}/files/${path}`, { method, headers, body: init.body });
  return res;
}

type DbSnapshot = { token: string | null; rows: Array<{ id: string; nodeId?: string }> };

async function snapshot(page: Page): Promise<DbSnapshot> {
  return page.evaluate(
    async ({ db, key }) => {
      const open = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(db);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const read = <T>(store: string, op: (s: IDBObjectStore) => IDBRequest): Promise<T> =>
        new Promise((resolve, reject) => {
          if (!open.objectStoreNames.contains(store)) return resolve(undefined as T);
          const req = op(open.transaction(store).objectStore(store));
          req.onsuccess = () => resolve(req.result as T);
          req.onerror = () => reject(req.error);
        });
      const meta = await read<{ value: string } | undefined>("meta", (s) => s.get(key));
      const rows =
        (await read<Array<{ id: string; nodeId?: string }>>("drive_entries", (s) => s.getAll())) ??
        [];
      open.close();
      return { token: meta?.value ?? null, rows: rows.map(({ id, nodeId }) => ({ id, nodeId })) };
    },
    { db: DB, key: TOKEN_KEY },
  );
}

function watch(page: Page) {
  const failures: string[] = [];
  const getSizes: number[] = [];
  const tooLarge: string[] = [];
  page.on("console", (msg) => {
    if (msg.text().includes("[drive-inbound] FileNode sync failed")) failures.push(msg.text());
  });
  page.on("request", (req) => {
    const body = req.postData();
    if (req.method() !== "POST" || !body?.includes("FileNode/get")) return;
    try {
      const parsed = JSON.parse(body) as { methodCalls: Array<[string, { ids?: unknown }]> };
      for (const [name, args] of parsed.methodCalls) {
        if (name === "FileNode/get" && Array.isArray(args.ids)) getSizes.push(args.ids.length);
      }
    } catch {
      // not JSON
    }
  });
  page.on("response", async (res) => {
    const body = res.request().postData() ?? "";
    // Only direct gets by id. A folder listing's query+get (#ids) is allowed one
    // requestTooLarge: #1726 then fetches the ids in chunks.
    if (
      res.request().method() !== "POST" ||
      !body.includes("FileNode/get") ||
      body.includes("#ids")
    )
      return;
    const text = await res.text().catch(() => "");
    if (text.includes("requestTooLarge")) tooLarge.push(text.slice(0, 200));
  });
  return { failures, getSizes, tooLarge };
}

async function waitForToken(page: Page, previous: string | null): Promise<DbSnapshot> {
  let last: DbSnapshot = { token: null, rows: [] };
  await expect
    .poll(
      async () => {
        last = await snapshot(page);
        return last.token !== null && last.token !== previous;
      },
      { timeout: 180_000, intervals: [1000] },
    )
    .toBe(true);
  return last;
}

test("inbound sync on an account with >500 files writes node ids and applies a rename and a delete", async ({
  page,
}) => {
  // Fresh copy of the fixture data before each run; no setup writes here.
  const seen = watch(page);
  await page.goto("/drive");

  // 1. First sync on a fresh device: every file counts as created.
  const first = await waitForToken(page, null);
  const bigRows = first.rows.filter((row) => row.id.startsWith(`${BIG}/`));
  const withId = bigRows.filter((row) => row.nodeId);
  console.log("first sync", {
    token: first.token,
    totalRows: first.rows.length,
    bigRows: bigRows.length,
    bigRowsWithNodeId: withId.length,
    getSizes: seen.getSizes,
  });
  expect(seen.failures).toEqual([]);
  expect(seen.tooLarge).toEqual([]);
  expect(Math.max(...seen.getSizes)).toBeLessThanOrEqual(500);
  expect(seen.getSizes.filter((size) => size === 500).length).toBeGreaterThanOrEqual(2);
  expect(bigRows.length).toBe(1012);
  expect(withId.length).toBe(1012);
  const renamedId = first.rows.find((row) => row.id === `${BIG}/file-0001.txt`)?.nodeId;
  const deletedId = first.rows.find((row) => row.id === `${BIG}/file-0002.txt`)?.nodeId;
  expect(renamedId).toBeTruthy();
  expect(deletedId).toBeTruthy();

  // 2. Changes made elsewhere (a desktop WebDAV client), then reopen the app.
  expect(
    (await dav("MOVE", `${BIG}/file-0001.txt`, { destination: `${BIG}/renamed-0001.txt` })).ok,
  ).toBe(true);
  expect((await dav("DELETE", `${BIG}/file-0002.txt`)).ok).toBe(true);
  await page.reload();
  const second = await waitForToken(page, first.token);
  console.log("second sync", { token: second.token, getSizes: seen.getSizes });
  expect(seen.failures).toEqual([]);
  const byPath = new Map(second.rows.map((row) => [row.id, row.nodeId]));
  expect(byPath.get(`${BIG}/renamed-0001.txt`)).toBe(renamedId);
  expect(byPath.has(`${BIG}/file-0001.txt`)).toBe(false);
  expect(byPath.has(`${BIG}/file-0002.txt`)).toBe(false);
  expect(second.rows.filter((row) => row.nodeId === renamedId)).toHaveLength(1);
});
