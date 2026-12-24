/**
 * Sheet refs (YCSV §3.2, §8.2): any non-empty text, unique per file case-insensitively.
 * A new sheet's ref starts as a slug of its name, written so formulas need no quotes
 * (`Q1 overzicht` → `q1_overzicht`), and stays editable.
 */
export function slugSheetRef(name: string): string {
  const slug = name
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[\s\-–—./]+/gu, "_")
    .replace(/[^\p{L}\p{N}_]/gu, "")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  if (!slug) return "";
  return /^\p{N}/u.test(slug) ? `_${slug}` : slug;
}

export type SheetRefProblem = "empty" | "taken";

/** Why `ref` cannot be used (`taken` holds the other sheets' refs), or null. */
export function sheetRefProblem(ref: string, taken: readonly string[]): SheetRefProblem | null {
  const value = ref.trim();
  if (!value) return "empty";
  const lower = value.toLowerCase();
  return taken.some((other) => other.toLowerCase() === lower) ? "taken" : null;
}
