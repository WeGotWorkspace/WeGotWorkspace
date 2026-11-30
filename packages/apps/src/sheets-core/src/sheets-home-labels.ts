import type { DocsUILabels } from "@/docs-core/src/docs-labels";

/**
 * Sheets home is the Docs home (same component); these are the words that differ.
 * Naming (Wouter, 2026-11-28): the app is Sheets, a file is a spreadsheet.
 */
export const sheetsHomeLabels = {
  homeTitle: "Spreadsheets",
  homeSearchPlaceholder: "Search spreadsheets...",
  homeEmpty: "No spreadsheets yet",
  homeSharedEmpty: "No shared spreadsheets yet.",
  homeRecentEmpty: "No recent spreadsheets yet.",
  homeStarredEmpty: "No starred spreadsheets yet.",
  homeLoading: "Loading spreadsheets…",
  homeLoadError: "Could not load spreadsheets.",
  homeNotAvailableOffline: "This spreadsheet is not available offline.",
  homeNotSyncedOfflineHint:
    "Open Sheets once while you're online. After that it works offline too.",
  homeNewDocument: "New spreadsheet",
  homeCreateError: "Could not create a new spreadsheet.",
  homeAllDocs: "All spreadsheets",
  homeTypeFilterOwn: "Spreadsheets",
  documentOpening: "Opening spreadsheet…",
  documentNotFoundTitle: "This spreadsheet could not be found",
  documentNotFoundDescription: "It may have been deleted, or you no longer have access to it.",
  documentNotFoundOffline: "This spreadsheet is not available offline. Connect to open it.",
  documentNotFoundBack: "Go to Sheets",
  accessLostTitle: "Access lost",
  accessLostMessage:
    "You no longer have access to this spreadsheet. Your local copy is still on this device.",
} as Partial<Record<keyof DocsUILabels, string>> as Partial<DocsUILabels>;
