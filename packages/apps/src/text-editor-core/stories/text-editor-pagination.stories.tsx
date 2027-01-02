import "@/text-editor-core/src/text-editor-page-engine-register";
import { useCallback, useRef } from "react";
import type { Editor } from "@tiptap/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { TextEditor } from "@/text-editor-core/src/text-editor";
import type { TextEditorPageSetup } from "@/lib/page-format";

import "@/text-editor-core/src/text-editor.css";

const A4: TextEditorPageSetup = {
  format: "a4",
  orientation: "portrait",
  layout: "pages",
  fitToScreen: true,
};

/** About 40 A4 pages of headings, paragraphs and lists: no tables, whose width follows the pane. */
function longDocumentHtml(): string {
  const out: string[] = [];
  for (let c = 1; c <= 12; c++) {
    out.push(`<h1>Chapter ${c}</h1>`);
    for (let p = 0; p < 9; p++) {
      const words = "The quick brown fox jumps over the lazy dog, then naps in the sun. ";
      out.push(`<p>Paragraph ${p + 1} of chapter ${c}. ${words.repeat(4 + ((c + p) % 5))}</p>`);
    }
    out.push(`<h2>Notes on chapter ${c}</h2><ul><li>one point</li><li>another point</li></ul>`);
  }
  return out.join("");
}

type PaneState = { editor: Editor | null; rounds: number[] };
const panes = new Map<string, PaneState>();

/** A Docs page column; records every page count it draws. */
function Pane({ name, width }: { name: string; width: number }) {
  const observer = useRef<MutationObserver | null>(null);
  const state = useRef<PaneState>({ editor: null, rounds: [] });
  panes.set(name, state.current);
  const track = useCallback((host: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!host) return;
    observer.current = new MutationObserver(() => {
      const count = host.querySelector(".text-editor-page-chrome")?.children.length ?? 0;
      const seen = state.current.rounds;
      if (count > 0 && count !== seen.at(-1)) seen.push(count);
    });
    observer.current.observe(host, { childList: true, subtree: true });
  }, []);
  return (
    <div ref={track} data-pane={name} className="text-editor flex" style={{ width, height: 700 }}>
      <TextEditor
        format="markdown"
        content="# Draft"
        formatBar={false}
        autofocus={false}
        pageSetup={A4}
        onEditorReady={(editor) => {
          state.current.editor = editor;
        }}
      />
    </div>
  );
}

function FittedAndFullSize() {
  return (
    <div style={{ display: "flex", gap: 16 }}>
      <Pane name="full" width={1000} />
      <Pane name="fitted" width={420} />
    </div>
  );
}

/** For each top-level block: the page its top and its bottom are on. */
function pagesOfBlocks(pane: Element): { count: number; blocks: string[] } {
  const dom = pane.querySelector(".ProseMirror");
  if (!dom) return { count: 0, blocks: [] };
  const breakers = Array.from(dom.querySelectorAll(".text-editor-page-chrome .breaker"))
    .map((el) => el.getBoundingClientRect().bottom)
    .sort((a, b) => a - b);
  const pageOf = (y: number) => breakers.filter((bottom) => bottom <= y + 0.5).length;
  const blocks = Array.from(dom.children)
    .filter((el) => !el.matches("[data-page-engine-widget]"))
    .map((el) => {
      const rect = el.getBoundingClientRect();
      return `${pageOf(rect.top)}-${pageOf(rect.bottom - 1)}`;
    });
  return { count: breakers.length, blocks };
}

/** Waits until both panes keep the same page count for a while. */
async function settled(full: Element, fitted: Element, atLeast: number): Promise<void> {
  let last = "";
  let stableSince = 0;
  await waitFor(
    () => {
      const counts = [pagesOfBlocks(full).count, pagesOfBlocks(fitted).count];
      const now = performance.now();
      if (JSON.stringify(counts) !== last) {
        last = JSON.stringify(counts);
        stableSince = now;
      }
      expect(Math.min(...counts)).toBeGreaterThanOrEqual(atLeast);
      expect(now - stableSince).toBeGreaterThan(1500);
    },
    { timeout: 30_000, interval: 100 },
  );
}

const meta = {
  title: "UI/Patterns/TextEditor/Pagination",
  parameters: { layout: "fullscreen" },
  render: () => <FittedAndFullSize />,
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A page column shrunk to fit a narrow pane breaks its pages exactly where the full-size one
 * does. After a long paste it settles in about as many layout rounds as the full-size one,
 * instead of adding a fraction of the missing pages per round (#3308).
 */
export const FittedPagesBreakLikeFullSize: Story = {
  name: "Fitted pages break like full-size pages",
  tags: ["vitest-ci"],
  play: async ({ canvasElement }) => {
    const full = canvasElement.querySelector("[data-pane='full']")!;
    const fitted = canvasElement.querySelector("[data-pane='fitted']")!;
    await waitFor(() =>
      expect(panes.get("fitted")?.editor && panes.get("full")?.editor).toBeTruthy(),
    );
    await settled(full, fitted, 1);
    const scale = fitted.querySelector<HTMLElement>(".ProseMirror")!.style.transform;
    await expect(scale).toMatch(/^scale\(0\.\d+\)$/);

    const html = longDocumentHtml();
    for (const name of ["full", "fitted"]) {
      const pane = panes.get(name)!;
      pane.rounds.length = 0;
      pane.editor!.commands.insertContentAt(pane.editor!.state.doc.content.size, html);
    }
    await settled(full, fitted, 20);

    await expect(pagesOfBlocks(fitted)).toEqual(pagesOfBlocks(full));
    await expect(panes.get("fitted")!.rounds.length).toBeLessThanOrEqual(
      panes.get("full")!.rounds.length + 1,
    );
  },
};
