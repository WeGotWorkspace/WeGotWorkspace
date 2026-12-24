import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { useEffect } from "react";
import { setColumnsHidden, setRowsHidden } from "@/sheets-core/src/model/ops";
import { docToText } from "@/sheets-core/src/model/file";
import {
  sheetHidden,
  sheetIds,
  sheetName,
  sheetParts,
  sheetsOf,
  partsOf,
} from "@/sheets-core/src/model/workbook";
import { SheetsWorkspace } from "@/sheets-core/src/sheets-workspace";
import { cellAt, centreOf, clickCell, expectCellText, MOD, nameBox } from "./sheet-play";
import { fileCells, useMockDoc, useWalkingPeer } from "./sheets-story-scope";

declare global {
  interface Window {
    __workspaceDoc?: import("yjs").Doc;
  }
}

function SheetsWorkspaceHarness({
  rowCount = 3000,
  settingsOpen = true,
  engine = "main",
  colleague = false,
  hiddenDemo = false,
  allSheetsHidden = false,
}: {
  /** Every sheet carries `hidden` (a file from Excel, or two people hiding the last two). */
  allSheetsHidden?: boolean;
  /** Columns hidden at the start, in the middle and at the end, and two runs of hidden rows. */
  hiddenDemo?: boolean;
  rowCount?: number;
  settingsOpen?: boolean;
  engine?: "main" | "worker";
  /** A colleague walking around the first sheet (remote carets). */
  colleague?: boolean;
}) {
  const doc = useMockDoc(rowCount);
  window.__workspaceDoc = doc;
  const peer = useWalkingPeer(doc, colleague);
  useEffect(() => {
    if (!hiddenDemo) return;
    const id = sheetIds(doc)[0] as string;
    const parts = sheetParts(doc, id)!;
    const cols = parts.colOrder.toArray();
    const rows = parts.rowOrder.toArray();
    const sheet = { doc, id };
    setColumnsHidden(sheet, [cols[0], cols[2], cols[3], cols[cols.length - 1]] as string[], true);
    setRowsHidden(sheet, [rows[3], rows[7], rows[8], ...rows.slice(14, 26)] as string[], true);
  }, [doc, hiddenDemo]);
  useEffect(() => {
    if (!allSheetsHidden) return;
    for (const id of sheetIds(doc))
      partsOf(sheetsOf(doc).get(id) as import("yjs").Map<unknown>).meta.set("hidden", true);
  }, [doc, allSheetsHidden]);
  return (
    <SheetsWorkspace
      doc={doc}
      defaultSettingsOpen={settingsOpen}
      engine={engine}
      awareness={colleague ? peer.awareness : undefined}
      user={colleague ? peer.user : undefined}
    />
  );
}

const meta = {
  title: "Features/Sheets/Workspace",
  component: SheetsWorkspaceHarness,
  parameters: { layout: "fullscreen", routerPath: "/sheets" },
} satisfies Meta<typeof SheetsWorkspaceHarness>;

export default meta;
type Story = StoryObj<typeof SheetsWorkspaceHarness>;

/**
 * The whole app in one story: three sheets, 3,000 product rows, formulas, settings panel,
 * a colleague walking around, and every key of the grid and the format bar. ⌘/ (or the
 * keyboard button) lists the keys.
 */
export const Default: Story = { args: { colleague: true } };

