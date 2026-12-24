import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { SheetsSourcePane } from "@/sheets-core/src/sheets-source-pane";
import { sheetsLabels } from "@/sheets-core/src/sheets-labels";
import "@/sheets-core/src/sheets-source-pane.css";
import { useDocFromText } from "./sheets-story-scope";

const TEXT = `---
ycsv_version: 1
header: true
columns:
  - ref: item
  - ref: amount
    type: currency
---
item,amount
Rent,1200
Food,450
Total,=amount1+amount2
`;

function SourcePaneHarness() {
  const doc = useDocFromText(TEXT);
  return (
    <div className="h-[420px] w-[560px] p-4">
      <SheetsSourcePane doc={doc} version={0} labels={sheetsLabels} />
    </div>
  );
}

/** The spreadsheet as its YCSV file beside the grid (the footer's Source switch). */
const meta = {
  title: "Features/Sheets/Source",
  component: SourcePaneHarness,
} satisfies Meta<typeof SourcePaneHarness>;

export default meta;
type Story = StoryObj<typeof SourcePaneHarness>;

export const Source: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect((await canvas.findAllByText(/amount1\+amount2/)).length).toBeGreaterThan(0);
  },
};
