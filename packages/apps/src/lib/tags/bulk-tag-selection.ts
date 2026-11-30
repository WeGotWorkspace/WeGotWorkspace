/** What a bulk tag dialog shows for a selection (#2402): the items it can change and the rest. */
export type BulkTagSelection<T extends { id: string; tags: readonly string[] }> = {
  /** Items the person may tag. */
  writable: T[];
  /** How many selected items were left out because they are read-only or cannot be tagged. */
  skipped: number;
  /** Every tag on the writable items, sorted: removing one takes it off all of them. */
  tags: string[];
};

/** Splits a selection into the items a person may tag and the rest, and lists their tags. */
export function bulkTagSelection<T extends { id: string; tags: readonly string[] }>(
  selected: readonly T[],
  canTag: (item: T) => boolean,
): BulkTagSelection<T> {
  const writable = selected.filter(canTag);
  const tags = [...new Set(writable.flatMap((item) => item.tags))].sort((a, b) =>
    a.localeCompare(b),
  );
  return { writable, skipped: selected.length - writable.length, tags };
}
