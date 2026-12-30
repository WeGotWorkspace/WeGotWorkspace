import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createSharedStore, useStoreSelector } from "@/lib/offline/core/shared-store";

type Snapshot = { rows: { id: string; name: string }[]; label: string };

describe("createSharedStore", () => {
  it("keeps unchanged rows and does not notify when nothing changed", () => {
    const anna = { id: "a", name: "Anna" };
    const store = createSharedStore<Snapshot>({ rows: [anna], label: "x" });
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.get();

    store.set({ rows: [{ id: "a", name: "Anna" }], label: "x" });
    expect(store.get()).toBe(before);
    expect(listener).not.toHaveBeenCalled();

    store.set({
      rows: [
        { id: "a", name: "Anna" },
        { id: "b", name: "Bob" },
      ],
      label: "x",
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get().rows[0]).toBe(anna);
  });
});

describe("useStoreSelector", () => {
  it("renders a reader only when its selection changes", () => {
    const store = createSharedStore<Snapshot>({ rows: [], label: "x" });
    const selectLabel = (value: Snapshot) => value.label;
    let renders = 0;
    function Reader() {
      renders += 1;
      return <span>{useStoreSelector(store, selectLabel)}</span>;
    }
    const { container } = render(<Reader />);
    expect(renders).toBe(1);

    act(() => store.set({ rows: [{ id: "a", name: "Anna" }], label: "x" }));
    expect(renders).toBe(1);

    act(() => store.set({ rows: [{ id: "a", name: "Anna" }], label: "y" }));
    expect(renders).toBe(2);
    expect(container.textContent).toBe("y");
  });

  it("hands back the last selection while it is equal", () => {
    const store = createSharedStore<Snapshot>({ rows: [], label: "x" });
    const selectNames = (value: Snapshot) => value.rows.map((row) => row.name).sort();
    const sameNames = (a: string[], b: string[]) => a.join() === b.join();
    const seen: string[][] = [];
    function Reader() {
      seen.push(useStoreSelector(store, selectNames, sameNames));
      return null;
    }
    render(<Reader />);
    act(() => store.set({ rows: [{ id: "a", name: "Anna" }], label: "x" }));
    act(() => store.set({ rows: [{ id: "a", name: "Anna" }], label: "y" }));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(["Anna"]);
  });
});
