// A public-link guest opens a `.csv` from a shared folder (review of #2471): the file is shown
// and no collaboration request is refused with a 403.
import { expect, test } from "./helpers/live-test";
import { E2E_PASSWORD, E2E_USERNAME } from "./helpers/notes-live";
import { putDriveFile } from "./helpers/drive-seed";
import { createShareBody, createdShare, destroyShareBody } from "./helpers/file-shares-jmap";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const V1 = `${API}/api/v1`;

async function ownerToken(): Promise<string> {
  const response = await fetch(`${V1}/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: E2E_USERNAME, password: E2E_PASSWORD }),
  });
  expect(response.ok).toBe(true);
  return ((await response.json()) as { access_token: string }).access_token;
}

const basic = () => `Basic ${Buffer.from(`${E2E_USERNAME}:${E2E_PASSWORD}`).toString("base64")}`;

// A guest has no sign-in: no saved session from the live setup.
test.use({ storageState: { cookies: [], origins: [] } });

test("a guest opens a shared .csv without a refused collab request", async ({ page }) => {
  test.setTimeout(120_000);
  const folder = `e2e-guest-csv-${Date.now()}`;
  const mkcol = await fetch(`${API}/files/users/${E2E_USERNAME}/${folder}`, {
    method: "MKCOL",
    headers: { Authorization: basic() },
  });
  expect(mkcol.ok).toBe(true);
  await putDriveFile(
    `users/${E2E_USERNAME}/${folder}/data.csv`,
    new TextEncoder().encode("naam,aantal\nappel,3\n"),
    "text/csv",
  );
  const owner = await ownerToken();
  const jmap = (body: unknown) =>
    fetch(`${V1}/jmap`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const created = await jmap(
    createShareBody(E2E_USERNAME, {
      path: `/users/${E2E_USERNAME}/${folder}`,
      kind: "public",
      defaultAccess: "view",
    }),
  );
  expect(created.status).toBeLessThan(300);
  const share = createdShare(await created.json());
  try {
    const refused: string[] = [];
    page.on("response", (response) => {
      if (response.status() === 403 && /\/(files\/collaboration|rooms)\b/.test(response.url()))
        refused.push(response.url());
    });
    await page.goto(`/share/${share.publicToken}`);
    await page.getByRole("button", { name: "data.csv" }).dblclick();
    await expect(page.getByText("appel").first()).toBeVisible({ timeout: 30_000 });
    // No grid editor: a guest sees the file, not an editable sheet.
    await expect(page.getByTestId("namebox")).toHaveCount(0);
    expect(refused).toEqual([]);
  } finally {
    await jmap(destroyShareBody(E2E_USERNAME, share.id));
    await fetch(`${API}/files/users/${E2E_USERNAME}/${folder}`, {
      method: "DELETE",
      headers: { Authorization: basic() },
    });
  }
});
