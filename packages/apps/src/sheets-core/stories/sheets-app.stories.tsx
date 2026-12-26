import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import type { WgwUnifiedSearchResult } from "@/lib/api/wgw/search";
import type { DocsHomeFetcher } from "@/lib/files/docs-home-listing";
import { SHEETS_HOME_KIND } from "@/lib/files/file-home-kind";
import { createMockDriveShareOperations } from "@/lib/api/mock/drive-share-mock";
import { DocsHomeWorkspace } from "@/docs-core/src/docs-home-workspace";
import {
  createDocsHomePaginatedFetcher,
  createMockDocsHomeOperations,
  docsHomeStorySession,
} from "@/docs-core/stories/docs-home-story-shared";
import { sheetsHomeLabels } from "@/sheets-core/src/sheets-home-labels";
import "@/docs-core/src/docs-workspace.css";
import "@/docs-core/src/docs-home-workspace.css";

const NOW = 1_750_000_000;
const DAY = 24 * 60 * 60;

function file(id: number, sourceKey: string, ageDays: number): WgwUnifiedSearchResult {
  const name = sourceKey.split("/").pop() ?? sourceKey;
  const extension = name.split(".").pop() ?? "";
  return {
    id,
    sourceType: "file",
    sourceKey,
    title: name,
    extension,
    category: extension === "md" ? "document" : "spreadsheet",
    contentType: extension === "md" ? "text/markdown" : "text/csv",
    size: 2048 + id * 41,
    // The search API sends ISO 8601 UTC (#3137).
    modifiedAt: new Date((NOW - ageDays * DAY) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    snippet: "",
    metadata: { path: `/${sourceKey}` },
  };
}

/** Spreadsheets next to a Doc: the home asks the server for `.ycsv` and `.csv` only. */
const FILES = [
  file(1, "users/alice/Budget 2027.ycsv", 0),
  file(2, "groups/finance/Expenses.csv", 1),
  file(3, "users/alice/Roadmap 2026.md", 2),
  file(4, "groups/finance/Forecast.ycsv", 5),
];

/** The story's search endpoint filters by extension, as the server does. */
function sheetsFetcher(): DocsHomeFetcher {
  const all = createDocsHomePaginatedFetcher(FILES);
  return (params) => {
    const extensions = new Set(params.extensions ?? []);
    const fetchOnly = createDocsHomePaginatedFetcher(
      FILES.filter((item) => extensions.size === 0 || extensions.has(item.extension ?? "")),
    );
    return extensions.size === 0 ? all(params) : fetchOnly(params);
  };
}

/**
 * Sheets home, the start screen of `SheetsApp` at `/sheets`: the Docs home component with
 * the spreadsheet file kind (`SHEETS_HOME_KIND`): it lists `.ycsv` and `.csv`, and "New
 * spreadsheet" creates `Untitled.ycsv`. The spreadsheet itself (`SheetsCollabWorkspace`)
 * needs the live collab server; see "Features/Sheets/Live spreadsheet".
 */
const meta: Meta<typeof DocsHomeWorkspace> = {
  title: "Features/Sheets/Home",
  component: DocsHomeWorkspace,
  parameters: { layout: "fullscreen", routerPath: "/sheets" },
  args: {
    kind: SHEETS_HOME_KIND,
    labels: sheetsHomeLabels,
    className: "sheets-home-workspace",
    session: docsHomeStorySession,
    operations: createMockDocsHomeOperations(),
    shareOperations: createMockDriveShareOperations(),
    fetcher: sheetsFetcher(),
    onOpenFile: fn(),
    onCreateDocument: fn(),
    onLogout: () => {},
  },
};

export default meta;
type Story = StoryObj<typeof DocsHomeWorkspace>;

export const Home: Story = {
  name: "Spreadsheets",
  tags: ["vitest-ci"],
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("button", { name: "New spreadsheet" })).toBeVisible();
    await expect(await canvas.findByText("Budget 2027.ycsv")).toBeVisible();
    await expect(await canvas.findByText("Expenses.csv")).toBeVisible();
    // A Doc is not a spreadsheet.
    await expect(canvas.queryByText(/Roadmap 2026/)).toBeNull();
    await expect(canvas.getAllByText("Sheets").length).toBeGreaterThan(0);

    await userEvent.dblClick(await canvas.findByText("Budget 2027.ycsv"));
    await expect(args.onOpenFile).toHaveBeenCalled();
  },
};

export const Empty: Story = {
  name: "No spreadsheets yet",
  args: { fetcher: createDocsHomePaginatedFetcher([]) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("No spreadsheets yet")).toBeVisible();
  },
};
