import { useEffect, useMemo, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { SheetsSourcePane } from "@/sheets-core/src/sheets-source-pane";
import { sheetsLabels } from "@/sheets-core/src/sheets-labels";
import { UX_SEED } from "./sheet-seeds";
import { SheetsStoryScope, useDocFromText } from "./sheets-story-scope";

/** One local awareness that sees a second client: "someone else is in this spreadsheet". */
function useAwarenessWithPeer(doc: Y.Doc, withPeer: boolean): Awareness {
  return useMemo(() => {
    const local = new Awareness(doc);
    if (withPeer) {
      const peer = new Awareness(new Y.Doc());
      peer.setLocalState({ user: { name: "Sam" } });
      applyAwarenessUpdate(local, encodeAwarenessUpdate(peer, [peer.clientID]), "remote");
    }
    return local;
  }, [doc, withPeer]);
}

function SourcePaneHarness({ withPeer = false }: { withPeer?: boolean }) {
  const doc = useDocFromText(UX_SEED);
  const awareness = useAwarenessWithPeer(doc, withPeer);
  // The workspace bumps a version on every doc change; the pane re-reads the text on it.
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    doc.on("update", bump);
    return () => doc.off("update", bump);
  }, [doc]);
  return (
    <SheetsStoryScope className="h-[28rem] p-4">
      <SheetsSourcePane doc={doc} version={version} awareness={awareness} labels={sheetsLabels} />
    </SheetsStoryScope>
  );
}

const meta = {
  title: "Features/Sheets/Panes/Source pane",
  component: SourcePaneHarness,
  parameters: { routerPath: "/sheets" },
} satisfies Meta<typeof SourcePaneHarness>;

export default meta;
type Story = StoryObj<typeof SourcePaneHarness>;

/** The spreadsheet as its YCSV file, editable while nobody else is in it. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const source = within(canvasElement).getByRole("textbox", { name: "YCSV source" });
    await expect((source as HTMLTextAreaElement).value).toContain("ycsv_version: 1");
    await expect(source).not.toHaveAttribute("readonly");
  },
};

/** Text that does not parse stays a draft with the problem; Discard goes back to the file. */
export const ParseProblem: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const source = canvas.getByRole("textbox", { name: "YCSV source" });
    await userEvent.clear(source);
    await userEvent.type(source, "---{Enter}columns: [[");
    await userEvent.tab();
    await waitFor(() => expect(canvas.getByRole("alert")).toBeInTheDocument());
    await userEvent.click(canvas.getByRole("button", { name: "Discard edits" }));
    await waitFor(() => expect((source as HTMLTextAreaElement).value).toContain("ycsv_version: 1"));
  },
};

/** Someone else is in the spreadsheet: the source is read only, and says why. */
export const LockedWhileOthersAreIn: Story = {
  args: { withPeer: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("status")).toHaveTextContent(sheetsLabels.sourceLocked);
  },
};
