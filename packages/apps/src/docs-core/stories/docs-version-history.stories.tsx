import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { expect, userEvent, within } from "storybook/test";
import { mockFileVersions, mockFileVersionContents } from "@/lib/api/mock/file-versions-fixtures";
import { FileVersionsRequestError } from "@/lib/api/wgw/file-versions";
import type { FileVersionsSource } from "@/lib/versions/file-versions-source";
import { mockFileVersionsSource } from "@/lib/versions/file-versions-mock-source";
import { useVersionHistoryHost } from "@/version-history/use-version-history-host";
import type { VersionHistoryEditor } from "@/version-history/use-version-history";
import { VersionMarkdownBody } from "@/text-editor-core/src/version-history/version-markdown-body";
import { writeVersionHistoryFilter } from "@/version-history/version-history-filter-pref";

/** The open head's text: what "Compare with now" compares against. */
const NOW = mockFileVersionContents[mockFileVersions[0].versionId] ?? "";

const mockEditor: VersionHistoryEditor = {
  restoreVersion: async () => "saved",
  nameVersion: async () => "named",
  currentText: () => NOW,
  undo: () => undefined,
};

const emptySource: FileVersionsSource = {
  ...mockFileVersionsSource,
  list: async () => ({ versions: [], nextBefore: null }),
};

const failingSource: FileVersionsSource = {
  ...mockFileVersionsSource,
  list: async () => {
    throw new FileVersionsRequestError("Server error", 500, "server_error");
  },
};

type FrameProps = {
  source?: FileVersionsSource;
  /** Inside an editor (the version view in place of the document); else a list. */
  inEditor?: boolean;
  /** Markdown shows the editor body; any other text file shows lines. */
  markdown?: boolean;
  path?: string;
  filter?: "all" | "named";
};

/**
 * The version history panel on the chunk 0 fixtures, in the shell's right-hand dock, with
 * the version view beside it when it runs inside an editor (Epic #2399).
 */
function VersionHistoryFrame({
  source = mockFileVersionsSource,
  inEditor = false,
  markdown = true,
  path = "/users/demo/Launch plan.md",
  filter = "all",
}: FrameProps) {
  writeVersionHistoryFilter(filter);
  const { panel, view } = useVersionHistoryHost({
    nodeId: "fn-demo",
    path,
    open: true,
    onClose: () => undefined,
    editor: inEditor ? mockEditor : null,
    renderBody: markdown
      ? (texts) => <VersionMarkdownBody newer={texts.newer} older={texts.older} />
      : undefined,
    dialogSurfaceClassName: "docs-dialog-surface",
    showFileName: !inEditor,
    onOpenFile: inEditor ? undefined : () => undefined,
    source,
  });
  useEffect(() => () => writeVersionHistoryFilter("all"), []);
  return (
    <div
      className="workspace-app-layout"
      style={{ display: "flex", height: 640, ["--workspace-panel-width" as string]: "22rem" }}
    >
      <div style={{ position: "relative", flex: 1, minWidth: 0 }}>{view}</div>
      {panel}
    </div>
  );
}

const meta = {
  title: "Features/Docs/Version history",
  component: VersionHistoryFrame,
  tags: ["vitest-ci"],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof VersionHistoryFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

/** From a list (Drive, All Docs): file name under the title; named, offline, gap, restore labels. */
export const FromList: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Launch plan.md")).toBeInTheDocument();
    await expect(await canvas.findByText("Sent to client (demo)")).toBeInTheDocument();
    await expect(await canvas.findByText(/were not recorded/)).toBeInTheDocument();
  },
};

/** A row expands in place: preview, Open, Copy text, Name, Restore… and the inline confirm. */
export const ExpandedRow: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Sent to client (demo)"));
    await userEvent.click(await canvas.findByRole("button", { name: "Restore…" }));
    await expect(await canvas.findByText(/as current\?/)).toBeInTheDocument();
  },
};

/** "Named only": just the named versions, in time order. */
export const NamedOnly: Story = {
  args: { filter: "named" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Sent to client (demo)")).toBeInTheDocument();
    await expect(canvas.queryByText(/were not recorded/)).toBeNull();
  },
};

/** A file without versions yet: only Current. */
export const Empty: Story = { args: { source: emptySource } };

/** The list could not load. */
export const LoadError: Story = { args: { source: failingSource } };

/** In the Docs editor: a version replaces the document, word diff against now. */
export const EditorMarkdownView: Story = {
  args: { inEditor: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Sent to client (demo)"));
    await expect(await canvas.findByRole("toolbar")).toBeInTheDocument();
  },
};

/** Another text file in the editor: line numbers and a line diff. */
export const EditorTextView: Story = {
  args: { inEditor: true, markdown: false, path: "/users/demo/Launch plan.txt" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Sent to client (demo)"));
    await expect(await canvas.findByRole("toolbar")).toBeInTheDocument();
  },
};
