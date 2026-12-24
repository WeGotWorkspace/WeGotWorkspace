import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { createDriveAppBootstrap } from "@/lib/api/mock/drive-bootstrap";
import { createMockDriveShareOperations } from "@/lib/api/mock/drive-share-mock";
import { resolveFreeName } from "@/lib/files/drive-entry-names";
import { driveLabels } from "@/drive-core/src/drive-labels";
import {
  apiPathFromUiPath,
  DRIVE_TRASH_DIR_NAME,
  DRIVE_TRASH_UI_PATH,
  normalizeApiVirtualPath,
} from "@/lib/files/drive-path-utils";
import { apiPathFromSearchSourceKey } from "@/drive-core/src/drive-search-utils";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { DocsHomeWorkspace } from "@/docs-core/src/docs-home-workspace";
import { DocsHomePane } from "@/docs-core/src/docs-home-pane";
import { docsLabels } from "@/docs-core/src/docs-labels";
import { mapDocsHomeResults } from "@/docs-core/src/use-docs-home-server-rows";
import type { ViewMode } from "@/view-mode-toggle/src/view-mode-toggle";
import {
  createDocsHomePaginatedFetcher,
  createMockDocsHomeOperations,
  DOCS_HOME_STORY_FIXTURES,
  docsHomeStorySession,
  mapStoryDocsHomeResults,
} from "@/docs-core/stories/docs-home-story-shared";
import {
  STATUS_BAR_INSET_PX,
  offsetFromStoryTop,
  withStatusBarInset,
} from "@/workspace-shell/stories/status-bar-inset-story-shared";
import "@/docs-core/src/docs-workspace.css";
import "@/docs-core/src/docs-home-workspace.css";

const session = docsHomeStorySession;
const DOCS_HOME_SORT_STORAGE_KEY = "wgw.docs.listSort";
const FIXTURES = DOCS_HOME_STORY_FIXTURES;
const createPaginatedFetcher = createDocsHomePaginatedFetcher;
const createMockHomeOperations = createMockDocsHomeOperations;

const meta: Meta<typeof DocsHomeWorkspace> = {
  title: "Features/Docs/Home",
  component: DocsHomeWorkspace,
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
  },
  // Column sort is remembered per browser; start every story from the default order.
  beforeEach: () => {
    try {
      localStorage.removeItem(DOCS_HOME_SORT_STORAGE_KEY);
    } catch {
      // Storage blocked: nothing remembered to clear.
    }
  },
  args: {
    session,
    operations: createMockHomeOperations(["/users/alice/Roadmap 2026.md"]),
    shareOperations: createMockDriveShareOperations(),
    onOpenFile: () => {},
    onCreateDocument: () => {},
    onLogout: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof DocsHomeWorkspace>;

/** Chrome Home lives under Themes/Docs — browse / sidebar navigation SST. */
export const Default: Story = {
  name: "Browse (paginated)",
  tags: ["vitest-ci"],
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    await expect(await canvas.findByRole("button", { name: "New document" })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "All Docs" })).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Shared with me" })).toBeInTheDocument();
    await expect(canvas.getByText("Drives")).toBeInTheDocument();
    await expect(canvas.getByRole("button", { name: "Personal" })).toBeInTheDocument();

    // Docs home hides the redundant "Kind" column (everything is a document).
    await expect(canvas.queryByRole("columnheader", { name: "Kind" })).not.toBeInTheDocument();

    // The drive list settles once the rows are in: wait for them before choosing a drive.
    await expect(await canvas.findByText("Roadmap 2026")).toBeInTheDocument();
    // Without a local tree (mocks) All Docs is the browse listing; the live app's
    // tree lists shared Docs too (#2063 C4). Shared with me has its own story.
    await userEvent.click(await canvas.findByRole("button", { name: "engineering" }));

    await waitFor(async () => {
      await expect(canvas.queryByText("Roadmap 2026")).not.toBeInTheDocument();
    });
    await expect(canvas.getByRole("heading", { name: "engineering" })).toBeInTheDocument();
    await expect(canvas.getByText("RFC: Storage Tiers")).toBeInTheDocument();
    await expect(canvas.queryByText("Shared Notes.md")).not.toBeInTheDocument();
  },
};

