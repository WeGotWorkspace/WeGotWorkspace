import { formatDocLastEdited } from "@/docs-core/src/docs-last-edited";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import { DocsStatsTags } from "@/docs-core/src/docs-stats-tags";
import { type DocsTextCountsStore, useDocsTextCounts } from "@/docs-core/src/use-docs-text-stats";
import { detailFooterLastEditedTag } from "@/workspace-shell/src/detail-footer-last-edited-tag";

export type DocsFooterTagsProps = {
  labels: DocsUILabels;
  wordCount: number;
  characterCount: number;
  /** Pages while a paper size is chosen; null without. */
  pageCount: number | null;
  lastSavedAt: string | null | undefined;
  /** A save is waiting or failed: the last-edited tag shows the busy label. */
  busy: boolean;
  busyLabel: string;
  pendingSync: boolean;
};

/** The Docs footer's meta tags: pages and the count menu, then when it was last edited. */
export function DocsFooterTags({
  labels,
  wordCount,
  characterCount,
  pageCount,
  lastSavedAt,
  busy,
  busyLabel,
  pendingSync,
}: DocsFooterTagsProps) {
  return (
    <>
      <DocsStatsTags
        wordCount={wordCount}
        characterCount={characterCount}
        statsWordsLabel={labels.statsWords}
        statsCharactersLabel={labels.statsCharacters}
        pageCount={pageCount}
        statsPagesLabel={labels.statsPages}
        statsMenuLabel={labels.statsMenu}
      />
      {detailFooterLastEditedTag({
        lastEdited: formatDocLastEdited(lastSavedAt),
        editedLabel: labels.editedLabel,
        busy,
        busyLabel,
        sync: pendingSync ? "pending" : lastSavedAt ? "saved" : undefined,
      })}
    </>
  );
}

/** {@link DocsFooterTags} reading the counts from their store, so only the footer renders per key. */
export function DocsFooterTagsLive({
  counts,
  ...props
}: Omit<DocsFooterTagsProps, "wordCount" | "characterCount"> & { counts: DocsTextCountsStore }) {
  const { wordCount, characterCount } = useDocsTextCounts(counts);
  return <DocsFooterTags {...props} wordCount={wordCount} characterCount={characterCount} />;
}
