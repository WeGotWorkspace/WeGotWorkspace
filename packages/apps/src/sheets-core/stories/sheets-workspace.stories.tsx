import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetsWorkspace } from "@/sheets-core/src/sheets-workspace";
import { useMockSource } from "./sheets-story-scope";

function SheetsWorkspaceHarness({
  rowCount = 3000,
  settingsOpen = true,
}: {
  rowCount?: number;
  settingsOpen?: boolean;
}) {
  const source = useMockSource(rowCount);
  return <SheetsWorkspace source={source} defaultSettingsOpen={settingsOpen} locale="nl-NL" />;
}

const meta = {
  title: "Features/Sheets/Workspace",
  component: SheetsWorkspaceHarness,
  parameters: { layout: "fullscreen", routerPath: "/sheets" },
} satisfies Meta<typeof SheetsWorkspaceHarness>;

export default meta;
type Story = StoryObj<typeof SheetsWorkspaceHarness>;

/** The mock workbook: three sheets, 3,000 product rows, settings panel open. */
export const Default: Story = {};

/** Settings panel closed: the grid takes the full width. */
export const SettingsClosed: Story = { args: { settingsOpen: false } };

/** Switch sheet in the left sidebar: the grid and the settings follow. */
export const SwitchSheet: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Kwartalen" }));
    await waitFor(() =>
      expect(canvas.getByRole("grid", { name: "Kwartalen sheet" })).toBeInTheDocument(),
    );
    await expect(canvas.getByRole("columnheader", { name: "omzet" })).toBeInTheDocument();
    // Totals row: =SUM(omzet1:omzet4) evaluated by the mock values.
    await expect(canvas.getByText("Totaal")).toBeInTheDocument();
  },
};

/** Select a cell, press Enter, type, Enter: the value lands and the cursor moves down. */
export const SelectAndEdit: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const grid = await canvas.findByRole("grid", { name: "Producten sheet" });
    const cell = within(grid)
      .getAllByRole("gridcell")
      .find((el) => el.dataset.cell === "2:0")!;
    await userEvent.click(cell);
    await expect(canvas.getByRole("textbox", { name: "Cell name" })).toHaveValue("product2");
    await userEvent.keyboard("{Enter}");
    const editor = await canvas.findByRole("textbox", { name: "Edit product2" });
    await userEvent.clear(editor);
    await userEvent.type(editor, "Peren{Enter}");
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: "Cell name" })).toHaveValue("product3"),
    );
    await expect(within(grid).getByText("Peren")).toBeInTheDocument();
  },
};

/** Change the selected column's format in the right pane: the grid re-renders the values. */
export const ChangeColumnFormat: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const grid = await canvas.findByRole("grid", { name: "Producten sheet" });
    const btw = within(grid)
      .getAllByRole("gridcell")
      .find((el) => el.dataset.cell === "1:4")!;
    await userEvent.click(btw);
    const panel = canvas.getByRole("complementary", { name: "Settings" });
    await expect(within(panel).getByText("Column “btw”")).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("combobox", { name: "Type" }));
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("option", { name: "Number" }));
    await waitFor(() => expect(btw.textContent).toMatch(/^0,(09|21)$/));
  },
};
