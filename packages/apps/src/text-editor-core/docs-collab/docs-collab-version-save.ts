import type * as Y from "yjs";
import {
  createVersionEditorsCollector,
  versionEditorsHeader,
  type VersionEditorsCollector,
} from "@/lib/versions/restore-editors";
import { VERSION_HEADERS } from "@/lib/versions/types";

/**
 * Version headers of the next collab save of one document (Epic #2399, spec § API):
 * `X-Wgw-Restored-From` after a restore in this browser, and `X-Wgw-Editors` from the
 * edits the save carries. Kept per Y.Doc, so the shared save reads them without a new ref.
 * A header stays pending until a save that carried it lands.
 */
type VersionSaveState = {
  restoredFrom: string | null;
  editors: VersionEditorsCollector | null;
};

const states = new WeakMap<Y.Doc, VersionSaveState>();

function stateOf(ydoc: Y.Doc): VersionSaveState {
  let state = states.get(ydoc);
  if (!state) {
    state = { restoredFrom: null, editors: null };
    states.set(ydoc, state);
  }
  return state;
}

/** The editors collector of a document, created for `self` on first use. */
export function versionEditorsOf(ydoc: Y.Doc, self: string | null): VersionEditorsCollector {
  const state = stateOf(ydoc);
  state.editors ??= createVersionEditorsCollector(self);
  return state.editors;
}

/** The next save carries `X-Wgw-Restored-From: versionId`. */
export function markRestoredFrom(ydoc: Y.Doc, versionId: string): void {
  stateOf(ydoc).restoredFrom = versionId;
}

/**
 * An offline restore became its own checkpoint (`restored_from` on upload): the
 * reconnect save must not record it a second time. Only clears `versionId`.
 */
export function clearRestoredFrom(ydoc: Y.Doc, versionId: string): void {
  const state = states.get(ydoc);
  if (state?.restoredFrom === versionId) state.restoredFrom = null;
}

/** The version a restore still waits to save, if any. */
export function pendingRestoredFrom(ydoc: Y.Doc): string | null {
  return states.get(ydoc)?.restoredFrom ?? null;
}

export type VersionSaveHeaders = {
  headers: Record<string, string>;
  /** The save that carried `headers` landed. */
  landed: () => void;
  /** The server refused `X-Wgw-Restored-From`: leave it out, so the save itself can land. */
  dropRestoredFrom: () => void;
};

/** Headers for a save starting now. */
export function versionSaveHeaders(ydoc: Y.Doc): VersionSaveHeaders {
  const state = states.get(ydoc);
  const headers: Record<string, string> = {};
  const restoredFrom = state?.restoredFrom ?? null;
  if (restoredFrom) headers[VERSION_HEADERS.restoredFrom] = restoredFrom;
  const editors = state?.editors?.pending() ?? [];
  const editorsValue = versionEditorsHeader(editors);
  if (editorsValue) headers[VERSION_HEADERS.editors] = editorsValue;
  return {
    headers,
    dropRestoredFrom: () => {
      delete headers[VERSION_HEADERS.restoredFrom];
      if (restoredFrom && state?.restoredFrom === restoredFrom) state.restoredFrom = null;
    },
    landed: () => {
      if (!state) return;
      if (restoredFrom && state.restoredFrom === restoredFrom) state.restoredFrom = null;
      state.editors?.landed(editors);
    },
  };
}
