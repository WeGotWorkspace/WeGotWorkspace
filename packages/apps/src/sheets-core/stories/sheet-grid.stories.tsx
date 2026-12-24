import { useEffect } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type * as Y from "yjs";
import { setLocalSheetPresence } from "@/sheets-core/src/collab/presence";
import { isMac } from "@/sheets-core/src/grid/grid-shared";
import { SheetView } from "@/sheets-core/src/model/view";
import { sheetIds } from "@/sheets-core/src/model/workbook";
import {
  cellAt,
  centreOf,
  clickCell,
  drag,
  expectCellText,
  focusHolder,
  MOD,
  nameBox,
  pressOn,
} from "./sheet-play";
import { bigSeed, EMPTY_SEED, MULTI_SEED, UX_SEED, wideSeed } from "./sheet-seeds";
import {
  fileCells,
  SheetGridHarness,
  useDocFromText,
  useTwoUserSessions,
  type SheetGridHarnessProps,
} from "./sheets-story-scope";

declare global {
  interface Window {
    __sheetDoc?: Y.Doc;
  }
}

type DemoProps = Omit<SheetGridHarnessProps, "doc"> & { seed: string };

function GridDemo({ seed, ...props }: DemoProps) {
  const doc = useDocFromText(seed);
  return (
    <main className="flex h-dvh min-h-0 flex-col">
      <SheetGridHarness doc={doc} onDoc={(d) => (window.__sheetDoc = d)} {...props} />
    </main>
  );
}

const PEOPLE = [
  { id: "anna", name: "Anna", color: "#d6336c" },
  { id: "ben", name: "Ben", color: "#2b8a3e" },
];
const CHRIS = { id: "chris", name: "Chris", color: "#e8590c" };

/** Spike 6: two people on synced docs side by side, plus Chris who only walks around. */
function TwoUsersDemo({ seed, remoteWindowMs }: { seed: string; remoteWindowMs?: number }) {
  const { docs, awareness, bot } = useTwoUserSessions(seed);
  useEffect(() => {
    const doc = docs[0]!;
    const sheetId = sheetIds(doc)[0]!;
    const view = new SheetView(doc, sheetId);
    const rid = (i: number) => view.rowIds[Math.min(i, view.rowIds.length - 1)]!;
    const cid = (i: number) => view.colIds[Math.min(i, view.colIds.length - 1)]!;
    const stops = [
      [1, 2, 1, 2],
      [1, 1, 3, 1],
      [2, 0, 2, 0],
      [5, 0, 5, 3],
    ] as const;
    let i = 0;
    const step = () => {
      const [r1, c1, r2, c2] = stops[i % stops.length]!;
      bot.setLocalStateField("user", CHRIS);
      setLocalSheetPresence(bot, {
        sheetId,
        active: { rowId: rid(r1), colId: cid(c1) },
        ranges: [
          { anchor: { rowId: rid(r1), colId: cid(c1) }, head: { rowId: rid(r2), colId: cid(c2) } },
        ],
        editing: false,
      });
      i += 1;
    };
    step();
    const timer = window.setInterval(step, 1600);
    return () => {
      window.clearInterval(timer);
      view.destroy();
    };
  }, [docs, bot]);
  return (
    <main className="grid h-dvh min-h-0 grid-cols-2 gap-2">
      <h1 className="sr-only">Two people in one sheet</h1>
      {docs.map((doc, i) => (
        <section
          key={PEOPLE[i]!.id}
          aria-label={`${PEOPLE[i]!.name}'s screen`}
          className="flex min-h-0 min-w-0 flex-col"
        >
          <SheetGridHarness
            doc={doc}
            awareness={awareness[i]}
            user={PEOPLE[i]}
            remoteWindowMs={remoteWindowMs}
          />
        </section>
      ))}
    </main>
  );
}

