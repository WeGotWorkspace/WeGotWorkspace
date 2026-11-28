/**
 * The grid context: one object per render that SheetGrid fills stage by stage (hooks first,
 * then handler factories, then render helpers). Each stage only sees what came before it.
 * Handlers run at event time, after the whole object is built for that render.
 */
import type { createMenu, createRowColOps } from "./grid-commands";
import type { createKeyHandlers, dockLayout } from "./grid-keys";
import type { computeEditorLayout, computeLayout } from "./grid-layout";
import type { createPointerHandlers, useDragRefs } from "./grid-pointer";
import type { createBarParts, createRenderers } from "./grid-render-parts";
import type { gridProps } from "./sheet-grid-util";
import type { useClipboardCopy, useClipboardPaste } from "./use-grid-clipboard";
import type { useRemoteDigest, useUndoAndPresence } from "./use-grid-collab";
import type { useFormulaAssist, useGridEditor } from "./use-grid-editor";
import type { useGridStatus, usePinchZoom, useSelectionSpeech } from "./use-grid-effects";
import type { useGridFrame, useGridState } from "./use-grid-frame";
import type { useGridGeometry, useGridLookups } from "./use-grid-geometry";
import type { useAutoFit, useFillOps } from "./use-grid-mutations";

export type GridProps = ReturnType<typeof gridProps>;
export type FrameCtx = GridProps & ReturnType<typeof useGridFrame>;
export type StateCtx = FrameCtx & ReturnType<typeof useGridState>;
export type GeoCtx = StateCtx &
  ReturnType<typeof useGridGeometry> &
  ReturnType<typeof useGridLookups>;
export type CollabCtx = GeoCtx &
  ReturnType<typeof useUndoAndPresence> &
  ReturnType<typeof useRemoteDigest>;
export type EditorCtx = CollabCtx & ReturnType<typeof useGridEditor>;
export type AssistCtx = EditorCtx & ReturnType<typeof useFormulaAssist>;
export type MutCtx = AssistCtx &
  ReturnType<typeof useFillOps> &
  ReturnType<typeof useClipboardCopy> &
  ReturnType<typeof useClipboardPaste> &
  ReturnType<typeof useAutoFit>;
export type OpsBaseCtx = MutCtx & ReturnType<typeof createRowColOps>;
export type OpsCtx = OpsBaseCtx &
  ReturnType<typeof createMenu> &
  ReturnType<typeof dockLayout> &
  ReturnType<typeof useDragRefs>;
export type KeysCtx = OpsCtx & ReturnType<typeof createKeyHandlers>;
export type PointerCtx = KeysCtx &
  ReturnType<typeof createPointerHandlers> &
  ReturnType<typeof usePinchZoom>;
export type LayoutCtx = PointerCtx & ReturnType<typeof computeLayout>;
export type EditorLayoutCtx = LayoutCtx & ReturnType<typeof computeEditorLayout>;
export type SpeechCtx = EditorLayoutCtx & ReturnType<typeof useGridStatus>;
export type StatusCtx = SpeechCtx & ReturnType<typeof useSelectionSpeech>;
export type GridCtx = StatusCtx &
  ReturnType<typeof createRenderers> &
  ReturnType<typeof createBarParts>;
