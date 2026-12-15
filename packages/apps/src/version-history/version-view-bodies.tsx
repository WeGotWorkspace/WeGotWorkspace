import type { ReactNode } from "react";
import { useMemo } from "react";
import { diffLines } from "./version-diff";

/** Above this size a version shows without diff marks: the diff would block the page. */
export const MAX_VIEW_DIFF_CHARS = 2_000_000;

export type VersionBodyProps = {
  /** The text shown (the newer side of the comparison). */
  newer: string;
  /** The text it is compared with (the older side); null shows no marks. */
  older: string | null;
  /**
   * Which comparison this is (version and mode). A body that builds state from its texts
   * keys on it; the Docs body keeps its editor and swaps the text in place instead.
   */
  id?: string;
  /**
   * Which side is the selected version: "older" in Compare with Now (the version is the
   * older side), "newer" against the previous version. A body that shows one side as a whole
   * (the Sheets grid) shows this one.
   */
  selected?: "newer" | "older";
  /** The version bar, for a body that shows it in its own toolbar slot (`toolbarClassName`). */
  toolbar?: ReactNode;
};

/** Any other text file: line numbers and a line diff (red older, green newer). */
export function VersionTextBody({ newer, older }: VersionBodyProps) {
  const rows = useMemo(
    () =>
      older === null || newer.length + older.length > MAX_VIEW_DIFF_CHARS
        ? diffLines(newer, newer)
        : diffLines(older, newer),
    [newer, older],
  );
  return (
    <div className="version-text-diff" role="table">
      {rows.map((row, index) => (
        <div
          key={index}
          role="row"
          className="version-text-diff__row"
          data-op={row.op === "equal" ? undefined : row.op}
        >
          <span role="cell" className="version-text-diff__no">
            {row.op === "delete" ? row.oldNo : row.newNo}
          </span>
          <span role="cell" className="version-text-diff__sign" aria-hidden>
            {row.op === "delete" ? "−" : row.op === "insert" ? "+" : ""}
          </span>
          <span role="cell" className="version-text-diff__text">
            {row.text || " "}
          </span>
        </div>
      ))}
    </div>
  );
}