const meta = {
  title: "Features/Sheets/Grid",
  component: GridDemo,
  args: { seed: UX_SEED, focusModel: "cell", engine: "main", touchVariant: "b" },
  argTypes: {
    seed: { control: false },
    focusModel: { control: "inline-radio", options: ["cell", "descendant"] },
    engine: { control: "inline-radio", options: ["main", "worker"] },
    touchVariant: { control: "inline-radio", options: ["a", "b"] },
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof GridDemo>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Spike 6 seed: formulas, a totals row and two error cells. */
export const Default: Story = {};

/** One frozen data row under the column names. */
export const FrozenRow: Story = {
  args: { seed: bigSeed(200) },
  play: async () => {
    const doc = window.__sheetDoc!;
    const view = new SheetView(doc, sheetIds(doc)[0]!);
    doc.transact(() => view.meta.set("frozen_rows", 1), "local");
    view.destroy();
  },
};

/**
 * Many rows (2,500): about 30 render; select, jump to the end and the status sum still work.
 * Was 10,000, which takes over 30 s on CI until #3000 fixes load time growing with rows².
 */
export const ManyRows: Story = {
  args: { seed: bigSeed(2_500) },
  play: async ({ canvasElement }) => {
    await clickCell(canvasElement, 0, 2);
    await waitFor(() =>
      expect(canvasElement.querySelectorAll('[role="row"]').length).toBeLessThan(80),
    );
    focusHolder(canvasElement).focus();
    await userEvent.keyboard(`{${MOD}>}{ArrowDown}{/${MOD}}`);
    await waitFor(() => expect(nameBox(canvasElement).value).toBe("bedrag2500"));
  },
};

/**
 * Spike 8, rows and columns windowed: 2,500 rows × 30 columns. The spike's 10,000 rows take
 * over a minute because load time grows with rows² (#3000); back to 10,000 once that is
 * fixed. A longer timeout for every story would only make a hanging story slower to fail.
 */
export const Wide: Story = { args: { seed: wideSeed(2_500, 30) } };

/** Spike 8: the one-input focus model (aria-activedescendant) instead of roving cell focus. */
export const DescendantFocus: Story = { args: { focusModel: "descendant" } };

/** An empty 4 × 20 sheet. */
export const Empty: Story = { args: { seed: EMPTY_SEED } };

/** Two sheets with cross-sheet refs; formulas evaluated in a worker. */
export const CrossSheetWorker: Story = { args: { seed: MULTI_SEED, engine: "worker" } };

/** Spike 6 multi-caret: two people side by side and a third walking around. */
export const TwoUsers: Story = {
  render: (args) => <TwoUsersDemo seed={args.seed} remoteWindowMs={1500} />,
};

/** Type over a cell, Enter commits and moves down; ⌘/Ctrl+Z undoes it (per-user undo). */
export const TypeEnterUndo: Story = {
  play: async ({ canvasElement }) => {
    await clickCell(canvasElement, 0, 0);
    await waitFor(() => expect(nameBox(canvasElement).value).toBe("product1"));
    await userEvent.keyboard("{Enter}");
    const input = await within(canvasElement).findByTestId("cell-input");
    await userEvent.clear(input);
    await userEvent.type(input, "Peren{Enter}");
    await expectCellText(canvasElement, 0, 0, "Peren");
    await waitFor(() => expect(nameBox(canvasElement).value).toBe("product2"));
    await expect(fileCells(window.__sheetDoc!)[0]?.[0]).toBe("Peren");
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    await expectCellText(canvasElement, 0, 0, "Appels");
  },
};

/** Spike 6 item 4: formula autocomplete, signature help and coloured refs. */
export const FormulaAutocomplete: Story = {
  play: async ({ canvasElement }) => {
    await clickCell(canvasElement, 0, 5);
    await userEvent.keyboard("{Enter}");
    const input = await within(canvasElement).findByTestId("cell-input");
    await userEvent.clear(input);
    await userEvent.type(input, "=SU");
    const list = await within(canvasElement).findByTestId("autocomplete");
    await expect(within(list).getAllByRole("option")[0]).toHaveTextContent("SUM");
    await userEvent.keyboard("{Tab}");
    await waitFor(() => expect(input).toHaveValue("=SUM("));
    await userEvent.type(input, "aantal1:aantal4)");
    await expect(canvasElement.querySelector(".sx-o-ref")).not.toBeNull();
    await userEvent.keyboard("{Enter}");
    await expectCellText(canvasElement, 0, 5, "12");
  },
};

const LIST_SEED = `---
ycsv_version: 1
name: Boodschappen
columns:
  - ref: product
    type: string
  - ref: categorie
    type: string
    validate:
      list: [groente, zuivel, bakkerij]
---
product,categorie
Appels,groente
Kaas,zuivel
Brood,
`;

/** A column with allowed values: the cell's dropdown, ⌥↓, and typing completes from the list. */
export const AllowedValuesDropdown: Story = {
  args: { seed: LIST_SEED },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await clickCell(canvasElement, 2, 1);
    await userEvent.click(await canvas.findByTestId("cell-list-button"));
    const list = await canvas.findByTestId("autocomplete");
    await expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["groente", "zuivel", "bakkerij"]);
    await userEvent.click(within(list).getByRole("option", { name: "bakkerij" }));
    await expectCellText(canvasElement, 2, 1, "bakkerij");

    await clickCell(canvasElement, 0, 1);
    await userEvent.keyboard("{Enter}");
    const input = await canvas.findByTestId("cell-input");
    await userEvent.clear(input);
    await userEvent.type(input, "zu");
    const typed = await canvas.findByTestId("autocomplete");
    await expect(within(typed).getAllByRole("option")).toHaveLength(1);
    await userEvent.keyboard("{Enter}");
    await expectCellText(canvasElement, 0, 1, "zuivel");

    await clickCell(canvasElement, 1, 1);
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    const opened = await canvas.findByTestId("autocomplete");
    await expect(within(opened).getByRole("option", { selected: true })).toHaveTextContent(
      "zuivel",
    );
    await userEvent.keyboard("{Escape}{Escape}");
    await expectCellText(canvasElement, 1, 1, "zuivel");
  },
};

