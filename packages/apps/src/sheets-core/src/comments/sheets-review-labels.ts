import { mergeDocsLabels, type DocsUILabels } from "@/docs-core/src/docs-labels";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** The Docs review labels, worded for comments on cells. */
export function sheetsReviewLabels(labels: SheetsLabels): DocsUILabels {
  return mergeDocsLabels({
    reviewSidebarTitle: labels.commentsTitle,
    reviewCloseSidebar: labels.commentsClose,
    reviewEmpty: labels.commentsEmpty,
    reviewEmptyResolved: labels.commentsEmptyResolved,
    reviewCountOne: labels.commentsCountOne,
    reviewCountMany: labels.commentsCountMany,
    reviewFilterAria: labels.commentsFilterAria,
  } as Partial<Record<keyof DocsUILabels, unknown>> as Partial<DocsUILabels>);
}
