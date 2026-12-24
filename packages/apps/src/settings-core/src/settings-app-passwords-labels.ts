import type { WorkspaceAppId } from "@/lib/workspace-app-icons";

/** Copy for Settings → Security → App passwords (#2272). */
export const appPasswordLabels = {
  panel: "Security",
  panelDescription: "Two-factor sign-in, and app passwords for apps that can't ask for a code",
  title: "App passwords",
  lead: "For apps that can't ask for a two-factor code.",
  loading: "Loading app passwords…",
  empty: "No app passwords yet.",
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
  /** The row's button; its accessible name is `remove(name)`. */
  removeButton: "Revoke",
  remove: (name: string) => `Revoke ${name}`,
  createTitle: "New app password",
  createDescription: "Name it after the app or device that will use it.",
  nameLabel: "Name",
  namePlaceholder: "Work laptop",
  nameRequired: "Give it a name",
  nameTooLong: (max: number) => `At most ${max} characters`,
  scopeLabel: "Scope",
  scopeDescription: "Which apps can use this password.",
  scopeAllApps: "All Apps",
  scopeNoneChosen: "Choose at least one app",
  accessLabel: "Access",
  accessDescription: "Limit it to your own things or one Team's.",
  accessContactsHint: "Apple Contacts shows only one address book. Pick a Team or Personal for it.",
  accessAll: "All",
  accessPersonal: "Personal",
  /** The chip text of a password for an address book that is gone or not reachable any more. */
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
  removeConfirm: "Revoke",
  removed: "App password revoked",
  removeFailed: "Could not revoke the app password",
} as const;

/**
 * The apps an app password can be limited to, in the suite's order. They follow what the server
 * can scope (contacts, calendar, tasks, notes, drive); names and icons are the suite's own
 * (`workspaceAppLabel`, `WorkspaceAppIcon`), Drive being the Files app. Null apps on a password
 * means every app, including ones added later.
 */
export const APP_PASSWORD_APPS = [
  "contacts",
  "calendar",
  "tasks",
  "notes",
  "drive",
] as const satisfies readonly WorkspaceAppId[];

export type AppPasswordApp = (typeof APP_PASSWORD_APPS)[number];