const CHECK_SEED = `---
ycsv_version: 1
name: Taken
columns:
  - ref: taak
    type: string
  - ref: klaar
    type: boolean
---
taak,klaar
Melk,true
Brood,false
Kaas,
`;

/** A yes/no column draws checkboxes: a click or Space ticks, the stored value is true / false. */
export const CheckboxColumn: Story = {
  args: { seed: CHECK_SEED },
  play: async ({ canvasElement }) => {
    const box = (r: number) => cellAt(canvasElement, r, 1)!;
    await expect(box(0)).toHaveAttribute("aria-checked", "true");
    await expect(box(1)).toHaveAttribute("aria-checked", "false");
    pressOn(box(1).querySelector(".sx-check")!);
    await waitFor(() => expect(box(1)).toHaveAttribute("aria-checked", "true"));
    // A finger tap ticks it too, once.
    pressOn(box(2).querySelector(".sx-check")!, { pointerType: "touch" });
    await waitFor(() => expect(box(2)).toHaveAttribute("aria-checked", "true"));
    await userEvent.keyboard(" ");
    await waitFor(() => expect(box(2)).toHaveAttribute("aria-checked", "false"));
    await userEvent.keyboard(" ");
    await waitFor(() => expect(box(2)).toHaveAttribute("aria-checked", "true"));
    await userEvent.keyboard(" ");
    await waitFor(() => expect(box(2)).toHaveAttribute("aria-checked", "false"));
  },
};