/** Shared with me lists docs-compatible shares only (md/txt), not folders or binaries. */
export const SharedWithMe: Story = {
  name: "Shared with me",
  tags: ["vitest-ci"],
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
    shareOperations: createMockDriveShareOperations(),
    onOpenFile: fn(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);

    await userEvent.click(await canvas.findByRole("button", { name: "Shared with me" }));

    await expect(
      await canvas.findByRole("heading", { name: "Shared with me" }),
    ).toBeInTheDocument();
    await expect(await canvas.findByText("Shared Notes.md")).toBeInTheDocument();
    await expect(canvas.getByText("Shared by hana")).toBeInTheDocument();
    await expect(canvas.queryByText("Client Deck")).not.toBeInTheDocument();
    await expect(canvas.queryByText("Bindery-Walkthrough.mov")).not.toBeInTheDocument();
    await expect(canvas.queryByText("Roadmap 2026")).not.toBeInTheDocument();

    const cell = await canvas.findByText("Shared Notes.md");
    await userEvent.dblClick(cell);
    // A share listing names no FileNode id: Docs opens the row by path (#1976).
    await waitFor(() =>
      expect(args.onOpenFile).toHaveBeenCalledWith("/users/hana/Shared Notes.md", undefined),
    );
  },
};

function docsTrashRenameExpectation() {
  const roadmap = DOCS_HOME_STORY_FIXTURES.find((item) => item.title === "Roadmap 2026");
  if (!roadmap) throw new Error("Roadmap fixture missing");
  const from = apiPathFromSearchSourceKey(roadmap.sourceKey);
  if (!from) throw new Error("Roadmap source key has no api path");
  const username = docsHomeStorySession.user.username ?? "";
  const groupRoots = new Set<string>();
  return {
    from,
    destination: apiPathFromUiPath(DRIVE_TRASH_UI_PATH, username, groupRoots),
    to: resolveFreeName(roadmap.title, new Set<string>()),
  };
}

function createDocsTrashStoryOperations(
  renameItem: DriveAPIOperations["renameItem"],
): DriveAPIOperations {
  const base = createMockHomeOperations();
  const username = docsHomeStorySession.user.username ?? "";
  const groupRoots = new Set<string>();
  const userRoot = apiPathFromUiPath("My Drive", username, groupRoots);
  const trashPath = apiPathFromUiPath(DRIVE_TRASH_UI_PATH, username, groupRoots);
  return {
    ...base,
    renameItem,
    listAllDirectoryEntries: async (at) => {
      if (normalizeApiVirtualPath(at) === userRoot) {
        return [{ name: DRIVE_TRASH_DIR_NAME, path: trashPath, type: "dir" }];
      }
      return [];
    },
  };
}

function DocsTrashConfirmHarness({ renameItem }: { renameItem: DriveAPIOperations["renameItem"] }) {
  const [operations] = useState(() => createDocsTrashStoryOperations(renameItem));
  return (
    <DocsHomeWorkspace
      session={session}
      operations={operations}
      fetcher={createPaginatedFetcher(FIXTURES)}
      shareOperations={createMockDriveShareOperations()}
      onOpenFile={() => {}}
      onCreateDocument={() => {}}
      onLogout={() => {}}
    />
  );
}

/** Row overflow confirms Move to Trash and renames into the user trash folder. */
export const MoveToTrash: StoryObj<typeof DocsTrashConfirmHarness> = {
  name: "Move to Trash",
  tags: ["vitest-ci"],
  args: { renameItem: fn(async () => createDriveAppBootstrap().data) },
  render: (args) => <DocsTrashConfirmHarness renameItem={args.renameItem} />,
  play: async ({ args }) => {
    const canvas = within(document.body);
    await expect(await canvas.findByText("Roadmap 2026")).toBeInTheDocument();
    const row = canvas.getByText("Roadmap 2026").closest("tr");
    if (!row) throw new Error("Expected Roadmap 2026 in a list row");
    await userEvent.click(within(row).getByRole("button", { name: "More actions" }));
    const menu = await canvas.findByRole("menu");
    await userEvent.click(
      await within(menu).findByRole("menuitem", { name: driveLabels.detailDelete }),
    );
    const dialog = await canvas.findByRole("alertdialog", {
      name: docsLabels.homeMoveToTrashTitle,
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: docsLabels.homeMoveToTrashAction }),
    );
    const { from, destination, to } = docsTrashRenameExpectation();
    await waitFor(() =>
      expect(args.renameItem).toHaveBeenCalledWith(
        expect.objectContaining({ from, destination, to }),
      ),
    );
  },
};

