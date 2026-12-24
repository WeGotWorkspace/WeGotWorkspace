import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, userEvent, waitFor } from "storybook/test";
import {
  DelimitedDownloadDialog,
  type TextDelimiter,
} from "@/dialogs/src/delimited-download-dialog";

function Harness({
  initialDelimiter = ",",
  note,
  onDownload,
}: {
  initialDelimiter?: TextDelimiter;
  note?: string;
  onDownload: (options: unknown) => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <DelimitedDownloadDialog
      open={open}
      onOpenChange={setOpen}
      initialDelimiter={initialDelimiter}
      note={note}
      onDownload={onDownload}
    />
  );
}

const meta = {
  title: "Components/Dialogs/Delimited download",
  component: Harness,
  args: { onDownload: fn() },
} satisfies Meta<typeof Harness>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Comma by default with a point; switching to Tab gives a TSV and keeps the BOM on. */
export const Default: Story = {
  tags: ["vitest-ci"],
  play: async ({ args }) => {
    const delimiter = await screen.findByRole("combobox", { name: "Separator" });
    await expect(delimiter).toHaveTextContent("Comma (,)");
    await expect(screen.getByRole("combobox", { name: "Decimal mark" })).toHaveTextContent(
      "Point (1.5)",
    );
    await userEvent.click(delimiter);
    await userEvent.click(await screen.findByRole("option", { name: "Tab (TSV)" }));
    await waitFor(() => expect(delimiter).toHaveTextContent("Tab (TSV)"));
    await userEvent.click(screen.getByRole("button", { name: "Download" }));
    await expect(args.onDownload).toHaveBeenCalledWith(
      expect.objectContaining({ delimiter: "\t", bom: true }),
    );
  },
};

/** A spreadsheet with more sheets, opened from a `;` CSV: semicolon, and only this sheet goes. */
export const SemicolonOneSheet: Story = {
  tags: ["vitest-ci"],
  args: {
    initialDelimiter: ";",
    note: "Only “Producten” goes in the file: a CSV holds one sheet.",
  },
  play: async ({ args }) => {
    await expect(await screen.findByText(/Only “Producten”/)).toBeInTheDocument();
    await expect(screen.getByRole("combobox", { name: "Separator" })).toHaveTextContent(
      "Semicolon (;)",
    );
    await userEvent.click(screen.getByRole("combobox", { name: "Decimal mark" }));
    await userEvent.click(await screen.findByRole("option", { name: "Comma (1,5)" }));
    const encoding = screen.getByRole("combobox", { name: "Encoding" });
    await expect(encoding).toHaveTextContent("UTF-8 with BOM");
    await userEvent.click(encoding);
    await userEvent.click(await screen.findByRole("option", { name: "UTF-8" }));
    await userEvent.click(screen.getByRole("button", { name: "Download" }));
    await expect(args.onDownload).toHaveBeenCalledWith({
      delimiter: ";",
      decimalMark: ",",
      bom: false,
    });
  },
};
