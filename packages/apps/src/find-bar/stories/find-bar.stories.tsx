import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { FindBar } from "@/find-bar/src/find-bar";

/** A document-style consumer: a list of words, searched through the shared card. */
function Demo({ replaceOpen = false }: { replaceOpen?: boolean }) {
  const [query, setQuery] = useState("an");
  const [replacement, setReplacement] = useState("");
  const [open, setOpen] = useState(replaceOpen);
  const [matchCase, setMatchCase] = useState(false);
  const [whole, setWhole] = useState(false);
  const total = query ? 4 : 0;
  return (
    <div style={{ position: "relative", minHeight: 320, padding: 16 }}>
      <FindBar
        className="find-bar--story"
        testId="find-bar"
        title="Find and replace"
        closeLabel="Close"
        focus={{ n: 1, target: "find" }}
        onClose={() => undefined}
        find={{
          value: query,
          onChange: setQuery,
          label: "Find",
          placeholder: "Find",
          count: total ? `1 / ${total}` : "",
        }}
        nav={{
          previousLabel: "Previous match",
          nextLabel: "Next match",
          onPrevious: () => undefined,
          onNext: () => undefined,
          disabled: total === 0,
        }}
        replace={{
          open,
          onToggle: () => setOpen((now) => !now),
          showLabel: "Show replace",
          hideLabel: "Hide replace",
          value: replacement,
          onChange: setReplacement,
          label: "Replace with",
          placeholder: "Replace with",
          oneLabel: "Replace",
          allLabel: "All",
          allAriaLabel: "Replace all",
          onReplaceOne: () => undefined,
          onReplaceAll: () => undefined,
          disabled: total === 0,
        }}
        options={{
          label: "Options",
          activeCount: Number(matchCase) + Number(whole),
          items: [
            {
              id: "case",
              label: "Match case",
              checked: matchCase,
              keepOpen: true,
              onClick: () => setMatchCase((now) => !now),
            },
            {
              id: "whole",
              label: "Whole word",
              checked: whole,
              keepOpen: true,
              onClick: () => setWhole((now) => !now),
            },
          ],
        }}
      />
    </div>
  );
}

const meta = {
  title: "UI/Primitives/Find Bar",
  component: Demo,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Demo>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Search row with the count in the field, step buttons and Options. */
export const Search: Story = {
  play: async ({ canvasElement }) => {
    const bar = within(await within(canvasElement).findByTestId("find-bar"));
    await expect(bar.getByRole("heading", { name: "Find and replace" })).toBeVisible();
    await expect(bar.getByText("1 / 4")).toBeVisible();
    await expect(bar.queryByRole("textbox", { name: "Replace with" })).toBeNull();
  },
};

/** The Replace row open, and the Options menu with its ticks. */
export const ReplaceOpenWithOptions: Story = {
  args: { replaceOpen: true },
  play: async ({ canvasElement }) => {
    const bar = within(await within(canvasElement).findByTestId("find-bar"));
    await expect(bar.getByRole("textbox", { name: "Replace with" })).toBeVisible();
    await userEvent.click(bar.getByRole("button", { name: /^Options/ }));
    const item = await within(document.body).findByRole("menuitem", { name: "Match case" });
    await userEvent.click(item);
    await expect(within(document.body).getByRole("menuitem", { name: "Match case" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  },
};
