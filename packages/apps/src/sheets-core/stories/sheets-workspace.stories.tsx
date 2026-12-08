import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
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
}: {
  rowCount?: number;
  settingsOpen?: boolean;
  engine?: "main" | "worker";
  /** A colleague walking around the first sheet (remote carets). */
  colleague?: boolean;
}) {
  const doc = useMockDoc(rowCount);
  window.__workspaceDoc = doc;
  const peer = useWalkingPeer(doc, colleague);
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
