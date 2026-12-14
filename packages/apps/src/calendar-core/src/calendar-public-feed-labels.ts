/** Words that are the same wherever a calendar or availability is published as a feed. */
export const publicFeedLabels = {
  title: "Public feed",
  address: "Web address",
  copy: "Copy link",
  regenerate: "Regenerate URL",
  busyOnly: "Busy only",
  stopTitle: "Stop publishing?",
  stopDescription: "The feed URL will stop working. You can publish again later with a new URL.",
  stopConfirm: "Stop publishing",
  regenerateTitle: "Regenerate the URL?",
  regenerateDescription:
    "Everyone who subscribed to the current URL loses access at once and needs the new URL.",
  cancel: "Cancel",
} as const;
