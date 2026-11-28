import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetsFormatBar } from "@/sheets-core/src/sheets-format-bar";
import { SheetsStoryScope, useMockSheetState } from "./sheets-story-scope";

function SheetsFormatBarHarness({ col = 2 }: { col?: number }) {
  const { view, state, commands } = useMockSheetState(10, 0, { r: 1, c: col });
  const column = view.columns[col];
  return (
    <SheetsStoryScope className="p-6">
      <div className="flex flex-col items-center gap-4">
        <SheetsFormatBar state={state} commands={commands} />
        <p className="text-sm" data-testid="column-state">
          {column?.ref}: {column?.type}, {String(column?.maximumFractionDigits ?? "auto")} decimals,
          {state.style.bold ? " bold" : " regular"}
        </p>
      </div>
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Format bar",
  component: SheetsFormatBarHarness,
  parameters: { routerPath: "/sheets" },
} satisfies Meta<typeof SheetsFormatBarHarness>;

export default meta;
type Story = StoryObj<typeof SheetsFormatBarHarness>;

/** On a currency column ("prijs"): the Docs pill with sheet commands. */
export const Default: Story = {};

/** Percent, decimals and bold change the column and the cell. */
export const FormatCommands: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const state = canvas.getByTestId("column-state");
    await waitFor(() => expect(state).toHaveTextContent("prijs: currency, auto decimals"));
    const body = within(canvasElement.ownerDocument.body);
    // Decimals and number format are menus in the pill (More decimals keeps the menu open).
    await userEvent.click(canvas.getByRole("button", { name: "Decimals" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "More decimals" }));
    await waitFor(() => expect(state).toHaveTextContent("prijs: currency, 3 decimals"));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(canvas.getByRole("button", { name: /Number format/ }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Percent" }));
    await waitFor(() => expect(state).toHaveTextContent("prijs: percent"));
    await userEvent.click(canvas.getByRole("button", { name: "Bold" }));
    await waitFor(() => expect(state).toHaveTextContent("bold"));
    await expect(canvas.getByRole("button", { name: "Bold" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
};
