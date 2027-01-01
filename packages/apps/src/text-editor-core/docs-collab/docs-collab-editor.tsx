import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useEditor, type Editor, type UseEditorOptions } from "@tiptap/react";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { Transaction } from "@tiptap/pm/state";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import { type TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import { collabEditorContentGetter } from "./docs-collab-editor-getter";
import { checkEditorShowsYDocWhenIdle } from "./docs-collab-editor-shows-doc";
import {
  TextEditorFormatBar,
  type TextEditorFormatBarConfig,
  resolveTextEditorFormatBarConfig,
} from "@/text-editor-core/src/text-editor-format-bar";
import { createCollaborativeTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import type { DocsImageContentFetcher } from "@/text-editor-core/src/text-editor-image-content";
import { getCommentMarkIdFromTarget } from "@/text-editor-core/src/text-editor-comment-commands";
import { isLiveEditor } from "@/text-editor-core/src/text-editor-live";
import { getTrackChangeIdFromTarget } from "@/text-editor-core/src/text-editor-track-changes";
import { TextEditorSheet } from "@/text-editor-core/src/text-editor-sheet";
import { TextEditorFrame } from "@/text-editor-core/src/text-editor-frame";
import { useTextEditorSourceSync } from "@/text-editor-core/src/use-text-editor-source-sync";
import type { DocsCollabCommentControlLabels } from "@/text-editor-core/docs-collab/docs-collab-labels";
import { textEditorRootAttributes } from "@/text-editor-core/src/text-editor-root-attributes";
import type { TextEditorPageSetup } from "@/lib/page-format";
import {
  useTextEditorPageSetup,
  textEditorPaginated,
} from "@/text-editor-core/src/use-text-editor-page-setup";
import { DocsCollabCommentControl } from "./docs-collab-comment-control";

import { TextEditorSelectionBar } from "@/text-editor-core/src/text-editor-selection-bar";
import {
  useCanHover,
  type TextEditorFloatingBarPosition,
} from "@/text-editor-core/src/use-selection-bar-position";
import {
  EDITOR_FLOATING_BAR_CLASS,
  useFormatBarFloats,
} from "@/text-editor-core/src/use-format-bar-floats";
import { cn } from "@/lib/utils";
import "@/text-editor-core/src/text-editor.css";

export type DocsCollabEditorProps = {
  ydoc: Y.Doc;
  awareness: Awareness;
  user: { name: string; color: string; username?: string };
  /** Principal plus document, so the suggestion author id survives a remount. */
  trackChangesUserKey: string;
  format?: TextEditorContentFormat;
  formatBar?: boolean | TextEditorFormatBarConfig;
  sheetFill?: boolean;
  viewSource?: boolean;
  /** When false, the TipTap surface rejects typing (view / comment-only). */
  editable?: boolean;
  /** Accessible name of the editable textbox (e.g. "Document", "Note"). */
  ariaLabel?: string;
  /**
   * TipTap mount focus. Default focuses the end of an editable doc (existing
   * notes) without scrolling the caret into view — the workspace detail
   * scrollport should stay at the top on open/select. Pass `false` when
   * another field (e.g. a new-note title) should keep focus.
   */
  autofocus?: UseEditorOptions["autofocus"];
  /**
   * When true, formatting controls on the bar are disabled (comment-only share).
   * Comment control remains independently gated via `commentsDisabled`.
   */
  formattingDisabled?: boolean;
  className?: string;
  /** @deprecated Prefer `onContentChange`; kept for compatibility paths. */
  onMarkdownChange?: (getMarkdown: () => string) => void;
  onContentChange?: (getContent: () => string) => void;
  onEditorReady?: (editor: Editor | null) => void;
  onCommentActivated?: (commentId: string, clickPos: number) => void;
  onSuggestionActivated?: (changeId: string) => void;
  onAddCommentFromSelection?: () => void;
  canAddCommentFromSelection?: boolean;
  commentsDisabled?: boolean;
  commentsDisabledTitle?: string;
  commentControlLabels?: DocsCollabCommentControlLabels;
  commentsOverlay?: ReactNode;
  suggestionsOverlay?: ReactNode;
  /** Opens the Docs Drive image picker from slash + toolbar. */
  onInsertImage?: () => void;
  /** Opens the picker to swap the picture at this position (image bar > Replace). */
  onReplaceImage?: (pos: number) => void;
  fetchImageContent?: DocsImageContentFetcher;
  /** Docs only: the person's page setup. Turns on pages and the Page break slash item. */
  pageSetup?: TextEditorPageSetup;
};

/** True when someone already put the focus in another field while the document loaded. */
function focusIsElsewhere(editorRoot: HTMLElement): boolean {
  const active = document.activeElement;
  return active !== null && active !== document.body && !editorRoot.contains(active);
}

export function DocsCollabEditor({
  ydoc,
  awareness,
  user,
  trackChangesUserKey,
  format = "markdown",
  formatBar = true,
  sheetFill = false,
  viewSource = false,
  editable = true,
  ariaLabel,
  autofocus,
  formattingDisabled = false,
  className,
  onMarkdownChange,
  onContentChange,
  onEditorReady,
  onCommentActivated,
  onSuggestionActivated,
  onAddCommentFromSelection,
  canAddCommentFromSelection = false,
  commentsDisabled = false,
  commentsDisabledTitle,
  commentControlLabels,
  commentsOverlay,
  suggestionsOverlay,
  onInsertImage,
  onReplaceImage,
  fetchImageContent,
  pageSetup,
}: DocsCollabEditorProps) {
  const effectiveOnContentChange = onContentChange ?? onMarkdownChange;
  const onContentChangeRef = useRef(effectiveOnContentChange);
  onContentChangeRef.current = effectiveOnContentChange;
  const onCommentActivatedRef = useRef(onCommentActivated);
  onCommentActivatedRef.current = onCommentActivated;
  const onSuggestionActivatedRef = useRef(onSuggestionActivated);
  onSuggestionActivatedRef.current = onSuggestionActivated;

  const editorProps = useMemo(
    () => ({
      // Recomputed on `editable` changes: TipTap's useEditor pushes the new editorProps via
      // setOptions, which replaces the root attributes (role/name) on the live view.
      // No spell checker in Docs until there is a setting for it.
      attributes: textEditorRootAttributes({ editable, ariaLabel, spellcheck: false }),
      handleClick: (_view: unknown, pos: number, event: MouseEvent) => {
        const commentId = getCommentMarkIdFromTarget(event.target);
        if (commentId) {
          onCommentActivatedRef.current?.(commentId, pos);
          return true;
        }
        const changeId = getTrackChangeIdFromTarget(event.target);
        if (changeId) {
          onSuggestionActivatedRef.current?.(changeId);
          return true;
        }
        return false;
      },
    }),
    [editable, ariaLabel],
  );

  const paginated = textEditorPaginated(pageSetup);
  const hasPages = pageSetup != null;

  // Capture mount intent only — do not re-focus when the parent later drops
  // `autofocus={false}` (e.g. new-note title handoff). Without one, the end of
  // the document gets the caret once it takes input: an opened document is
  // read-only until its content has landed (#2056).
  const mountAutofocusRef = useRef(autofocus);
  const autofocusSettledRef = useRef(false);
  const autofocusDeferredRef = useRef(false);

  const editor = useEditor(
    {
      editable,
      enableContentCheck: false,
      // TipTap's built-in autofocus scrolls the caret into view; we focus below
      // with `scrollIntoView: false` so long notes open at the top.
      autofocus: false,
      immediatelyRender: false,
      extensions: createCollaborativeTextEditorExtensions({
        format,
        placeholder: "Press '/' for commands…",
        document: ydoc,
        awareness,
        user,
        trackChangesUserKey,
        fetchImageContent,
        pagination: pageSetup ? { setup: pageSetup, enabled: paginated } : undefined,
      }),
      editorProps,
      onUpdate: ({ transaction, editor: ed }) => {
        // A peer's change is theirs to save; my own undo/redo also arrives via Yjs, and saves.
        if (isChangeOrigin(transaction) && !isUndoRedoStep(transaction)) return;
        onContentChangeRef.current?.(collabEditorContentGetter(ed, format));
      },
      onSelectionUpdate: ({ editor: ed }) => {
        // Only when the awareness lost the user: a command is a transaction, and every one runs
        // the whole editor again (Yjs sync, pages, toolbar), on every key (#3308).
        const current = awareness.getLocalState()?.user as Record<string, unknown> | undefined;
        const fields = Object.entries(user) as [string, unknown][];
        if (!current || fields.some(([key, value]) => current[key] !== value)) {
          ed.commands.updateUser(user);
        }
      },
    },
    [ydoc, awareness, format, user.color, user.name, trackChangesUserKey, hasPages],
  );

  useTextEditorPageSetup(editor, pageSetup, paginated);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (editor.isEditable !== editable) {
      // No update event: the content did not change. The save path reads one
      // as an edit, and a loaded document would count as unsaved work (#1787).
      editor.setEditable(editable, false);
    }
    if (autofocusSettledRef.current) return;
    const pos = mountAutofocusRef.current ?? (editable ? "end" : null);
    if (pos === null) {
      autofocusDeferredRef.current = true;
      return;
    }
    autofocusSettledRef.current = true;
    if (pos === false) return;
    // A deferred focus must not take the caret from a field the person moved to meanwhile.
    if (autofocusDeferredRef.current && focusIsElsewhere(editor.view.dom)) return;
    editor.commands.focus(pos === true ? undefined : pos, { scrollIntoView: false });
  }, [editor, editable]);

  const { sourceValue, onSourceChange, onSourceFocus, onSourceBlur } = useTextEditorSourceSync({
    editor,
    format,
    viewSource,
    onUpdate: onContentChange
      ? ({ content }) => {
          onContentChange(() => content);
        }
      : undefined,
  });

  useEffect(() => {
    if (!isLiveEditor(editor)) return;
    editor.commands.updateUser(user);
  }, [editor, user]);

  useEffect(() => {
    if (!isLiveEditor(editor)) return;
    return checkEditorShowsYDocWhenIdle(editor, ydoc);
  }, [editor, ydoc]);

  useEffect(() => {
    // A rebuilt editor's old instance is already destroyed here (#1738).
    if (editor && !isLiveEditor(editor)) return;
    onEditorReady?.(editor);
    return () => onEditorReady?.(null);
  }, [editor, onEditorReady]);

  const formatBarConfig = (() => {
    if (formatBar === false) return null;
    const config: TextEditorFormatBarConfig = typeof formatBar === "object" ? { ...formatBar } : {};
    config.showPrint ??= false;
    return resolveTextEditorFormatBarConfig(config);
  })();

  const canHover = useCanHover();
  const floatOnSelection = formatBarConfig?.placement === "selection" && canHover;
  const barFloats = useFormatBarFloats(formatBarConfig?.floating, floatOnSelection);
  const renderFormatBar = (floating?: TextEditorFloatingBarPosition) =>
    formatBarConfig ? (
      <TextEditorFormatBar
        editor={editor}
        floating={floating}
        groups={[...formatBarConfig.groups]}
        showPrint={formatBarConfig.showPrint}
        size={floating ? "md" : formatBarConfig.size}
        formattingDisabled={formattingDisabled}
        className={formatBarConfig.className}
        onInsertImage={onInsertImage}
        fontsDialog={formatBarConfig.fontsDialog}
        commentControl={
          !viewSource && commentControlLabels && onAddCommentFromSelection ? (
            <DocsCollabCommentControl
              size={floating ? "md" : formatBarConfig.size}
              labels={commentControlLabels}
              canAddFromSelection={canAddCommentFromSelection}
              commentsDisabled={commentsDisabled}
              commentsDisabledTitle={commentsDisabledTitle}
              onAddCommentFromSelection={onAddCommentFromSelection}
            />
          ) : undefined
        }
      />
    ) : null;
  const formatBarElement = floatOnSelection ? null : renderFormatBar();

  const sheetElement = (
    <TextEditorSheet
      editor={editor}
      variant="sheet"
      fill={sheetFill}
      slashMenu={format !== "text" && editable}
      onInsertImage={onInsertImage}
      onReplaceImage={onReplaceImage}
      selectionBar={
        floatOnSelection ? (
          <TextEditorSelectionBar editor={editor} render={renderFormatBar} />
        ) : undefined
      }
      pageBreak={hasPages}
      paginated={paginated}
      fitToScreen={pageSetup?.fitToScreen === true}
      overlay={
        commentsOverlay || suggestionsOverlay ? (
          <>
            {commentsOverlay}
            {suggestionsOverlay}
          </>
        ) : null
      }
      className="min-h-0 flex-1"
    />
  );

  return (
    <TextEditorFrame
      format={format}
      pageSetup={pageSetup}
      sheetFill={sheetFill}
      viewSource={viewSource}
      source={{
        value: sourceValue,
        onChange: onSourceChange,
        onFocus: onSourceFocus,
        onBlur: onSourceBlur,
        editable,
      }}
      formatBar={formatBarElement}
      sheet={sheetElement}
      className={cn(className, barFloats && EDITOR_FLOATING_BAR_CLASS)}
    />
  );
}

/** y-tiptap marks a step of this person's UndoManager (an undo or redo) on its sync meta. */
function isUndoRedoStep(transaction: Transaction): boolean {
  const meta = transaction.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined;
  return meta?.isUndoRedoOperation === true;
}
