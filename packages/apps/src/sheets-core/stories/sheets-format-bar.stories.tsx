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
    // A currency column: one format menu for the currency and decimals (More decimals keeps it open).
    await userEvent.click(canvas.getByRole("button", { name: "Currency and decimals" }));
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

/** A text column ("product"): nothing to format, so the format menu is not there. */
export const TextColumn: Story = {
  args: { col: 0 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() =>
      expect(canvas.getByTestId("column-state")).toHaveTextContent("product: string"),
    );
    await expect(canvas.queryByRole("button", { name: /decimals|Date format/i })).toBeNull();
  },
};

/** Make the column a date: the format menu turns into the date style. */
export const DateColumn: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: /Number format/ }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Date" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Date format" }));
    await userEvent.click(
      await body
        .findByRole("menuitemradio", { name: "Long" })
        .catch(() => body.findByRole("menuitem", { name: "Long" })),
    );
    await expect(canvas.getByRole("button", { name: "Date format" })).toBeInTheDocument();
  },
};
