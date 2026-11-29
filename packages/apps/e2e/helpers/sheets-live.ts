// Helpers for the Sheets live specs: a spreadsheet file put on the server as a user, the
// app opened on it, and cells read and written the way a person does (name box, typing,
// Enter). Users and logins come from `live-matrix.ts`.
import { expect, type Locator, type Page } from "@playwright/test";
import { dav, readDoc } from "./docs-matrix";

export { openUser, OWNER, TEAMMATE } from "./live-matrix";
export { readDoc as readSheetFile } from "./docs-matrix";

/** The Team folder `wgw:dev-install` gives the owner and the teammate. */
export const TEAM_ROOT = "/groups/team";

type Column = { ref: string; type?: string };

/** A one-sheet `.ycsv` with a header row (ycsv-spec §2–§3). Values are written as given. */
export function ycsv(sheet: string, columns: Column[], rows: string[][]): string {
  const cols = columns
    .map((c) => `      - ref: ${c.ref}${c.type ? `\n        type: ${c.type}` : ""}`)
    .join("\n");
  const head = `---\nsheets:\n  - ref: ${sheet}\n    header: true\n    columns:\n${cols}\n---\n`;
  const csv = [columns.map((c) => c.ref), ...rows]
    .map((row) => row.map(csvField).join(","))
    .join("\n");
  return `${head}${csv}\n`;
}

const csvField = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

export async function putSheet(user: string, apiPath: string, text: string): Promise<void> {
  const res = await dav(user, "PUT", apiPath, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
    body: text,
  });
  if (!res.ok) throw new Error(`PUT ${apiPath}: ${res.status} ${await res.text()}`);
}

export async function removeSheet(user: string, apiPath: string): Promise<void> {
  await dav(user, "DELETE", apiPath).catch(() => undefined);
}

export function sheetsUrlForFile(apiPath: string): string {
  return `/sheets?file=${encodeURIComponent(apiPath.replace(/^\/+/, ""))}`;
}

/** Opens the spreadsheet and waits until its grid is ready for input. */
export async function openSheet(page: Page, apiPath: string): Promise<void> {
  await page.goto(sheetsUrlForFile(apiPath));
  await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("sheets-loading")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('[role="gridcell"]').first()).toBeVisible();
}

/** A data cell by its 1-based row and column (the header row and row numbers not counted). */
export function cellAt(page: Page, row: number, column: number): Locator {
  return page.locator(
    `[role="row"][aria-rowindex="${row + 1}"] [role="gridcell"][aria-colindex="${column + 1}"]`,
  );
}

/** What a cell shows. The active cell keeps its text in `data-text` (it hosts the editor). */
export async function shown(cell: Locator): Promise<string> {
  return cell.evaluate((el) => el.getAttribute("data-text") ?? el.textContent ?? "");
}

/** Moves the selection to a cell by its name (`prijs3`), as typed in the name box. */
export async function goTo(page: Page, name: string): Promise<void> {
  const box = page.getByTestId("namebox");
  await box.click();
  await box.fill(name);
  await box.press("Enter");
  await expect(box).toHaveValue(name);
}

/** Types into a cell by name and commits with Enter. */
export async function typeInto(page: Page, name: string, text: string): Promise<void> {
  await goTo(page, name);
  await page.keyboard.type(text, { delay: 10 });
  await page.keyboard.press("Enter");
}

/** Waits until the cell at row/column shows `text`. */
export async function expectShown(
  page: Page,
  row: number,
  column: number,
  text: string,
  timeout = 15_000,
): Promise<void> {
  await expect.poll(() => shown(cellAt(page, row, column)), { timeout }).toBe(text);
}

/** Waits until the server's file holds every line in `lines` (CSV rows as written). */
export async function expectFileHas(
  user: string,
  apiPath: string,
  lines: string[],
  timeout = 30_000,
): Promise<void> {
  await expect
    .poll(
      async () => {
        // Empty cells at the end of a row do not count: `hallo` matches `hallo,,`.
        const bare = (line: string) => line.replace(/,+$/, "");
        const text = (await readDoc(user, apiPath)) ?? "";
        const have = new Set(text.split("\n").map(bare));
        return lines.filter((line) => !have.has(bare(line)));
      },
      { timeout, message: `the file ${apiPath} holds ${lines.join(" / ")}` },
    )
    .toEqual([]);
}
