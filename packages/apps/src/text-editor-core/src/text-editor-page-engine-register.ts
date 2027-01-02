import {
  applyTextEditorPageEngineSetup,
  createTextEditorPageEngine,
} from "@/text-editor-core/src/text-editor-page-engine";
import { registerTextEditorPageEngine } from "@/text-editor-core/src/text-editor-pagination";

/** Imported for its effect by the apps that draw pages (Docs): see `text-editor-pagination.ts`. */
registerTextEditorPageEngine({
  create: createTextEditorPageEngine,
  apply: applyTextEditorPageEngineSetup,
});
