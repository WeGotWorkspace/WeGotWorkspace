import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { Button } from "@/button/src/button";
import { SheetsImportReportDialog } from "@/sheets-core/src/interop/sheets-import-report-dialog";
import type { ImportReport } from "@/sheets-core/src/interop/import";
import { SheetsStoryScope } from "./sheets-story-scope";

const REPORT: ImportReport = {
  source: "Begroting 2026.xlsx",
  format: "xlsx",
  sheets: 4,
  cells: 123,
  formulas: 42,
  items: [
    {
      kind: "lost",
      what: "Notes are not kept (Sheets uses comments)",
      cells: ["Producten C2", "Q1 overzicht A20"],
    },
    {
      kind: "lost",
      what: "Merged cells were split; the value stays in the first cell (Q1 overzicht: A1:D1)",
    },
    { kind: "changed", what: "A hidden sheet is shown (Instellingen)" },
    {
      kind: "mismatch",
      what: '=XLOOKUP("zuivel",Categorieën!A2:A4,Categorieën!C2:C4,"?")',
      cells: ["Q1 overzicht B7"],
      expected: "0.05",
      got: "#NAME?",
    },
  ],
};

function Harness({ report }: { report: ImportReport }) {
  const [open, setOpen] = useState(true);
  return (
    <SheetsStoryScope className="p-6">
      <Button variant="outline" onClick={() => setOpen(true)} label="Import report" />
      <SheetsImportReportDialog report={open ? report : null} onClose={() => setOpen(false)} />
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Panes/Import report",
  component: Harness,
  parameters: { layout: "fullscreen" },
  args: { report: REPORT },
} satisfies Meta<typeof Harness>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Losses grouped, and formulas whose result differs from the file's saved value. */
export const WithLosses: Story = {
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "Import report",
    });
    await expect(within(dialog).getByText("Not kept")).toBeInTheDocument();
    await expect(within(dialog).getByText("#NAME?")).toBeInTheDocument();
  },
};

/** Nothing lost. */
export const Clean: Story = {
  args: { report: { ...REPORT, items: [] } },
  play: async ({ canvasElement }) => {
    const dialog = await within(canvasElement.ownerDocument.body).findByRole("dialog", {
      name: "Import report",
    });
    await expect(within(dialog).getByText(/Everything came across/)).toBeInTheDocument();
  },
};