/** Hidden columns (start, middle, end) and rows show a chip on the border that brings them back. */
export const HiddenChips: Story = {
  args: { hiddenDemo: true, settingsOpen: false },
  play: async ({ canvasElement }) => {
    const chips = () =>
      Array.from(canvasElement.querySelectorAll<HTMLElement>(".sx-showchip[aria-haspopup='menu']"));
    await waitFor(() => expect(chips().length).toBeGreaterThan(1));
    // A run of several hidden columns opens a menu from the chip itself.
    const chip = chips()[0] as HTMLElement;
    await userEvent.click(chip);
    const menu = within(document.body);
    await waitFor(() => expect(menu.getByText("Hidden columns")).toBeVisible());
    await expect(menu.getByRole("menuitem", { name: /Show all/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(chip).toHaveFocus());
    // Choosing a column shows it and the menu stays, so the next one is one click away.
    await userEvent.click(chip);
    await userEvent.click(await menu.findByRole("menuitem", { name: "prijs" }));
    await waitFor(() =>
      expect(canvasElement.querySelector("[role=columnheader][aria-label*='prijs']")).toBeTruthy(),
    );
    await expect(menu.getByText("Hidden columns")).toBeVisible();
    await expect(menu.queryByRole("menuitem", { name: "prijs" })).toBeNull();
    // The last one leaves: the menu closes and focus goes to that column's header.
    await userEvent.click(menu.getByRole("menuitem", { name: "aantal" }));
    await waitFor(() => expect(menu.queryByText("Hidden columns")).toBeNull());
    await waitFor(() =>
      expect(canvasElement.querySelector("[role=columnheader][aria-label='aantal']")).toHaveFocus(),
    );
    // A single hidden item has no menu: the chip shows it at once.
    await expect(
      canvasElement.querySelectorAll(".sx-showchip:not([aria-haspopup])").length,
    ).toBeGreaterThan(0);
  },
};

/** A file whose sheets are all hidden still opens; Show on one clears its flag. */
export const AllSheetsHidden: Story = {
  args: { allSheetsHidden: true, settingsOpen: false, rowCount: 20 },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[role="grid"]')).not.toBeNull());
    const doc = window.__workspaceDoc as import("yjs").Doc;
    const [first, second] = sheetIds(doc) as [string, string];
    const hiddenCount = () => docToText(doc).match(/hidden: true/g)?.length ?? 0;
    await expect(hiddenCount()).toBe(sheetIds(doc).length);
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: sheetName(doc, first) }),
    );
    await waitFor(() => expect(sheetHidden(doc, first)).toBe(false));
    await expect(sheetHidden(doc, second)).toBe(true);
    await expect(hiddenCount()).toBe(sheetIds(doc).length - 1);
  },
};

/** Settings panel closed: the grid takes the full width. */
export const SettingsClosed: Story = { args: { settingsOpen: false } };

/** Formulas in a worker replica (spike 4 engine); literals still paint at once. */
export const WorkerEngine: Story = { args: { engine: "worker" } };

/** Switch sheet in the left sidebar: the grid and the settings follow. */
export const SwitchSheet: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Kwartalen" }));
    await waitFor(() =>
      expect(canvas.getByRole("grid", { name: "Kwartalen sheet" })).toBeInTheDocument(),
    );
    await expect(canvas.getByRole("columnheader", { name: /omzet/ })).toBeInTheDocument();
    // Totals row: =SUM(omzet1:omzet4) from the engine.
    await expectCellText(canvasElement, 4, 1, /209[.,]350/);
    // marge = omzet − kosten: the formula bar shows file form, the engine the difference.
    await userEvent.clear(nameBox(canvasElement));
    await userEvent.type(nameBox(canvasElement), "marge1{Enter}");
    const bar = canvas.getByRole("textbox", { name: /formula/i });
    await waitFor(() => expect(bar).toHaveValue("=omzet1-kosten1"));
    await expectCellText(canvasElement, 0, 3, /16[.,]300/);
  },
};

/** Select a cell, press Enter, type, Enter: the value lands and the cursor moves down. */
export const SelectAndEdit: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    await clickCell(canvasElement, 1, 0);
    await waitFor(() => expect(nameBox(canvasElement).value).toBe("product2"));
    await userEvent.keyboard("{Enter}");
    const input = await canvas.findByTestId("cell-input");
    await userEvent.clear(input);
    await userEvent.type(input, "Peren{Enter}");
    await waitFor(() => expect(nameBox(canvasElement).value).toBe("product3"));
    await expectCellText(canvasElement, 1, 0, "Peren");
  },
};