/** Sort from the cell menu: the rows move in the file; ⌘/Ctrl+Z puts them back. */
export const SortRows: Story = {
  args: { seed: LIST_SEED },
  play: async ({ canvasElement }) => {
    await clickCell(canvasElement, 0, 0);
    const cell = cellAt(canvasElement, 0, 0)!;
    const { x, y } = centreOf(cell);
    cell.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 2,
      }),
    );
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await body.findByRole("menuitem", { name: "Sort sheet Z → A" }));
    await waitFor(() =>
      expect(fileCells(window.__sheetDoc!).map((row) => row[0])).toEqual([
        "Kaas",
        "Brood",
        "Appels",
      ]),
    );
    // The header shows the sort; a changed value puts the rows out of order.
    const arrow = await within(canvasElement).findByTestId("sort-indicator");
    await expect(arrow).toHaveAttribute("data-state", "desc");
    await expect(within(canvasElement).getByTestId("colhead-0")).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    await clickCell(canvasElement, 2, 0);
    await userEvent.keyboard("{Enter}");
    const input = await within(canvasElement).findByTestId("cell-input");
    await userEvent.clear(input);
    await userEvent.type(input, "Zalm{Enter}");
    await waitFor(() =>
      expect(within(canvasElement).getByTestId("sort-indicator")).toHaveAttribute(
        "data-state",
        "stale",
      ),
    );
    // Sorting again goes through the menu; the arrow only shows the state.
    const head = cellAt(canvasElement, 0, 0)!;
    const at = centreOf(head);
    head.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: at.x,
        clientY: at.y,
        button: 2,
      }),
    );
    await userEvent.click(await body.findByRole("menuitem", { name: "Sort sheet Z → A" }));
    await waitFor(() =>
      expect(fileCells(window.__sheetDoc!).map((row) => row[0])).toEqual(["Zalm", "Kaas", "Brood"]),
    );
    await expect(within(canvasElement).getByTestId("sort-indicator")).toHaveAttribute(
      "data-state",
      "desc",
    );
    // Undo: the re-sort, the edit, then the first sort.
    focusHolder(canvasElement).focus();
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}{${MOD}>}z{/${MOD}}`);
    focusHolder(canvasElement).focus();
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    await waitFor(() =>
      expect(fileCells(window.__sheetDoc!).map((row) => row[0])).toEqual([
        "Appels",
        "Kaas",
        "Brood",
      ]),
    );
  },
};

/** Spike 6 item 3: drag the fill handle down; a number series continues. */
export const FillHandle: Story = {
  args: { seed: bigSeed(40) },
  play: async ({ canvasElement }) => {
    await clickCell(canvasElement, 0, 0);
    const handle = await within(canvasElement).findByTestId("fill-handle");
    const target = cellAt(canvasElement, 3, 0)!;
    // Select two cells first so the fill continues the series (1, 2 → 3, 4).
    await clickCell(canvasElement, 1, 0, { shiftKey: true });
    await drag(within(canvasElement).getByTestId("fill-handle") ?? handle, centreOf(target));
    await waitFor(() => expect(fileCells(window.__sheetDoc!)[3]?.[0]).toBe("4"));
  },
};

/** Spike 6 item 5: copy a range, paste it somewhere else (our TSV + HTML payload). */
export const CopyPaste: Story = {
  play: async ({ canvasElement }) => {
    await clickCell(canvasElement, 0, 0);
    await clickCell(canvasElement, 1, 1, { shiftKey: true });
    focusHolder(canvasElement).focus();
    const data = new DataTransfer();
    focusHolder(canvasElement).dispatchEvent(
      new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }),
    );
    await expect(data.getData("text/plain")).toBe("Appels\t6\nBrood\t2");
    await clickCell(canvasElement, 2, 5);
    focusHolder(canvasElement).dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
    );
    await waitFor(() => expect(fileCells(window.__sheetDoc!)[2]?.[5]).toBe("Appels"));
  },
};

/** Spike 6 item 6: the row menu (suite dropdown at the pointer) inserts a row. */
export const ContextMenuInsertRow: Story = {
  play: async ({ canvasElement }) => {
    const rowsBefore = fileCells(window.__sheetDoc!).length;
    await clickCell(canvasElement, 1, 0);
    const cell = cellAt(canvasElement, 1, 0)!;
    const { x, y } = centreOf(cell);
    cell.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 2,
      }),
    );
    const body = within(canvasElement.ownerDocument.body);
    const item = await body.findByRole("menuitem", { name: /Insert 1 row above|Insert row above/ });
    await userEvent.click(item);
    await waitFor(() => expect(fileCells(window.__sheetDoc!).length).toBe(rowsBefore + 1));
  },
};

/** Merged cells (#2661): `merges` in the file draws one cell across its range; the others are not drawn. */
export const MergedCells: Story = {
  args: {
    seed: UX_SEED.replace(
      "defs:\n",
      "merges:\n  - product1:aantal2\n  - notitie1:notitie3\ndefs:\n",
    ),
  },
  play: async ({ canvasElement }) => {
    const merged = cellAt(canvasElement, 0, 0)!;
    await waitFor(() => expect(merged).toHaveAttribute("aria-colspan", "2"));
    expect(merged).toHaveAttribute("aria-rowspan", "2");
    expect(cellAt(canvasElement, 1, 0)).toBeNull();
    expect(cellAt(canvasElement, 0, 1)).toBeNull();
  },
};

/** View-only: the checkboxes show their state, a click or Space changes nothing. */
export const CheckboxReadOnly: Story = {
  args: { seed: CHECK_SEED, readOnly: true },
  play: async ({ canvasElement }) => {
    const box = (r: number) => cellAt(canvasElement, r, 1)!;
    pressOn(box(1).querySelector(".sx-check")!);
    await clickCell(canvasElement, 1, 1);
    await userEvent.keyboard(" ");
    await expect(box(0)).toHaveAttribute("aria-checked", "true");
    await expect(box(1)).toHaveAttribute("aria-checked", "false");
  },
};

const LONG =
  "A long note that does not fit on one line: it wraps onto more lines and the row grows to show all of it.";
const WRAP_SEED = `---
ycsv_version: 1
columns:
  - ref: product
    name: Product
    type: string
    width: 140
  - ref: notitie
    name: Notitie
    type: string
    width: 220
    style:
      wrap: true
