import type { MailAccountRecord, MailAccountUpdate } from "@/lib/api/wgw/mail-account";

/** Copy of Settings → Mail → Mailboxes (#401). */
export const mailAccountLabels = {
  title: "Mailboxes",
  about: "About mailboxes",
  aboutBody:
    "Mail reads your mailbox over IMAP and sends with SMTP. Your mail stays on your mail server; this server keeps only a small list to show it fast.",
  providers:
    "Gmail needs an app password (turn on 2-Step Verification first). Outlook.com, Hotmail and Microsoft 365 cannot connect yet.",
  personal: "Your mailbox",
  team: (name: string) => `${name} mailbox`,
  teamHint: "Everyone in the Team reads and sends from it. Only Team admins can change it.",
  notConnected: "Not connected",
  connect: "Connect",
  edit: "Edit",
  save: "Save",
  cancel: "Cancel",
  connecting: "Connecting…",
  saving: "Checking…",
  check: "Test connection",
  checked: "Connection tested",
  disconnect: "Disconnect",
  disconnectTitle: "Disconnect this mailbox?",
  disconnectDescription:
    "Mail stops showing this mailbox and the saved passwords are deleted from this server. Nothing changes in the mailbox itself.",
  disconnected: "Mailbox disconnected",
  connected: "Mailbox connected",
  saved: "Mailbox saved",
  moreOptions: (name: string) => `More options: ${name}`,
  dialogTitle: "Mailbox",
  dialogDescription:
    "Saving signs in to the incoming and the outgoing mail server first. Nothing is saved if that fails.",
  name: "Your name",
  nameHint: "Shown as the sender",
  email: "Email address",
  emailHint: "The address you send from",
  incoming: "Incoming mail (IMAP)",
  outgoing: "Outgoing mail (SMTP)",
  host: "Mail server",
  imapHostHint: "For example imap.example.com",
  smtpHostHint: "For example smtp.example.com",
  portHint: "Empty for the usual port",
  usernameHint: "Usually your email address",
  smtpUsernameHint: "Empty uses the incoming username",
  smtpPasswordHint: "Empty uses the incoming password",
  securitySsl: "SSL/TLS",
  securityStarttls: "STARTTLS",
  tag: {
    connected: "Connected",
    attention: "Cannot connect",
    working: "Checking",
  },
  lastFetched: (when: string) => `Last fetched ${when}.`,
  signedInAs: (username: string) => `Signed in as ${username}`,
  required: "Fill in your name, the email address, both mail servers, the username and password.",
  requiredConnected: "Fill in your name, the email address, both mail servers and the username.",
  passwordAgain:
    "A new mail server or port needs the password again: choose Replace next to Password.",
  invalidPort: "A port is a number.",
  errors: {
    auth_failed: "The incoming mail server did not accept this username and password.",
    connect_failed: "Could not connect to the incoming mail server.",
    tls_failed: "A secure connection to a mail server failed. Check the security setting and port.",
    host_not_allowed: "This mail server address is not allowed.",
    protocol_error: "A mail server gave an answer that could not be read.",
    smtp_auth_failed: "The outgoing mail server did not accept this username and password.",
    smtp_connect_failed: "Could not connect to the outgoing mail server.",
    smtp_rejected: "The outgoing mail server refused to send from this address.",
    smtp_password_required:
      "A new outgoing mail server needs its password again: choose Replace next to its Password.",
  } as Record<string, string>,
} as const;

export type MailServerFormValues = {
  host: string;
  security: "ssl" | "starttls";
  /** Empty for the usual port of the security mode. */
  port: string;
  username: string;
  /** Empty keeps the stored one (SMTP: or uses the IMAP one). */
  password: string;
};

export type MailAccountFormValues = {
  name: string;
  email: string;
  imap: MailServerFormValues;
  smtp: MailServerFormValues;
};

const USUAL_PORT = {
  imap: { ssl: 993, starttls: 143 },
  smtp: { ssl: 465, starttls: 587 },
} as const;

export function usualMailPort(
  kind: "imap" | "smtp",
  security: MailServerFormValues["security"],
): number {
  return USUAL_PORT[kind][security];
}

const emptyServer = (): MailServerFormValues => ({
  host: "",
  security: "ssl",
  port: "",
  username: "",
  password: "",
});

/** The form for a stored account, or an empty one prefilled with the user's name and address. */
export function mailAccountToForm(
  account: MailAccountRecord | null,
  prefill: { name?: string; email?: string } = {},
): MailAccountFormValues {
  if (!account) {
    return {
      name: prefill.name ?? "",
      email: prefill.email ?? "",
      imap: { ...emptyServer(), username: prefill.email ?? "" },
      smtp: emptyServer(),
    };
  }
  const server = (kind: "imap" | "smtp"): MailServerFormValues => {
    const stored = account[kind];
    return {
      host: stored.host,
      security: stored.security,
      port: stored.port === usualMailPort(kind, stored.security) ? "" : String(stored.port),
      username:
        kind === "smtp" && stored.username === account.imap.username ? "" : (stored.username ?? ""),
      password: "",
    };
  };
  return { name: account.name, email: account.email, imap: server("imap"), smtp: server("smtp") };
}

function portOf(kind: "imap" | "smtp", values: MailServerFormValues): number {
  const typed = values.port.trim();
  return typed ? Number(typed) : usualMailPort(kind, values.security);
}

/** A changed IMAP host or port needs the password again: the stored one stays with its server. */
export function mailAccountNeedsPasswordAgain(
  values: MailAccountFormValues,
  saved: MailAccountRecord | null,
): boolean {
  if (!saved || values.imap.password) return false;
  return (
    values.imap.host.trim().toLowerCase() !== saved.imap.host.toLowerCase() ||
    portOf("imap", values.imap) !== saved.imap.port
  );
}

export function mailAccountPortsAreNumbers(values: MailAccountFormValues): boolean {
  return /^\d*$/.test(values.imap.port.trim()) && /^\d*$/.test(values.smtp.port.trim());
}

/** `null` when a required field is empty (the IMAP password only on the first connect). */
export function mailAccountUpdateFromForm(
  values: MailAccountFormValues,
  saved: MailAccountRecord | null,
): MailAccountUpdate | null {
  const name = values.name.trim();
  const email = values.email.trim();
  const imapHost = values.imap.host.trim();
  const imapUser = values.imap.username.trim();
  const smtpHost = values.smtp.host.trim();
  if (!name || !email || !imapHost || !imapUser || !smtpHost) return null;
  if (!saved && !values.imap.password) return null;
  const smtpUser = values.smtp.username.trim();
  return {
    name,
    email,
    imap: {
      host: imapHost,
      security: values.imap.security,
      port: portOf("imap", values.imap),
      username: imapUser,
      password: values.imap.password || null,
    },
    smtp: {
      host: smtpHost,
      security: values.smtp.security,
      port: portOf("smtp", values.smtp),
      username: smtpUser || null,
      // Absent keeps a separately stored SMTP password (or uses the IMAP one); null would
      // drop the stored one.
      ...(values.smtp.password ? { password: values.smtp.password } : {}),
    },
  };
}
