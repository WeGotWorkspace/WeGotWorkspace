import type { MailAccountDiscovery, MailAccountDiscoveryServer } from "@/lib/api/wgw/mail-account";
import {
  usualMailPort,
  type MailAccountFormValues,
  type MailServerFormValues,
} from "@/settings-core/src/settings-mail-account-form";

/** Copy of the Connect mailbox dialog in Settings → Mail (#401): three steps. */
export const mailConnectLabels = {
  stepper: {
    back: "Back",
    next: "Next",
    cancel: "Cancel",
    dots: "Connect steps",
    stepOf: (number: number, total: number, dotLabel: string) =>
      `Step ${number} of ${total}: ${dotLabel}`,
  },
  connect: "Connect",
  connecting: "Connecting…",
  signIn: {
    dot: "Sign in",
    intro: "Sign in with your email address and its password. We look up the mail servers.",
    password: "Password",
    passwordHint: "Your mailbox password, or an app password",
    searching: "Looking for your mail server…",
    required: "Fill in your name, your email address and the password.",
  },
  servers: {
    title: "Mail servers",
    dot: "Servers",
    intro:
      "We could not find your mail servers. Your mail provider lists their names, often as imap.… and smtp.…",
    imapHost: "Incoming mail server",
    imapHostHint: "For example imap.example.com",
    smtpHost: "Outgoing mail server",
    smtpHostHint: "For example smtp.example.com",
    searching: "Trying your mail servers…",
    required: "Fill in both mail servers.",
  },
  manual: {
    title: "Server settings",
    dot: "Settings",
    intro:
      "Enter the settings your mail provider gives. Connecting signs in to both servers first; nothing is saved if that fails.",
    notFound: "Could not sign in with these servers. Check the settings below.",
  },
  enterSettings: "Enter the server settings yourself",
  passwordWrong: "The password is not right. Check it and try again.",
  appPassword: (provider: string) =>
    `${provider} needs an app password here, not your usual password. Create one and enter it above.`,
  appPasswordLink: "How to create an app password",
  microsoftNotYet:
    "Not supported yet: Microsoft no longer accepts a password for IMAP. This comes with signing in through Microsoft (phase 2).",
} as const;

/** What the dialog shows under a step: an error, or the app-password note with its link. */
export type MailConnectNotice =
  | { kind: "error"; text: string }
  | { kind: "appPassword"; provider: string; helpUrl: string }
  | null;

export type MailConnectSignIn = { name: string; email: string; password: string };
export type MailConnectHosts = { imap: string; smtp: string };

function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 0
    ? ""
    : email
        .slice(at + 1)
        .trim()
        .toLowerCase();
}

/**
 * Outlook.com, Hotmail, Live and MSN addresses (country variants too, such as hotmail.nl or
 * live.co.uk). Microsoft turned off password sign-in for IMAP on these, so connecting needs
 * signing in through Microsoft, which is not built yet. A business domain on Microsoft 365 cannot
 * be told from the address; the server's answer covers that one.
 */
const MICROSOFT_PERSONAL = /^(outlook|hotmail|live|msn|windowslive)(\.[a-z]{2,3}){1,2}$/;

export function isMicrosoftPersonalAddress(email: string): boolean {
  return MICROSOFT_PERSONAL.test(domainOf(email));
}

/** Step 2's two fields, from what step 1 found or guessed. */
export function hostsFromDiscovery(
  discovery: MailAccountDiscovery | null,
  email: string,
): MailConnectHosts {
  const domain = domainOf(email);
  return {
    imap: discovery?.suggestion.imap?.host ?? (domain ? `imap.${domain}` : ""),
    smtp: discovery?.suggestion.smtp?.host ?? (domain ? `smtp.${domain}` : ""),
  };
}

function serverFromSuggestion(
  kind: "imap" | "smtp",
  suggested: MailAccountDiscoveryServer | null,
  host: string,
  username: string,
  password: string,
): MailServerFormValues {
  const security = suggested?.security ?? "ssl";
  const port =
    suggested && suggested.port !== usualMailPort(kind, security) ? String(suggested.port) : "";
  return { host: suggested?.host ?? host, security, port, username, password };
}

/** Step 3's full form, prefilled with what steps 1 and 2 tried. */
export function manualFormFromDiscovery(
  signIn: MailConnectSignIn,
  hosts: MailConnectHosts,
  discovery: MailAccountDiscovery | null,
): MailAccountFormValues {
  const imapUser = discovery?.suggestion.imap?.username ?? signIn.email.trim();
  const smtpUser = discovery?.suggestion.smtp?.username;
  return {
    name: signIn.name,
    email: signIn.email,
    imap: serverFromSuggestion(
      "imap",
      discovery?.suggestion.imap ?? null,
      hosts.imap,
      imapUser,
      signIn.password,
    ),
    smtp: serverFromSuggestion(
      "smtp",
      discovery?.suggestion.smtp ?? null,
      hosts.smtp,
      smtpUser && smtpUser !== imapUser ? smtpUser : "",
      "",
    ),
  };
}

/** The notice for an outcome that did not connect. */
export function noticeFor(
  discovery: MailAccountDiscovery,
  notFound: string | null,
): MailConnectNotice {
  if (discovery.outcome === "app_password" && discovery.provider) {
    return {
      kind: "appPassword",
      provider: discovery.provider.name,
      helpUrl: discovery.provider.helpUrl,
    };
  }
  if (discovery.outcome === "auth_failed") {
    return { kind: "error", text: mailConnectLabels.passwordWrong };
  }
  // A Microsoft 365 domain the address alone did not show; the server sent no password.
  if (discovery.outcome === "not_supported") {
    return { kind: "error", text: mailConnectLabels.microsoftNotYet };
  }
  return notFound ? { kind: "error", text: notFound } : null;
}
