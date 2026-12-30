/** Settings → Mail → a mailbox's menu → Attachments folder (#401). */
export const mailDriveFolderLabels = {
  menuItem: "Attachments folder…",
  title: (mailbox: string) => `Attachments folder: ${mailbox}`,
  description:
    "Where Save to Drive puts an attachment from this mailbox. A Team mailbox saves into the Team's Drive.",
  label: "Save attachments in",
  defaultFolder: "Mail attachments (made on first use)",
  top: (drive: string) => `${drive} (top)`,
  myDrive: "My Drive",
  teamDrive: (team: string) => `${team} Drive`,
  choose: "Choose folder…",
  useDefault: "Use Mail attachments",
  pickTitle: "Save attachments in",
  pickDescription: (drive: string) => `Choose a folder in ${drive}.`,
  pickConfirm: "Choose",
  failed: "This folder could not be chosen. Try another folder.",
  done: "Done",
} as const;
