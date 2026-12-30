import { describe, expect, it, vi } from "vitest";
import {
  createMirrorRowParser,
  memoPerRecord,
  shareUnchanged,
} from "@/lib/offline/core/stable-rows";

type Row = { id: string; name: string; tags?: string[] };

describe("shareUnchanged", () => {
  it("returns the previous value when the new one is equal", () => {
    const prev = { rows: [{ id: "a", name: "A", tags: ["x"] }], total: 1 };
    const next = { rows: [{ id: "a", name: "A", tags: ["x"] }], total: 1 };
    expect(shareUnchanged(prev, next)).toBe(prev);
  });

  it("keeps unchanged rows and replaces only the changed one", () => {
    const prev: Row[] = [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ];
    const next: Row[] = [
      { id: "a", name: "A" },
      { id: "b", name: "B2" },
      { id: "c", name: "C" },
    ];
    const shared = shareUnchanged(prev, next);
    expect(shared).not.toBe(prev);
    expect(shared[0]).toBe(prev[0]);
    expect(shared[1]).toBe(next[1]);
    expect(shared[2]).toBe(prev[2]);
  });

  it("matches rows by id, so an inserted row does not change the rows after it", () => {
    const prev: Row[] = [
      { id: "a", name: "A" },
      { id: "c", name: "C" },
    ];
    const next: Row[] = [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ];
    const shared = shareUnchanged(prev, next);
    expect(shared).toHaveLength(3);
    expect(shared[0]).toBe(prev[0]);
    expect(shared[1]).toBe(next[1]);
    expect(shared[2]).toBe(prev[1]);
  });

  it("returns a new array when a row is removed or the order changes", () => {
    const a = { id: "a", name: "A" };
    const b = { id: "b", name: "B" };
    expect(shareUnchanged([a, b], [{ ...a }])).toEqual([a]);
    const reordered = shareUnchanged([a, b], [{ ...b }, { ...a }]);
    expect(reordered).toEqual([b, a]);
    expect(reordered[0]).toBe(b);
    expect(reordered[1]).toBe(a);
  });

  it("notices an added or removed key", () => {
    const prev = { a: 1 } as Record<string, unknown>;
    expect(shareUnchanged(prev, { a: 1, b: undefined })).not.toBe(prev);
    expect(shareUnchanged({ a: 1, b: 2 } as Record<string, unknown>, { a: 1 })).toEqual({ a: 1 });
  });

  it("keeps a Set with the same members", () => {
    const prev = new Set(["a", "b"]);
    expect(shareUnchanged(prev, new Set(["b", "a"]))).toBe(prev);
    const changed = new Set(["a"]);
    expect(shareUnchanged(prev, changed)).toBe(changed);
  });

  it("treats null, primitives and class instances as values", () => {
    expect(shareUnchanged<unknown>(null, { a: 1 })).toEqual({ a: 1 });
    expect(shareUnchanged<unknown>({ a: 1 }, null)).toBeNull();
    expect(shareUnchanged(Number.NaN, Number.NaN)).toBeNaN();
    const date = new Date(0);
    const sameTime = new Date(0);
    expect(shareUnchanged(date, sameTime)).toBe(sameTime);
  });
});

describe("createMirrorRowParser", () => {
  it("gives the same object for a row whose JSON did not change", () => {
    const parse = createMirrorRowParser();
    const first = parse<Row>([
      { data: JSON.stringify({ id: "a", name: "A" }) },
      { data: JSON.stringify({ id: "b", name: "B" }) },
    ]);
    const second = parse<Row>([
      { data: JSON.stringify({ id: "a", name: "A" }) },
      { data: JSON.stringify({ id: "b", name: "B2" }) },
    ]);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(second[1]).toEqual({ id: "b", name: "B2" });
  });

  it("forgets rows that were not in the last read", () => {
    const parse = createMirrorRowParser();
    const row = { data: JSON.stringify({ id: "a", name: "A" }) };
    const first = parse<Row>([row]);
    parse<Row>([]);
    expect(parse<Row>([row])[0]).not.toBe(first[0]);
  });
});

describe("memoPerRecord", () => {
  it("derives once per record object", () => {
    const derive = vi.fn((row: Row) => row.name.toUpperCase());
    const memo = memoPerRecord(derive);
    const row = { id: "a", name: "a" };
    expect(memo(row)).toBe("A");
    expect(memo(row)).toBe("A");
    expect(derive).toHaveBeenCalledTimes(1);
    expect(memo({ ...row, name: "b" })).toBe("B");
    expect(derive).toHaveBeenCalledTimes(2);
  });
});
