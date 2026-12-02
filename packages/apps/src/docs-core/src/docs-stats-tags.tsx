import { useState } from "react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { Tag } from "@/tag/src/tag";
import { DetailFooterMenuTag } from "@/workspace-shell/src/detail-footer-menu-tag";
import { FOOTER_TAG_COLORS } from "@/workspace-shell/src/detail-footer-tag-colors";

export const DOCS_STATS = ["words", "characters"] as const;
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
 * Footer meta tags for the shared `WorkspaceDetailFooter` `tags` slot: the page count
 * (with paper only) and one count, words unless the person picked characters, with a
 * menu for the other (the Sheets footer's aggregate pattern).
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
  const [chosen, setChosen] = useState<DocsStat>(readStat);
  const text: Record<DocsStat, string> = {
    words: statsWordsLabel(wordCount),
    characters: statsCharactersLabel(characterCount),
  };

  const items: DropdownMenuEntry[] = DOCS_STATS.map((stat) => ({
    id: stat,
    label: text[stat],
    checked: chosen === stat,
    onClick: () => {
      setChosen(stat);
      writeStat(stat);
    },
  }));

  return (
    <>
      {pageCount != null && statsPagesLabel ? (
        <span className="docs-workspace__stats-footer-tag--pages">
          <Tag label={statsPagesLabel(pageCount)} colors={FOOTER_TAG_COLORS} />
        </span>
      ) : null}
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