---
product,notitie
${Array.from({ length: 300 }, (_, i) => `Item ${i + 1},${i % 3 === 0 ? `"${LONG}"` : "short"}`).join("\n")}
`;

const rowHeight = (root: HTMLElement, r: number) =>
  cellAt(root, r, 1)!.closest<HTMLElement>('[role="row"]')!.getBoundingClientRect().height;

/** A wrapped column: rows with long text grow, short rows keep the default, and a dragged edge sets a height. */
export const WrapText: Story = {
  args: { seed: WRAP_SEED },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(cellAt(canvasElement, 0, 1)).not.toBeNull());
    expect(cellAt(canvasElement, 0, 1)!.classList.contains("is-wrap")).toBe(true);
    const tall = rowHeight(canvasElement, 0);
    expect(tall).toBeGreaterThan(60);
    expect(rowHeight(canvasElement, 1)).toBeLessThan(tall);
    // Selecting a cell far down still lands on the right row (windowing with mixed heights).
    const grid = canvasElement.querySelector<HTMLElement>('[data-testid="grid"]')!;
    grid.scrollTop = 4000;
    grid.dispatchEvent(new Event("scroll"));
    await waitFor(() => expect(canvasElement.querySelector('[role="gridcell"]')).not.toBeNull());
    grid.scrollTop = 0;
    grid.dispatchEvent(new Event("scroll"));
    await waitFor(() => expect(cellAt(canvasElement, 1, 1)).not.toBeNull());
    // Dragging the edge under row 2 makes it 120 px; the file keeps it as row_heights.
    const edge = canvasElement.querySelector<HTMLElement>('[data-testid="rowresize-1"]')!;
    const from = centreOf(edge);
    await drag(edge, { x: from.x, y: from.y + 84 });
    await waitFor(() => expect(rowHeight(canvasElement, 1)).toBeGreaterThan(110));
    const text = (await import("@/sheets-core/src/model/file")).docToText(window.__sheetDoc!);
    expect(text).toMatch(/row_heights:\n\s+"?2"?: 1\d\d/);
  },
};

const LINKS_SEED = `---
ycsv_version: 1
name: Links
columns:
  - ref: A
  - ref: B
