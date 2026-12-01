/** Copy for Settings → Security → App passwords (#2272). */
export const appPasswordLabels = {
  panel: "Security",
  panelDescription: "Two-factor sign-in, and app passwords for calendar and contacts apps",
  title: "App passwords",
  lead: "For calendar and contacts apps that can't ask for a two-factor code.",
  loading: "Loading app passwords…",
  offline: "You are offline. App passwords show when the connection is back.",
  loadFailed: "Could not load your app passwords.",
  retry: "Try again",
  newButton: "Create app password",
  /** The visible text of the header button; its accessible name stays `newButton`. */
  createShort: "Create",
  columnName: "Name",
  columnAccess: "Access",
  columnLastUsed: "Last used",
  columnActions: "Actions",
  /** After the app: the address book or Team the password is limited to. */
  accessIn: (name: string) => `in ${name}`,
  never: "Never",
  moreOptions: (name: string) => `More options: ${name}`,
  count: (count: number) => (count === 1 ? "1 app password" : `${count} app passwords`),
  removeAllButton: "Revoke all",
  /** A row's description: when it was made, when and by which app it was last used. */
  created: (day: string) => `Created ${day}`,
  notUsed: "Not used yet",
  lastUsed: (when: string) => `Last used ${when}`,
  /** The row's button; its accessible name is `remove(name)`. */
  removeButton: "Revoke",
  remove: (name: string) => `Revoke ${name}`,
  createTitle: "New app password",
  createDescription: "Name it after the app or device that will use it.",
  nameLabel: "Name",
  namePlaceholder: "iPhone calendar",
  nameRequired: "Give it a name",
  nameTooLong: (max: number) => `At most ${max} characters`,
  scopeLabel: "Scope",
  scopeDescription: "An app password with a scope only works for that kind of app.",
  scopeAll: "All apps",
  scopeContacts: "Contacts",
  scopeCalendars: "Calendars & tasks",
  scopeFiles: "Files",
  scopeMeet: "Meet",
  /** The chip of a password for an address book that is gone or not reachable any more. */
  scopeUnavailable: "No longer available",
  currentPasswordLabel: "Account password",
  currentPasswordRequired: "Enter your account password",
  wrongPassword: "Account password is incorrect",
  throttled: (time: string | null) =>
    time ? `Too many tries. Try again at ${time}.` : "Too many tries. Try again later.",
  limitReached: (max: number) =>
    `You have ${max} app passwords. Revoke one you no longer use, then try again.`,
  offlineAction: "You are offline. Try again when the connection is back.",
  createFailed: "Could not create the app password",
  create: "Save",
  cancel: "Cancel",
  createdTitle: "Your new app password",
  createdDescription:
    "Enter it in the app instead of your account password. It is shown only now: copy it before you close this window.",
  createdLabel: "App password",
  copy: "Copy app password",
  copied: "App password copied",
  copyFailed: "Could not copy. Select the password and copy it yourself.",
  done: "Done",
  removeTitle: (name: string) => `Revoke ${name}?`,
  removeDescription: "Apps that use this password are signed out on their next sync.",
  removeAllTitle: "Revoke all app passwords?",
  removeAllDescription:
    "Every calendar and contacts app that uses an app password is signed out on its next sync.",
  removeConfirm: "Revoke",
  removeAllConfirm: "Revoke all",
  removed: "App password revoked",
  removedAll: "All app passwords revoked",
  removeFailed: "Could not revoke the app password",
} as const;

/** The chip text for an app password's service. */
export function appPasswordScopeLabel(service: string): string {
  switch (service) {
    case "carddav":
      return appPasswordLabels.scopeContacts;
    case "caldav":
      return appPasswordLabels.scopeCalendars;
    case "files":
      return appPasswordLabels.scopeFiles;
    case "meet":
      return appPasswordLabels.scopeMeet;
    default:
      return appPasswordLabels.scopeAll;
  }
}
