/**
 * Copy of the public availability link (#2404/#2406), managed from the user's own row in the
 * Calendar sidebar's Team availability section. Shares the Public feed section with Edit calendar.
 */
export const calendarAvailabilityLinkLabels = {
  editSelf: "Edit your availability",
  dialogTitle: "Edit availability",
  done: "Done",
  loading: "Loading the public feed…",
  retry: "Try again",
  publicLinkHint:
    "Anyone with the link can subscribe and see when you are busy. Access is view only",
  publicLinkOffHint: "Turn on to publish your busy times as an ICS / webcal feed.",
  publicLinkTurnOn: "Publish your availability",
  publicLinkTurnOff: "Stop publishing your availability",
  publicLinkOn: "Availability published",
  publicLinkOff: "Feed unpublished",
  publicLinkRegenerated: "URL regenerated. The old URL no longer works.",
  publicLinkCopied: "Link copied",
  publicLinkLoadError: "Could not load the public feed.",
  publicLinkOffline: "The public feed needs a connection.",
  publicLinkSaveError: "Could not change the public feed",
  publicLinkSaveOffline: "The public feed needs a connection. Try again when you are online.",
  busyOnlyHint:
    "Only times. Turn off to follow your choices per calendar in Settings → Calendar: calendars set to Title and location then show title and location.",
  busyOnlyTurnOn: "Show only busy times",
  busyOnlyTurnOff: "Follow my choices per calendar",
} as const;