---
link,note
https://example.org/plain,tekst
"=HYPERLINK(""https://example.org/label"",""Open the site"")",x
"=HYPERLINK(""javascript:alert(1)"",""Not a link"")",y
`;

/** #2663: a URL and a HYPERLINK cell are links; an unsafe scheme is text. Opens only when asked. */
export const LinksInCells: Story = {
  args: { seed: LINKS_SEED },
  play: async ({ canvasElement }) => {
    const opened: string[] = [];
    const realOpen = window.open;
    window.open = ((url?: string | URL) => {
      opened.push(String(url));
      return null;
    }) as typeof window.open;
    try {
      await waitFor(() => expect(cellAt(canvasElement, 0, 0)).not.toBeNull());
      await expectCellText(canvasElement, 2, 0, "Open the site");
      await expect(canvasElement.querySelectorAll("a.sx-link[href]").length).toBe(2);
      await expect(cellAt(canvasElement, 3, 0)!.querySelector("a")).toBeNull();
      // The real grid captures the pointer on its scroller, so a `click` never reaches the
      // cell: only pointerdown/up through the grid's own handlers may open a link.
      const press = (r: number, c: number, init: PointerEventInit = {}) => {
        const el = cellAt(canvasElement, r, c)!;
        const { x, y } = centreOf(el);
        for (const type of ["pointerdown", "pointerup"] as const)
          el.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: x - 25,
              clientY: y,
              button: 0,
              pointerType: "mouse",
              ...init,
            }),
          );
      };
      const pause = () => new Promise((r) => setTimeout(r, 500));
      // A first click only selects; a second, separate click on the active cell opens.
      press(2, 0);
      await expect(opened).toEqual([]);
      await pause();
      press(2, 0);
      await waitFor(() => expect(opened).toEqual(["https://example.org/label"]));
      // Ctrl/⌘-click opens from a cell that is not active, and "Open link" is in its menu.
      press(1, 0, isMac ? { metaKey: true } : { ctrlKey: true });
      await waitFor(() => expect(opened).toHaveLength(2));
      // Double-clicking a link cell that is not active edits it and does not open the link.
      press(0, 0);
      await pause();
      press(2, 0);
      press(2, 0);
      const dbl = centreOf(cellAt(canvasElement, 2, 0)!);
      cellAt(canvasElement, 2, 0)!.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          clientX: dbl.x - 25,
          clientY: dbl.y,
        }),
      );
      await waitFor(() =>
        expect(canvasElement.querySelector(".sx-input-wrap.is-editing")).not.toBeNull(),
      );
      await expect(opened).toHaveLength(2);
      await userEvent.keyboard("{Escape}");
      // Double-clicking a link cell that is already active edits it and does not open the link.
      await pause();
      const before = opened.length;
      press(2, 0);
      press(2, 0);
      cellAt(canvasElement, 2, 0)!.dispatchEvent(
        new MouseEvent("dblclick", {
          bubbles: true,
          cancelable: true,
          clientX: dbl.x - 25,
          clientY: dbl.y,
        }),
      );
      await waitFor(() =>
        expect(canvasElement.querySelector(".sx-input-wrap.is-editing")).not.toBeNull(),
      );
      await pause();
      await expect(opened).toHaveLength(before);
      await userEvent.keyboard("{Escape}");
      // An unsafe address never opens.
      press(3, 0);
      await pause();
      press(3, 0);
      await expect(opened).toHaveLength(2);
    } finally {
      window.open = realOpen;
    }
  },
};
