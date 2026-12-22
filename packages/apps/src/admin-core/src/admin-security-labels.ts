import type {
  AdminProtocolSignInPolicy,
  AdminTwoFactorPolicy,
} from "@/lib/models/admin-security-policy";

/** Copy for the admin Security pane (#3049). */
export const securityLabels = {
  twoFactorSection: "Two-factor sign-in",
  twoFactorLabel: "Require two-factor sign-in",
  twoFactorDesc:
    "People without it set it up the next time they sign in. Until the grace period ends they can skip it.",
  twoFactor: {
    off: "Nobody",
    admins: "Admins",
    everyone: "Everyone",
  } satisfies Record<AdminTwoFactorPolicy, string>,
  protocolSection: "Calendar, contacts and files apps",
  protocolLabel: "How apps sign in",
  protocolDesc:
    "Apple Calendar, Thunderbird, DAVx⁵, Finder or Windows Explorer. The web app and the WeGotDrive app are not affected.",
  protocol: {
    account_password_allowed: "Account password or app password",
    app_passwords_only: "App passwords only",
    off: "Off",
  } satisfies Record<AdminProtocolSignInPolicy, string>,
  graceLabel: "Grace period",
  graceDesc: "Days before a new rule is enforced. 0 enforces it at once.",
  graceUnit: "days",
  pendingNone: "Everyone it covers has two-factor on.",
  pending: (count: number, day: string | null) =>
    `${count} ${count === 1 ? "person has" : "people have"} not set it up yet.` +
    (day ? ` Skipping ends ${day}.` : ""),
  skipped: (count: number) => (count === 1 ? "skipped once" : `skipped ${count} times`),
  accountPasswordNone: "No app signed in with an account password in the last 30 days.",
  accountPassword: (count: number) =>
    `${count} ${count === 1 ? "person's apps" : "people's apps"} signed in with an account password in the last 30 days.`,
  accountPasswordDeadline: (day: string) => `From ${day} only app passwords work.`,
  changesSection: "Recent changes",
  changesNone: "No changes yet.",
  settingName: {
    two_factor_policy: "Two-factor sign-in",
    protocol_sign_in_policy: "How apps sign in",
    security_policy_grace_days: "Grace period",
  } as Record<string, string>,
  confirmCancel: "Cancel",
  confirmTwoFactorTitle: (value: AdminTwoFactorPolicy) =>
    value === "admins" ? "Require two-factor for admins?" : "Require two-factor for everyone?",
  confirmTwoFactorBody: (count: number, day: string | null) =>
    count === 0
      ? "Everyone it covers already has two-factor on."
      : `${count === 1 ? "This person sets" : "These people set"} it up at their next sign-in` +
        (day ? ` and can skip it until ${day}:` : ", with no skip:"),
  confirmAppPasswordsTitle: "Allow only app passwords?",
  confirmAppPasswordsBody: (count: number, day: string | null) =>
    count === 0
      ? "No app signed in with an account password in the last 30 days."
      : `Apps of ${count === 1 ? "this person" : "these people"} still use an account password. They get a notice to create an app password` +
        (day ? `, which they need from ${day}:` : ", which they need now:"),
  confirmDavOffTitle: "Turn off sign-in for apps?",
  confirmDavOffBody: (count: number) =>
    count === 0
      ? "No app signed in this way in the last 30 days."
      : `Calendar, contacts and files apps of ${count === 1 ? "this person stop" : "these people stop"} syncing at once:`,
  confirmApply: "Apply",
  loadFailed: "Could not read the security policy.",
  saveFailed: "Could not save the security policy.",
} as const;

/** "29 December" in the reader's locale, or null. */
export function formatPolicyDay(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "long",
    ...(new Date(at).getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  }).format(at);
}
