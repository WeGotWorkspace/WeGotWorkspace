import { ERROR_DIAGNOSTICS_LIMIT } from "@/lib/diagnostics/error-diagnostics-store";

/** Settings → Diagnostics copy; the panel registry reads it without loading the pane. */
export const settingsDiagnosticsLabels = {
  panel: "Diagnostics",
  panelDescription: `When something goes wrong in this browser, the last ${ERROR_DIAGNOSTICS_LIMIT} errors are kept on this device. Nothing is sent anywhere. Copy them into your bug report, together with how live updates are doing. Signing out clears them.`,
  row: "Recent errors",
  copy: "Copy diagnostics",
  copied: "Diagnostics copied",
  checking: "Checking this device…",
  empty: "No errors recorded on this device.",
  unreadable: "Could not read the errors kept on this device.",
  previewLabel: "Diagnostics text",
  copyBlocked:
    "This browser blocked copying. The text below is selected: press Ctrl+C (⌘C on a Mac) to copy it.",
} as const;
