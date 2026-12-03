import { useState } from "react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { DetailFooterMenuTag } from "@/workspace-shell/src/detail-footer-menu-tag";

export const DOCS_STATS = ["words", "characters", "pages"] as const;
export type DocsStat = (typeof DOCS_STATS)[number];

/** The choice is this device's, like other view preferences; it survives a reload. */
export const DOCS_STAT_KEY = "wgw.ui.docs.stat";

function readStat(): DocsStat {
  try {
    const raw = window.localStorage.getItem(DOCS_STAT_KEY);
    return (DOCS_STATS as readonly string[]).includes(raw ?? "") ? (raw as DocsStat) : "words";
  } catch {
    return "words";
  }
}

function writeStat(next: DocsStat) {
  try {
    window.localStorage.setItem(DOCS_STAT_KEY, next);
  } catch {
    // Private mode can reject the write; this tab keeps the choice.
  }
}

export type DocsStatsTagsProps = {
  wordCount: number;
  characterCount: number;
  statsWordsLabel: (count: number) => string;
  statsCharactersLabel: (count: number) => string;
  /** Pages in the document; only given while a paper size is chosen. */
  pageCount?: number | null;
  statsPagesLabel?: (count: number) => string;
  /** Accessible name of the menu trigger, led by the count it shows (WCAG 2.5.3). */
  statsMenuLabel?: (current: string) => string;
};

/**
 * Footer meta tags for the shared `WorkspaceDetailFooter` `tags` slot: one count, words
 * unless the person picked characters, with a menu for the other (the Sheets footer's
 * aggregate pattern). With paper, pages is a third choice under the two counts.
 */
export function DocsStatsTags({
  wordCount,
  characterCount,
  statsWordsLabel,
  statsCharactersLabel,
  pageCount = null,
  statsPagesLabel,
  statsMenuLabel = (current) => current,
}: DocsStatsTagsProps) {
  const [picked, setPicked] = useState<DocsStat>(readStat);
  const pagesLabel = pageCount != null && statsPagesLabel ? statsPagesLabel(pageCount) : null;
  // Pages only exist with a paper size: without one the footer falls back to words.
  const chosen: DocsStat = picked === "pages" && pagesLabel == null ? "words" : picked;
  const text: Record<DocsStat, string> = {
    words: statsWordsLabel(wordCount),
    characters: statsCharactersLabel(characterCount),
    pages: pagesLabel ?? "",
  };

  const choose = (stat: DocsStat): DropdownMenuEntry => ({
    id: stat,
    label: text[stat],
    checked: chosen === stat,
    onClick: () => {
      setPicked(stat);
      writeStat(stat);
    },
  });
  // Pages sit under the two counts, set apart, and only when there is a page count.
  const items: DropdownMenuEntry[] = [
    choose("words"),
    choose("characters"),
    ...(pagesLabel != null
      ? [{ type: "separator" as const, id: "pages-sep" }, choose("pages")]
      : []),
  ];

  return (
    <>
      <span className="docs-workspace__stats-footer-tag--stat">
        <DetailFooterMenuTag
          label={text[chosen]}
          ariaLabel={statsMenuLabel(text[chosen])}
          items={items}
          testId="docs-stat"
        />
      </span>
    </>
  );
}
