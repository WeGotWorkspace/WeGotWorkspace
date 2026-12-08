import type { ReportItem } from "./import";

export type Collector = {
  add(kind: ReportItem["kind"], what: string, cell?: string): void;
  items(): ReportItem[];
};

export function collector(): Collector {
  const map = new Map<string, ReportItem>();
  return {
    add(kind, what, cell) {
      const key = `${kind}\u0000${what}`;
      let item = map.get(key);
      if (!item) {
        item = { kind, what, cells: [] };
        map.set(key, item);
      }
      if (cell) item.cells?.push(cell);
    },
    items: () =>
      [...map.values()].map((item) =>
        item.cells?.length ? item : { kind: item.kind, what: item.what },
      ),
  };
}
