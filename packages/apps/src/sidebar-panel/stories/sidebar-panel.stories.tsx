import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { CheckCheck, CircleDot } from "lucide-react";
import { expect, userEvent, within } from "storybook/test";
import { SidebarPanel } from "@/sidebar-panel/src/sidebar-panel";
import { TooltipProvider } from "@/ui/tooltip";
import "@/workspace-shell/src/workspace-color.css";

function SidebarPanelHarness({
  withFilter = false,
  empty = false,
}: {
  withFilter?: boolean;
  empty?: boolean;
}) {
  const [tab, setTab] = useState<"open" | "done">("open");
  const [closed, setClosed] = useState(false);
  return (
    <TooltipProvider>
      <div
        className="docs-workspace h-[100dvh] w-[22rem]"
        style={{ ["--workspace-panel-width" as string]: "22rem" }}
      >
        {closed ? (
          <p className="p-4 text-sm">Panel closed.</p>
        ) : (
          <SidebarPanel
            ariaLabel="Details"
            title="Details"
            itemCount={withFilter ? 3 : undefined}
            closeLabel="Close details"
            onClose={() => setClosed(true)}
            empty={empty}
            emptyLabel="Nothing here yet."
            filter={
              withFilter
                ? {
                    value: tab,
                    onChange: setTab,
                    ariaLabel: "Filter",
                    options: [
                      {
                        value: "open",
                        label: "Open",
                        icon: <CircleDot className="size-4" aria-hidden />,
                      },
                      {
                        value: "done",
                        label: "Done",
                        icon: <CheckCheck className="size-4" aria-hidden />,
                      },
                    ],
                  }
                : undefined
            }
          >
            <p className="text-sm">First item</p>
            <p className="text-sm">Second item</p>
            <p className="text-sm">Third item</p>
          </SidebarPanel>
        )}
      </div>
    </TooltipProvider>
  );
}

const meta = {
  title: "Layout/Sidebar Panel",
  component: SidebarPanel,
  render: (args) => <SidebarPanelHarness withFilter={Boolean(args.filter)} empty={args.empty} />,
  args: {
    ariaLabel: "Details",
    title: "Details",
    closeLabel: "Close details",
    onClose: () => undefined,
    children: null,
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SidebarPanel>;

export default meta;
type Story = StoryObj<typeof SidebarPanel>;

/**
 * The right-hand panel frame (Docs review, Calendar invitations, Drive details, Meet
 * threads, Sheets settings): title row with close, a scrolling body.
 */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("complementary", { name: "Details" })).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Close details" }));
    await expect(canvas.getByText("Panel closed.")).toBeInTheDocument();
  },
};

/** With a count and a segmented filter in the title row. */
export const WithFilter: Story = {
  args: {
    filter: { value: "open", onChange: () => undefined, ariaLabel: "Filter", options: [] },
  },
};

/** Empty state. */
export const Empty: Story = { args: { empty: true } };
