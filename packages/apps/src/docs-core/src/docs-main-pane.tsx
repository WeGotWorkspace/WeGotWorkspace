import type { ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { Eye } from "lucide-react";
import { TextEditor, TEXT_EDITOR_FORMAT_BAR_FULL } from "@/text-editor-core/src";
import { formatDocLastEdited } from "@/docs-core/src/docs-last-edited";
import { DocsStatsTags } from "@/docs-core/src/docs-stats-tags";
import type { useDocsController } from "@/docs-core/src/use-docs-controller";
import { detailFooterLastEditedTag } from "@/workspace-shell/src/detail-footer-last-edited-tag";
import { WorkspaceDetailFooter } from "@/workspace-shell/src/workspace-detail-footer";
import type { TextEditorPageSetup } from "@/lib/page-format";
import { useDocsFonts } from "@/lib/use-docs-fonts";
import { useIsMobile } from "@/hooks/use-mobile";
import { docsFontsDialog } from "@/docs-core/src/collab/docs-format-bar-config";

type DocsController = ReturnType<typeof useDocsController>;

export type DocsMainPaneProps = {
  controller: DocsController;
  fileKey: string;
  viewSource: boolean;
  /** Plain-language reason the document is read-only, shown above the editor. */
  readOnlyNotice?: string;
  /** The person's page setup: pages on screen and the print paper size. */
  pageSetup?: TextEditorPageSetup;
  onEditorReady: (editor: Editor | null) => void;
  /** Document tools pinned to the footer start (page size, source view). */
  footerStart?: ReactNode;
};

export function DocsMainPane({
  controller,
  fileKey,
  viewSource,
  readOnlyNotice,
  pageSetup,
  onEditorReady,
  footerStart,
}: DocsMainPaneProps) {
  const docFonts = useDocsFonts(fileKey === "mock" ? null : fileKey);
  // From md the bar floats as a pill over the sheet (the editor's shared floating bar).
  const barFloats = !useIsMobile();
  if (controller.loading) {
    return <p className="docs-workspace__loading">Loading…</p>;
  }

  if (controller.loadError) {
    return (
      <div className="docs-workspace__error">
        <p>{controller.labels.loadError}</p>
      </div>
    );
  }

  if (!controller.hasFile) {
    return (
      <div className="docs-workspace__empty">
        <p className="docs-workspace__empty-title">{controller.labels.emptyTitle}</p>
        <p className="docs-workspace__empty-description">{controller.labels.emptyDescription}</p>
      </div>
    );
  }

  const isPlainText = controller.isPlainTextDocument;

  return (
    <div
      className="docs-workspace__editor"
      data-typography
      data-heading-font={docFonts.fonts.headings}
      data-body-font={docFonts.fonts.body}
      data-body-leading={docFonts.fonts.bodyLineHeight}
    >
      {readOnlyNotice ? (
        <p className="docs-workspace__read-only-notice" role="note">
          <Eye className="docs-workspace__read-only-notice-icon" aria-hidden />
          <span>{readOnlyNotice}</span>
        </p>
      ) : null}
      <TextEditor
        key={fileKey}
        format={controller.editorFormat}
        content={controller.content}
        editable={!controller.readOnly}
        ariaLabel={controller.labels.editor}
        sheetFill
        className={barFloats ? "editor-floating-bar" : undefined}
        viewSource={viewSource}
        formatBar={
          isPlainText || controller.readOnly
            ? false
            : {
                groups: TEXT_EDITOR_FORMAT_BAR_FULL,
                showPrint: false,
                size: "lg",
                fontsDialog: docsFontsDialog(docFonts),
              }
        }
        onUpdate={({ content }) => controller.onContentChange(content)}
        onEditorReady={onEditorReady}
        pageSetup={pageSetup}
      />
      <WorkspaceDetailFooter
        className="docs-workspace__stats-footer"
        start={footerStart}
        tags={
          <>
            <DocsStatsTags
              wordCount={controller.wordCount}
              characterCount={controller.characterCount}
              statsWordsLabel={controller.labels.statsWords}
              statsCharactersLabel={controller.labels.statsCharacters}
            />
            {detailFooterLastEditedTag({
              lastEdited: formatDocLastEdited(controller.lastSavedAt),
              editedLabel: controller.labels.editedLabel,
            })}
          </>
        }
      />
    </div>
  );
}
