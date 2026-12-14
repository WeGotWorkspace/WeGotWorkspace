/** Copy of the Availability section in Settings → Calendar (#1912, spec "Owner settings"). */
export const calendarAvailabilityLabels = {
  title: "Availability",
  switch: "Share my availability",
  offHint: "Your Teams see when you are busy.",
  sharingOn: "Your Teams can now see when you are busy",
  sharingOff: "Your availability is no longer shared",
  stopSharingTitle: "Stop sharing your availability?",
  stopSharingDescription:
    "Your Teams no longer see when you are busy, and your public availability link is turned off if you have one. Your calendar choices are kept for when you turn it on again.",
  stopSharingConfirm: "Stop sharing",
  cancel: "Cancel",
  calendarsHeading: "Calendars",
  calendarsHint:
    "These choices apply to your Teams and to your public link. The public link shows titles and places only when you turn Busy only off.",
  publicLinkWhere:
    "Want a public link for people outside your workspace? In Calendar, use the pencil on your own row under Team availability.",
  calendarsNone: "You have no calendars that can count toward your availability yet.",
  exclude: "Do not add",
  detailBusy: "Time only",
  detailDetails: "Title and location",
  teamHint: "Counts for the whole Team",
  loading: "Loading availability settings…",
  offline: "Availability settings need a connection. They load again when you are back online.",
  loadError: "Could not load availability settings.",
  retry: "Try again",
  saveError: "Could not save availability settings",
  saveOffline: "Availability settings need a connection. Try again when you are online.",
} as const;