/** Change the selected column's format in the right pane: the grid re-renders the values. */
export const ChangeColumnFormat: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    // Go by name: in a narrow test viewport column 5 can sit under the settings panel.
    await userEvent.clear(nameBox(canvasElement));
    await userEvent.type(nameBox(canvasElement), "btw1{Enter}");
    const panel = canvas.getByRole("complementary", { name: "Column settings" });
    await waitFor(() =>
      expect(within(panel).getByRole("heading", { name: "btw" })).toBeInTheDocument(),
    );
    await expect(cellAt(canvasElement, 0, 4)?.getAttribute("data-text") ?? "").toMatch(/%$/);
    await userEvent.click(within(panel).getByRole("combobox", { name: "Type" }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("option", { name: "Number" }));
    await expectCellText(canvasElement, 0, 4, /^0\.(09|21)$/);
  },
};

/** Bold from the format bar lands on the selected cell as an override; ⌘/Ctrl+Z takes it back. */
export const BoldFromFormatBar: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    await clickCell(canvasElement, 2, 0);
    await userEvent.click(canvas.getByRole("button", { name: "Bold" }));
    await waitFor(() => expect(cellAt(canvasElement, 2, 0)).toHaveClass("is-bold"));
    await expect(canvas.getByRole("button", { name: "Bold" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The format bar wrote one "local" transaction: the grid's undo takes it back.
    await clickCell(canvasElement, 2, 0);
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    await waitFor(() => expect(cellAt(canvasElement, 2, 0)).not.toHaveClass("is-bold"));
  },
};

/** Wrap text from the format bar, on a cell; the grid's undo takes it back. */
export const WrapFromFormatBar: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    await clickCell(canvasElement, 2, 0);
    await userEvent.click(canvas.getByRole("button", { name: "Wrap text" }));
    await waitFor(() => expect(cellAt(canvasElement, 2, 0)).toHaveClass("is-wrap"));
    await expect(canvas.getByRole("button", { name: "Wrap text" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await clickCell(canvasElement, 2, 0);
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    await waitFor(() => expect(cellAt(canvasElement, 2, 0)).not.toHaveClass("is-wrap"));
  },
};

/** Insert a row from the format bar: the sheet grows by one and the file follows. */
export const InsertRowFromFormatBar: Story = {
  args: { rowCount: 20 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    await clickCell(canvasElement, 1, 0);
    await userEvent.click(canvas.getByRole("button", { name: "Insert" }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("menuitem", { name: "Row above" }));
    await waitFor(() => expect(fileCells(window.__workspaceDoc!).length).toBe(21));
    await expect(fileCells(window.__workspaceDoc!)[1]?.join("")).toBe("");
  },
};

/** Format keys the grid doesn't own: ⌘/Ctrl+B bolds the cell, ⌘/Ctrl+⇧E centres it. */
export const FormatKeys: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    await clickCell(canvasElement, 1, 0);
    await userEvent.keyboard(`{${MOD}>}b{/${MOD}}`);
    await waitFor(() => expect(cellAt(canvasElement, 1, 0)).toHaveClass("is-bold"));
    await expect(canvas.getByRole("button", { name: "Bold" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.keyboard(`{${MOD}>}{Shift>}e{/Shift}{/${MOD}}`);
    await waitFor(() => expect(cellAt(canvasElement, 1, 0)).toHaveClass("is-align-center"));
  },
};

/** ⌘/ (Ctrl+/) lists every key; Esc closes the list and the keyboard is back in the grid. */
export const ShortcutsDialog: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    await clickCell(canvasElement, 0, 0);
    await userEvent.keyboard(`{${MOD}>}/{/${MOD}}`);
    const body = within(canvasElement.ownerDocument.body);
    const dialog = await body.findByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(within(dialog).getByText("Fill down / right")).toBeInTheDocument();
    await expect(
      within(dialog).getByRole("heading", { name: "Rows and columns" }),
    ).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("dialog")).toBeNull());
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(nameBox(canvasElement).value).toBe("product2"));
  },
};

/** "Column settings…" on a column header opens the closed panel for that column and focuses it. */
export const ColumnSettingsFromHeaderMenu: Story = {
  args: { settingsOpen: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid", { name: "Producten sheet" });
    // Start in column A; the right-click on header E selects that column and the panel shows it.
    await clickCell(canvasElement, 0, 0);
    const head = await canvas.findByTestId("colhead-4");
    const { x, y } = centreOf(head);
    head.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 2,
      }),
    );
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("menuitem", { name: "Column settings…" }));
    const panel = await canvas.findByRole("complementary", { name: "Column settings" });
    await waitFor(() =>
      expect(within(panel).getByRole("heading", { name: "btw" })).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(panel.contains(canvasElement.ownerDocument.activeElement)).toBe(true),
    );
  },
};

