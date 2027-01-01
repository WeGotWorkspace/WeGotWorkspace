import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Editor } from "@tiptap/react";
import {
  useDocsTextCounts,
  useDocsTextStats,
  useDocsTextStatsStore,
} from "@/docs-core/src/use-docs-text-stats";

let text = "one two";

vi.mock("@/text-editor-core/src/text-editor-track-changes", () => ({
  editorHasPendingTrackChanges: () => true,
  getAcceptedTextEditorContent: () => text,
}));

function fakeEditor() {
  const listeners = new Set<(arg: { transaction: { docChanged: boolean } }) => void>();
  const editor = {
    isDestroyed: false,
    on: (_: string, fn: never) => listeners.add(fn),
    off: (_: string, fn: never) => listeners.delete(fn),
  };
  const fire = () => listeners.forEach((fn) => fn({ transaction: { docChanged: true } }));
  return { editor: editor as unknown as Editor, fire };
}

describe("useDocsTextStats source view", () => {
  it("skips editor reads in source view, counts source, and refresh reads the editor", async () => {
    text = "one two";
    const { editor, fire } = fakeEditor();
    const { result, rerender } = renderHook(
      ({ viewSource }) => useDocsTextStats(editor, "markdown", false, viewSource),
      { initialProps: { viewSource: true } },
    );
    expect(result.current.stats.wordCount).toBe(2);

    act(() => result.current.countSource("a b c"));
    expect(result.current.stats.wordCount).toBe(3);

    text = "one two three four";
    fire();
    await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(result.current.stats.wordCount).toBe(3);

    act(() => result.current.refresh());
    expect(result.current.stats.wordCount).toBe(4);

    text = "x";
    rerender({ viewSource: false });
    expect(result.current.stats.wordCount).toBe(1);
  });

  it("reads a new editor once while source view stays open", () => {
    text = "one two";
    const first = fakeEditor();
    const second = fakeEditor();
    const { result, rerender } = renderHook(
      ({ editor }) => useDocsTextStats(editor, "markdown", false, true),
      { initialProps: { editor: first.editor as Editor | null } },
    );
    expect(result.current.stats.wordCount).toBe(2);
    rerender({ editor: null });
    expect(result.current.stats.wordCount).toBe(0);
    text = "a b c";
    rerender({ editor: second.editor });
    expect(result.current.stats.wordCount).toBe(3);
  });
});

describe("useDocsTextStatsStore", () => {
  it("renders the caller again only when the outline changes; the counts reader on each count", async () => {
    text = "one two";
    const { editor, fire } = fakeEditor();
    let callerRenders = 0;
    const { result } = renderHook(() => {
      callerRenders += 1;
      return useDocsTextStatsStore(editor, "markdown", false, false);
    });
    let readerRenders = 0;
    const reader = renderHook(() => {
      readerRenders += 1;
      return useDocsTextCounts(result.current.counts);
    });
    expect(reader.result.current.wordCount).toBe(2);
    const callerBefore = callerRenders;
    const readerBefore = readerRenders;

    text = "one two three";
    fire();
    await act(() => new Promise((r) => setTimeout(r, 5)));
    expect(reader.result.current.wordCount).toBe(3);
    expect(readerRenders).toBe(readerBefore + 1);
    expect(callerRenders).toBe(callerBefore);
  });
});
