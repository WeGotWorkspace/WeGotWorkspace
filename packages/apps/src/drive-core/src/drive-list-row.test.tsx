import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DriveListView } from "@/drive-core/src/drive-list-view";
import { driveLabels } from "@/drive-core/src/drive-labels";
import type { DriveFile } from "@/lib/files/drive-models";

// Counts row renders: the avatar renders once per row render.
const avatarRenders = vi.hoisted(() => new Map<string, number>());
vi.mock("@/drive-core/src/drive-file-avatar", () => ({
  DriveFileAvatar: ({ file }: { file: DriveFile }) => {
    avatarRenders.set(file.id, (avatarRenders.get(file.id) ?? 0) + 1);
    return null;
  },
}));

const noop = () => {};
const dragHandlers = { onDragStart: noop, onDragEnd: noop };

function file(id: string): DriveFile {
  return {
    id,
    category: "document",
    date: "Now",
    title: `${id}.md`,
    excerpt: "",
    body: [],
    notebook: "",
    tags: [],
    wordCount: 0,
    parent: "My Drive",
    kind: "doc",
    size: "2.0 KB",
    apiPath: `/users/alice/${id}.md`,
  };
}

const items = [file("a"), file("b"), file("c")];
const starred = {};
const selectedIds: string[] = [];
// Stable handlers, as the Drive and Docs home panes hand them down.
const props = {
  items,
  activeId: null,
  selectedIds,
  starred,
  labels: driveLabels,
  inTrash: false,
  selectionMode: false,
  isTouch: false,
  isItemDragging: () => false,
  itemDragHandlers: () => dragHandlers,
  folderDropZoneProps: () => ({}),
  onSelect: noop,
  onOpen: noop,
  onStar: noop,
  onDownload: noop,
  onRename: noop,
  onMove: noop,
  onTrash: noop,
  onLongPress: noop,
};

afterEach(() => {
  cleanup();
  avatarRenders.clear();
});

describe("DriveListRow", () => {
  it("repaints only the row whose badge changed (#3270)", () => {
    const { rerender } = render(
      <DriveListView {...props} offlinePendingSyncIds={new Set(["a"])} />,
    );
    expect([...avatarRenders.values()]).toEqual([1, 1, 1]);

    // The availability pass finished "a" and queued "b": only those two rows change.
    rerender(<DriveListView {...props} offlinePendingSyncIds={new Set(["b"])} />);
    expect(Object.fromEntries(avatarRenders)).toEqual({ a: 2, b: 2, c: 1 });
    const pending = screen.getAllByLabelText("Pending sync");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.closest("tr")?.getAttribute("data-list-item-id")).toBe("b");
  });

  it("repaints every row when a shared handler changes", () => {
    const { rerender } = render(<DriveListView {...props} />);
    rerender(<DriveListView {...props} onShare={() => {}} />);
    expect(Object.fromEntries(avatarRenders)).toEqual({ a: 2, b: 2, c: 2 });
  });

  it("keeps rows still when onOpen changes", () => {
    const { rerender } = render(<DriveListView {...props} />);
    rerender(<DriveListView {...props} onOpen={() => {}} />);
    expect(Object.fromEntries(avatarRenders)).toEqual({ a: 1, b: 1, c: 1 });
  });
});