/** #2654: the filter button shows a funnel per column; a column's list switches its values off and on. */
export const Filter: Story = {
  args: { rowCount: 40, settingsOpen: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    await userEvent.click(await canvas.findByRole("button", { name: "Filter rows" }));
    const funnel = await waitFor(() => {
      const el = canvasElement.querySelector<HTMLElement>('[data-testid="filter-0"]');
      if (!el) throw new Error("no funnel yet");
      return el;
    });
    await userEvent.click(funnel);
    await userEvent.click(await page.findByRole("menuitem", { name: "Select none" }));
    // Every value is off: the column shows it is filtered, and no data row has height.
    await waitFor(() => expect(funnel).toHaveClass("is-active"));
    await userEvent.click(await page.findByRole("menuitem", { name: "Select all" }));
    await waitFor(() => expect(funnel).not.toHaveClass("is-active"));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: "Filter rows" }));
    await waitFor(() => expect(canvasElement.querySelector('[data-testid="filter-0"]')).toBeNull());
  },
};

/** #2653: Find and replace from the ⋮ menu; the bar counts matches, Enter steps, Replace all changes them. */
export const FindAndReplace: Story = {
  args: { rowCount: 40, settingsOpen: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    await userEvent.click(await canvas.findByRole("button", { name: "More actions" }));
    await userEvent.click(await page.findByRole("menuitem", { name: "Find and replace" }));
    const bar = await canvas.findByTestId("sheets-find");
    const field = within(bar).getByRole("textbox", { name: "Find" });
    await waitFor(() =>
      expect(within(bar).getByRole("textbox", { name: "Replace with" })).toHaveFocus(),
    );
    await userEvent.click(field);
    await userEvent.type(field, "boter");
    // The first match is active at once.
    await waitFor(() => expect(within(bar).getByText(/^1 \/ \d+$/)).toBeVisible());
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(within(bar).getByText(/^2 \/ \d+$/)).toBeVisible());
    // The menu entry opens Replace too; the chevron folds it away again.
    expect(within(bar).getByRole("button", { name: "Hide replace" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await userEvent.type(within(bar).getByRole("textbox", { name: "Replace with" }), "ghee");
    await userEvent.click(within(bar).getByRole("button", { name: "Replace all" }));
    await waitFor(() => expect(within(bar).getByText(/^None$/)).toBeVisible());
    // The result is a toast, not text in the card.
    expect(within(bar).queryByText(/Replaced/)).toBeNull();
    // Escape in a field closes the card (Replace all kept the keyboard on its button).
    await userEvent.click(field);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByTestId("sheets-find")).toBeNull());
  },
};

/** #2653: the Regular expression option: a broken pattern is named calmly, groups work in Replace. */
export const FindWithRegex: Story = {
  args: { rowCount: 40, settingsOpen: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    await userEvent.click(await canvas.findByRole("button", { name: "More actions" }));
    await userEvent.click(await page.findByRole("menuitem", { name: "Find and replace" }));
    const bar = await canvas.findByTestId("sheets-find");
    await userEvent.click(within(bar).getByRole("button", { name: /^Options/ }));
    await userEvent.click(await page.findByText("Regular expression"));
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(within(bar).getByRole("button", { name: "Options (1)" })).toBeVisible(),
    );
    const field = within(bar).getByRole("textbox", { name: "Find" });
    await userEvent.type(field, "(");
    await waitFor(() => expect(within(bar).getByText("Not a valid pattern")).toBeVisible());
    await userEvent.clear(field);
    await userEvent.type(field, "^(bo)(ter)$");
    await userEvent.type(within(bar).getByRole("textbox", { name: "Replace with" }), "$2$1");
    await userEvent.click(within(bar).getByRole("button", { name: "Replace all" }));
    await waitFor(() => expect(within(bar).getByText("None")).toBeVisible());
  },
};
