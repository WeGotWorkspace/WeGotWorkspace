import { useMemo } from "react";
import { createFontsStore, type DocsFonts } from "@/lib/docs-fonts";

/** How Notes reads: the same faces and line heights as Docs, chosen for Notes on this device. */
export const NOTES_FONTS_STORAGE_KEY = "wgw.ui.notes.fonts";

const notesFontsStore = createFontsStore(NOTES_FONTS_STORAGE_KEY, "wgw:notes-fonts");

export const readNotesFonts = notesFontsStore.read;
export const writeNotesFonts = notesFontsStore.write;
export const subscribeNotesFonts = notesFontsStore.subscribe;

/** The Notes fonts, live across editors and tabs. */
export function useNotesFonts(): DocsFonts {
  const raw = notesFontsStore.useRaw();
  return useMemo(() => notesFontsStore.parse(raw), [raw]);
}