/** Row overflow menu includes Share when share operations are wired (Drive home parity). */
export const ShareFromRowMenu: Story = {
  name: "Share (row menu)",
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
    shareOperations: createMockDriveShareOperations(),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    // Wait for the rows so the list is stable before opening menus.
    const row = (await canvas.findByText("Roadmap 2026")).closest("tr");
    if (!row) throw new Error("Expected Roadmap 2026 in a list row");

    await userEvent.click(within(row).getByRole("button", { name: "More actions" }));
    // MenuItem does not forward Radix item props, so the row is a button inside the menu.
    const menu = await body.findByRole("menu");
    await userEvent.click(
      await within(menu).findByRole("menuitem", { name: driveLabels.detailShare }),
    );
    await expect(
      await body.findByRole("dialog", { name: "Share Roadmap 2026" }),
    ).toBeInTheDocument();
  },
};

/** Matches Drive: single click selects the row, double click opens it. */
export const SelectVsOpen: Story = {
  name: "Select vs open (SST)",
  tags: ["vitest-ci"],
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
    onOpenFile: fn(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const cell = await canvas.findByText("Roadmap 2026");
    const row = cell.closest("tr");
    if (!row) throw new Error("Expected the document to render in a list row");

    await userEvent.click(cell);
    await waitFor(() => expect(row).toHaveClass("drive-list-row--selected"));
    await expect(args.onOpenFile).not.toHaveBeenCalled();

    await userEvent.dblClick(cell);
    await waitFor(() => expect(args.onOpenFile).toHaveBeenCalled());
  },
};

/**
 * Column headers sort the list (suite list norm). Docs opens newest first; a click on
 * Name sorts A→Z, a second click Z→A.
 */
export const SortByColumn: Story = {
  name: "Sort by column",
  tags: ["vitest-ci"],
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("Roadmap 2026");
    const titles = () =>
      Array.from(
        canvasElement.querySelectorAll(
          ".drive-list-row .drive-list-row__name .truncate.font-medium",
        ),
      ).map((cell) => cell.textContent?.trim() ?? "");
    const byName = (a: string, b: string) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

    await expect(canvas.getByRole("columnheader", { name: /Last modified/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );

    await userEvent.click(canvas.getByRole("button", { name: "Name" }));
    await waitFor(() =>
      expect(canvas.getByRole("columnheader", { name: /Name/ })).toHaveAttribute(
        "aria-sort",
        "ascending",
      ),
    );
    await expect(titles()).toEqual([...titles()].sort(byName));

    await userEvent.click(canvas.getByRole("button", { name: "Name" }));
    await waitFor(() =>
      expect(canvas.getByRole("columnheader", { name: /Name/ })).toHaveAttribute(
        "aria-sort",
        "descending",
      ),
    );
    await expect(titles()).toEqual([...titles()].sort((a, b) => byName(b, a)));
  },
};

/** From All Docs the picker opens in Personal, ready to create; the name skips taken ones. */
export const CreateUniqueName: Story = {
  name: "Create (unique name)",
  tags: ["vitest-ci"],
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
    // Live listing already contains Untitled.md, so the create flow must skip it.
    operations: createMockHomeOperations([], ["Untitled.md"]),
    onCreateDocument: fn(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole("button", { name: "New document" }));
    const dialog = await body.findByRole("dialog", { name: "New document" });
    const dialogScope = within(dialog);
    await expect(dialogScope.getByText("Personal")).toBeInTheDocument();
    // All Docs is a home, not a filter: no jump (the open dialog hides the page from the tree).
    await expect(
      canvas.getByRole("heading", { name: "All Docs", hidden: true }),
    ).toBeInTheDocument();
    await userEvent.click(await dialogScope.findByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(args.onCreateDocument).toHaveBeenCalledWith("/users/alice/Untitled 2.md"),
    );
  },
};

/** With a drive open in the sidebar, the picker opens in that drive. */
export const CreateFromSelectedDrive: Story = {
  name: "Create (open drive)",
  tags: ["vitest-ci"],
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
    operations: createMockHomeOperations([], ["Untitled.md"]),
    onCreateDocument: fn(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);

    await expect(await canvas.findByText("Roadmap 2026")).toBeInTheDocument();
    // Drives found in the rows join the sidebar list; choose once it has settled.
    await waitFor(async () => {
      await userEvent.click(canvas.getByRole("button", { name: "engineering" }));
      await expect(canvas.getByRole("heading", { name: "engineering" })).toBeInTheDocument();
    });

    await userEvent.click(await canvas.findByRole("button", { name: "New document" }));
    const dialog = await body.findByRole("dialog", { name: "New document" });
    const dialogScope = within(dialog);
    // The open drive is the folder: no picker, the document lands there.
    await expect(dialogScope.queryByText("engineering")).toBeNull();

    await userEvent.click(await dialogScope.findByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(args.onCreateDocument).toHaveBeenCalledWith("/groups/engineering/Untitled 2.md"),
    );
  },
};

