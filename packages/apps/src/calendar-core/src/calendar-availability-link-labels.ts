/**
 * Copy of the public availability link (#2404/#2406), managed from the user's own row in the
 * Calendar sidebar's Team availability section. Same pattern as a calendar's Publish section.
 */
export const calendarAvailabilityLinkLabels = {
  editSelf: "Edit your availability",
  dialogTitle: "Edit availability",
  done: "Done",
  loading: "Loading the public link…",
  retry: "Try again",
  publicLink: "Public link",
  publicLinkHint: "Anyone with the link can subscribe and see when you are busy.",
  publicLinkOffHint: "Turn on to share your busy times as an ICS / webcal feed.",
  publicLinkAddress: "Public link address",
  publicLinkCopy: "Copy link",
  publicLinkNew: "Regenerate URL",
  publicLinkTurnOn: "Turn on the public link",
  publicLinkTurnOff: "Turn off the public link",
  publicLinkOn: "Your public link is on",
  publicLinkOff: "Your public link is off",
  publicLinkRegenerated: "URL regenerated. The old URL no longer works.",
  publicLinkCopied: "Link copied",
  publicLinkLoadError: "Could not load the public link.",
  publicLinkOffline: "The public link needs a connection.",
  publicLinkSaveError: "Could not change the public link",
  publicLinkSaveOffline: "The public link needs a connection. Try again when you are online.",
  busyOnly: "Busy only",
  busyOnlyHint:
    "Only times. Turn off to follow your choices per calendar in Settings → Calendar: calendars set to Title and location then show title and location.",
  busyOnlyTurnOn: "Show only busy times",
  busyOnlyTurnOff: "Follow my choices per calendar",
  turnOffTitle: "Turn off the public link?",
  turnOffDescription:
    "The link stops working for everyone who has it. You can turn it on again later with a new link.",
  turnOffConfirm: "Turn off",
  newLinkTitle: "Regenerate the URL?",
  newLinkDescription:
    "Everyone who subscribed to the current URL loses access at once and needs the new URL to see your availability again.",
  newLinkConfirm: "Regenerate URL",
  cancel: "Cancel",
} as const;
