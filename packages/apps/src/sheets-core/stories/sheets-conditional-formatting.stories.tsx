import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetsWorkspace } from "@/sheets-core/src/sheets-workspace";
import { cellAt, clickCell } from "./sheet-play";
import { useDocFromText } from "./sheets-story-scope";

const FILE = `---
title: Stock
defs:
  limit: 4
columns:
  - ref: item
  - ref: stock
    type: number
    style:
      fill: IF(@stock < limit, "#fff3cd", "#ffffff")
      color: IF(AND(@stock < limit, @stock > 0), "#856404")
  - ref: delta
    type: number
---
item,stock,delta
Pears,3,-2
Apples,12,5
Plums,0,-8
Figs,6,1
`;

function Harness() {
  const doc = useDocFromText(FILE);
  return <SheetsWorkspace doc={doc} defaultSettingsOpen engine="main" />;
}

const meta = {
  title: "Features/Sheets/Conditional formatting",
  component: Harness,
  parameters: { layout: "fullscreen", routerPath: "/sheets" },
} satisfies Meta<typeof Harness>;

export default meta;
type Story = StoryObj<typeof Harness>;

const fill = (root: HTMLElement, r: number, c: number) =>
  cellAt(root, r, c)?.style.getPropertyValue("--sx-cell-fill") ?? "";

/** A file with `IF(...)` style formulas of its own: they draw, and the column lists them. */
export const FormulasFromFile: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("grid");
    await waitFor(() => expect(fill(canvasElement, 0, 1)).toBe("#fff3cd"));
    await expect(fill(canvasElement, 1, 1)).toBe("#ffffff");
    await expect(fill(canvasElement, 2, 1)).toBe("#fff3cd");
    await clickCell(canvasElement, 0, 1);
    await canvas.findByText("Custom formula: @stock < limit");
  },
};

/** Negative numbers red from the format bar; the rule shows in the column settings, then goes. */
export const AddAndRemoveRule: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await canvas.findByRole("grid");
    await clickCell(canvasElement, 0, 2);
    await userEvent.click(canvas.getByRole("button", { name: "Conditional formatting" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Negative numbers" }));
    await waitFor(() =>
      expect(cellAt(canvasElement, 0, 2)?.style.getPropertyValue("--sx-cell-color")).toBe(
        "#cc0000",
      ),
    );
    await expect(cellAt(canvasElement, 1, 2)?.style.getPropertyValue("--sx-cell-color")).toBe("");
    await canvas.findByText("Negative numbers");
    await userEvent.click(canvas.getByRole("button", { name: "Rule actions: Negative numbers" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Delete rule" }));
    await waitFor(() =>
      expect(cellAt(canvasElement, 0, 2)?.style.getPropertyValue("--sx-cell-color")).toBe(""),
    );
  },
};

/** "Greater than…" asks for the value and a look: text style here; Add rule waits for one. */
export const GreaterThanDialog: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await canvas.findByRole("grid");
    await clickCell(canvasElement, 0, 1);
    await userEvent.click(canvas.getByRole("button", { name: "Conditional formatting" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Greater than…" }));
    await userEvent.type(await body.findByRole("textbox", { name: "Value" }), "10");
    await expect(
      within(body.getByRole("dialog")).getByRole("button", { name: "Add rule" }),
    ).toBeDisabled();
    await userEvent.click(body.getByRole("button", { name: "Text style" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Bold" }));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(
      within(body.getByRole("dialog")).getByRole("button", { name: "Add rule" }),
    );
    await waitFor(() => expect(cellAt(canvasElement, 1, 1)?.classList).toContain("is-bold"));
    // The file's own rule stays as written.
    await expect(fill(canvasElement, 0, 1)).toBe("#fff3cd");
    await expect(cellAt(canvasElement, 0, 1)?.classList).not.toContain("is-bold");
  },
};

/** The Rules list has no empty-state text; Valid / Invalid are conditions without a value. */
export const InvalidNeedsNoValue: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await canvas.findByRole("grid");
    await clickCell(canvasElement, 0, 2);
    await expect(canvas.queryByText(/No rules/)).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Conditional formatting" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Invalid" }));
    await waitFor(() => expect(canvas.getAllByText("Invalid").length).toBeGreaterThan(0));
  },
};