/** From Recent (or Shared with me, Starred, Trash) Docs opens Personal first. */
export const CreateFromRecent: Story = {
  name: "Create (from Recent)",
  tags: ["vitest-ci"],
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
    operations: createMockHomeOperations([], ["Untitled.md"]),
    onCreateDocument: fn(),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);

    await userEvent.click(await canvas.findByRole("button", { name: "Recent" }));
    await userEvent.click(await canvas.findByRole("button", { name: "New document" }));
    await expect(
      await canvas.findByRole("heading", { name: "Personal", hidden: true }),
    ).toBeInTheDocument();

    const dialog = await body.findByRole("dialog", { name: "New document" });
    await userEvent.click(await within(dialog).findByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(args.onCreateDocument).toHaveBeenCalledWith("/users/alice/Untitled 2.md"),
    );
  },
};

export const Empty: Story = {
  args: {
    fetcher: createPaginatedFetcher([]),
  },
};

/** Cached browse listing with muted unavailable rows (mock tier). */
export const OfflineCachedListing: Story = {
  name: "Offline (cached listing)",
  render: () => <OfflineCachedListingHarness />,
  parameters: {
    docs: {
      description: {
        story:
          "Docs home browse served from cached unified-search rows with muted rows for docs not available offline.",
      },
    },
  },
};

function OfflineCachedListingHarness() {
  const files = mapStoryDocsHomeResults(FIXTURES);
  return (
    <div className="docs-workspace docs-home-workspace" style={{ height: "100dvh" }}>
      <DocsHomePane
        labels={docsLabels}
        files={files}
        loading={false}
        loadingMore={false}
        hasMore={false}
        error={null}
        query=""
        onQueryChange={() => {}}
        viewMode="list"
        onViewModeChange={() => {}}
        onLoadMore={() => {}}
        onOpenFile={() => {}}
        sidebarOpen={false}
        onToggleSidebar={() => {}}
      />
    </div>
  );
}

/** Pane-only surface (header + list) with static mock data and grid/list toggle. */
export const Pane: StoryObj<typeof DocsHomePane> = {
  render: () => <DocsHomePaneHarness />,
  parameters: {
    docs: {
      description: {
        story: "The `DocsHomePane` in isolation: view-mode toggle, Location column, and load more.",
      },
    },
  },
};

/** Grid tiles use the document kind icon (no markdown body preview). */
export const GridView: StoryObj<typeof DocsHomePane> = {
  name: "Grid view",
  tags: ["vitest-ci"],
  render: () => <DocsHomePaneHarness initialViewMode="grid" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("button", { name: "Roadmap 2026" })).toBeInTheDocument();
    await expect(canvas.queryByText(/Preview of Roadmap/i)).not.toBeInTheDocument();
  },
};

function DocsHomePaneHarness({ initialViewMode = "list" }: { initialViewMode?: ViewMode }) {
  const [viewMode, setViewMode] = useState<ViewMode>(initialViewMode);
  const [query, setQuery] = useState("");
  const files = mapDocsHomeResults(FIXTURES, session.user.username ?? "alice", {
    personalDriveLabel: docsLabels.homeMyDrive,
  });
  return (
    <div className="docs-workspace docs-home-workspace" style={{ height: "100dvh" }}>
      <DocsHomePane
        labels={docsLabels}
        files={files}
        loading={false}
        loadingMore={false}
        hasMore
        error={null}
        query={query}
        onQueryChange={setQuery}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        onLoadMore={() => {}}
        onOpenFile={() => {}}
        sidebarOpen={false}
        onToggleSidebar={() => {}}
      />
    </div>
  );
}

/** #1851: in the installed iPhone app the list header and menu toggle stay below the status bar. */
export const UnderStatusBar: Story = {
  name: "Under the iPhone status bar",
  tags: ["vitest-ci"],
  decorators: [withStatusBarInset],
  globals: {
    viewport: { value: "mobile1", isRotated: false },
  },
  args: {
    fetcher: createPaginatedFetcher(FIXTURES),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Roadmap 2026")).toBeInTheDocument();
    const main = canvasElement.querySelector<HTMLElement>(".workspace-app-layout__main");
    await expect(main).toBeTruthy();
    const toggle = within(main!).getAllByRole("button", { name: /sidebar/i })[0];
    await expect(offsetFromStoryTop(canvasElement, toggle)).toBeGreaterThanOrEqual(
      STATUS_BAR_INSET_PX,
    );
  },
};
