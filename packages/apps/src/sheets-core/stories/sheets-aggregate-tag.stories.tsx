import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SHEETS_AGGREGATE_KEY, SheetsAggregateTag } from "@/sheets-core/src/sheets-aggregate-tag";
import { SheetsStoryScope } from "./sheets-story-scope";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

function AggregateHarness({ text = false }: { text?: boolean }) {
  const status = text
    ? { count: 4, nums: 0, bools: 0, checked: 0, sum: 0, min: 0, max: 0 }
    : { count: 5, nums: 4, bools: 0, checked: 0, sum: 30, min: 2, max: 12 };
  return (
    <SheetsStoryScope className="flex justify-end p-4">
      <SheetsAggregateTag status={status} format={(v) => number.format(v)} />
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Footer/Aggregate tag",
  component: AggregateHarness,
  beforeEach: () => {
    try {
      window.localStorage.removeItem(SHEETS_AGGREGATE_KEY);
    } catch {
      // Storage may be blocked.
    }
  },
} satisfies Meta<typeof AggregateHarness>;

export default meta;
type Story = StoryObj<typeof AggregateHarness>;

/** Five filled cells, four numbers: Sum by default; the menu picks Average and remembers it. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const tag = canvas.getByTestId("sheets-aggregate");
    await expect(tag).toHaveTextContent("Sum 30");
    await userEvent.click(tag);
    await userEvent.click(await body.findByRole("menuitemradio", { name: /Average/ }));
    await waitFor(() => expect(tag).toHaveTextContent("Average 7.5"));
    await expect(window.localStorage.getItem(SHEETS_AGGREGATE_KEY)).toBe("average");
  },
};

/** Only text selected: Count, and the number aggregates are disabled. */
export const TextOnly: Story = {
  args: { text: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const tag = canvas.getByTestId("sheets-aggregate");
    await expect(tag).toHaveTextContent("Count 4");
    await userEvent.click(tag);
    await expect(await body.findByRole("menuitemradio", { name: /Sum/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  },
};
