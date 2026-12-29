import type {
  MailAccount,
  MailAddress,
  MailAttachment,
  MailMailbox,
  MailMailboxRole,
  MailMessage,
  MailThread,
  MailUIData,
} from "@/lib/models/mail-types";

/** The moment the demo mailbox is "now", so Storybook always reads the same. */
export const MAIL_SEED_NOW = "2026-12-02T09:30:00.000Z";

export const MAIL_ME: MailAddress = { name: "Alex Morgan", email: "alex@example.org" };

const people = {
  priya: { name: "Priya Nair", email: "priya@example.org" },
  sam: { name: "Sam de Boer", email: "sam@example.org" },
  jonas: { name: "Jonas Keller", email: "jonas@example.org" },
  mara: { name: "Mara Visser", email: "mara@example.org" },
  billing: { name: "Bright Labs Billing", email: "billing@brightlabs.example" },
  travel: { name: "Lisbon Air", email: "bookings@lisbonair.example" },
  digest: { name: "Field Notes", email: "digest@fieldnotes.example" },
  security: { name: "Account Security", email: "no-reply@accounts.example" },
  customer1: { name: "Noor Haddad", email: "noor@customer.example" },
  customer2: { name: "Tim Okafor", email: "tim@customer.example" },
  customer3: { name: "Eva Lindqvist", email: "eva@customer.example" },
  studio: { name: "Rosa Bakker", email: "rosa@studio.example" },
  printer: { name: "Pixel Press", email: "orders@pixelpress.example" },
} satisfies Record<string, MailAddress>;

const SUPPORT: MailAddress = { name: "Support", email: "support@example.org" };
const STUDIO: MailAddress = { name: "Design studio", email: "studio@example.org" };

export const mailSeedAccounts: MailAccount[] = [
  { id: "me", name: "Alex Morgan", address: MAIL_ME.email, kind: "personal", color: "#7c5cbf" },
  {
    id: "support",
    name: "Support",
    address: SUPPORT.email,
    kind: "team",
    teamId: "team-support",
    color: "#2f9e6f",
  },
  {
    id: "studio",
    name: "Design studio",
    address: STUDIO.email,
    kind: "team",
    teamId: "team-studio",
    color: "#c26a2e",
  },
];

const ROLES: Array<[MailMailboxRole, string]> = [
  ["inbox", "Inbox"],
  ["drafts", "Drafts"],
  ["sent", "Sent"],
  ["archive", "Archive"],
  ["spam", "Spam"],
  ["trash", "Trash"],
];

export const mailSeedMailboxes: MailMailbox[] = mailSeedAccounts.flatMap((account) =>
  ROLES.map(([role, name]) => ({
    id: `${account.id}:${role}`,
    accountId: account.id,
    role,
    name,
    parentId: null,
  })),
);

/** Folders of your own, to show nesting: Projects holds Acme and Lisbon trip. */
const folder = (
  accountId: string,
  id: string,
  name: string,
  parentId: string | null,
): MailMailbox => ({
  id: `${accountId}:f-${id}`,
  accountId,
  role: null,
  name,
  parentId: parentId ? `${accountId}:f-${parentId}` : null,
});
mailSeedMailboxes.push(
  folder("me", "projects", "Projects", null),
  folder("me", "acme", "Acme", "projects"),
  folder("me", "lisbon", "Lisbon trip", "projects"),
  folder("me", "receipts", "Receipts", null),
  folder("support", "customers", "Customers", null),
);

const pdf = (id: string, name: string, sizeBytes: number): MailAttachment => ({
  id,
  name,
  sizeBytes,
  contentType: "application/pdf",
});

/** A small newsletter: styled markup and one remote image, to see the frame and the image setting. */
const NEWSLETTER_HTML = `
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto">
    <tr><td style="background:#0b3d2e;color:#fff;padding:20px 24px">
      <h1 style="margin:0;font-size:22px">Field Notes weekly</h1>
      <p style="margin:4px 0 0;opacity:.8">Seven ways to run a quieter inbox</p>
    </td></tr>
    <tr><td style="padding:20px 24px">
      <img src="https://images.fieldnotes.example/issue-42/header.jpg" width="512" height="200" alt="Illustration of an inbox" style="display:block;background:#e8efe9">
      <p>This week: how small teams cut meeting load, a short history of the shared inbox, and a reader question on filters.</p>
      <p><a href="https://fieldnotes.example/issues/42">Read the full issue on the web</a></p>
    </td></tr>
  </table>`;

let messageCounter = 0;
function msg(
  from: MailAddress,
  to: MailAddress[],
  date: string,
  body: string[],
  extra: Partial<MailMessage> = {},
): MailMessage {
  messageCounter += 1;
  return {
    id: `m${messageCounter}`,
    from,
    to,
    cc: [],
    date,
    body,
    attachments: [],
    unread: false,
    ...extra,
  };
}

function thread(
  id: string,
  mailboxId: string,
  subject: string,
  messages: MailMessage[],
  extra: Partial<MailThread> = {},
): MailThread {
  return {
    id,
    accountId: mailboxId.split(":")[0],
    mailboxId,
    subject,
    messages,
    starred: false,
    tags: [],
    snoozedUntil: null,
    ...extra,
  };
}

const me = [MAIL_ME];

export const mailSeedThreads: MailThread[] = [
  thread(
    "t-planning",
    "me:inbox",
    "Q1 planning: agenda and pre-reads",
    [
      msg(people.priya, me, "2026-12-01T15:10:00.000Z", [
        "Hi Alex,",
        "I'd like to run the Q1 planning on the 9th. Below is a first agenda; tell me what is missing.",
        "1. Where we landed in Q4. 2. Two bets for Q1. 3. Hiring and budget.",
      ]),
      msg(MAIL_ME, [people.priya], "2026-12-01T16:42:00.000Z", [
        "Thanks Priya. Can we add ten minutes on the mail launch? I would rather decide the scope together than by email.",
      ]),
      msg(
        people.priya,
        me,
        "2026-12-02T08:05:00.000Z",
        [
          "Good call, added it. The pre-read is attached; please skim page 3 before we meet.",
          "One open question: do we want the Team inbox in the first beta, or after?",
        ],
        {
          unread: true,
          attachments: [pdf("a1", "Q1-planning-pre-read.pdf", 482_113)],
        },
      ),
    ],
    { starred: true, tags: ["follow-up"] },
  ),
  thread(
    "t-invoice",
    "me:inbox",
    "Invoice 2026-114 for November",
    [
      msg(
        people.billing,
        me,
        "2026-12-02T06:48:00.000Z",
        [
          "Hello,",
          "Please find invoice 2026-114 attached. Payment is due within 14 days.",
          "Kind regards, Bright Labs Billing",
        ],
        { unread: true, attachments: [pdf("a2", "invoice-2026-114.pdf", 96_240)] },
      ),
    ],
    { tags: ["finance"] },
  ),
  thread("t-design-review", "me:inbox", "Re: Design review follow-ups", [
    msg(people.jonas, [MAIL_ME, people.mara], "2026-12-01T11:20:00.000Z", [
      "Three things from the review: spacing in the list, the empty state, and how we show Team inboxes.",
      "Mara has the Figma frames; I'll send the notes tonight.",
    ]),
    msg(
      people.mara,
      [MAIL_ME, people.jonas],
      "2026-12-02T07:15:00.000Z",
      ["Frames are updated. The Team inbox now has its own section in the sidebar."],
      { unread: true, cc: [people.jonas] },
    ),
  ]),
  thread("t-lunch", "me:inbox", "Lunch on Thursday?", [
    msg(people.sam, me, "2026-11-28T10:00:00.000Z", [
      "Are you around Thursday? The new place near the station has a decent lunch menu.",
    ]),
    msg(MAIL_ME, [people.sam], "2026-11-28T10:40:00.000Z", ["Yes! 12:30?"]),
    msg(people.sam, me, "2026-11-28T11:02:00.000Z", ["Perfect. I'll book a table for two."]),
    msg(MAIL_ME, [people.sam], "2026-11-28T11:05:00.000Z", ["See you there."]),
  ]),
  thread(
    "t-flight",
    "me:f-lisbon",
    "Booking confirmed: AMS to LIS, 14 March",
    [
      msg(
        people.travel,
        me,
        "2026-11-26T18:30:00.000Z",
        [
          "Your booking is confirmed. Check-in opens 24 hours before departure.",
          "Outbound: AMS 07:05, LIS 09:10. Return: LIS 18:40, AMS 22:45.",
        ],
        { attachments: [pdf("a3", "e-ticket.pdf", 210_004)] },
      ),
    ],
    { starred: true, tags: ["travel"] },
  ),
  thread(
    "t-digest",
    "me:inbox",
    "Field Notes weekly: seven ways to run a quieter inbox",
    [
      msg(
        people.digest,
        me,
        "2026-11-30T05:00:00.000Z",
        [
          "This week: how small teams cut meeting load, a short history of the shared inbox, and a reader question on filters.",
          "Read the full issue on the web.",
        ],
        {
          html: NEWSLETTER_HTML,
        },
      ),
    ],
    { tags: ["newsletters"] },
  ),
  thread("t-security", "me:inbox", "New sign-in to your account", [
    msg(
      people.security,
      me,
      "2026-12-02T09:02:00.000Z",
      [
        "We noticed a new sign-in from a laptop in Amsterdam.",
        "If this was you, no action is needed. If not, change your password.",
      ],
      { unread: true },
    ),
  ]),
  thread(
    "t-contract",
    "me:inbox",
    "Contract renewal for the studio space",
    [
      msg(people.studio, me, "2026-11-27T13:00:00.000Z", [
        "The lease renews on 1 January. Could you confirm the terms before then?",
      ]),
    ],
    { snoozedUntil: "2026-12-04T08:00:00.000Z" },
  ),
  thread("t-draft", "me:drafts", "Workshop proposal for March", [
    msg(
      MAIL_ME,
      [people.priya],
      "2026-12-01T21:10:00.000Z",
      [
        "Hi Priya,",
        "Here is a first outline of the workshop: two half days, one on scope, one on rollout.",
      ],
      { draft: true },
    ),
  ]),
  thread("t-support-draft", "support:drafts", "Re: Cannot reset my password", [
    msg(
      SUPPORT,
      [people.customer1],
      "2026-12-02T08:40:00.000Z",
      [
        "Hi Noor,",
        "Thanks for the details. The reset link is valid for 15 minutes, and we found why it expired at once.",
      ],
      { draft: true },
    ),
  ]),
  thread("t-sent-1", "me:sent", "Re: Printing the posters", [
    msg(people.printer, me, "2026-11-24T09:00:00.000Z", [
      "We can print 40 posters in A2 on 170 g paper. Delivery takes three working days.",
    ]),
    msg(MAIL_ME, [people.printer], "2026-11-24T09:30:00.000Z", [
      "Great, please go ahead with 40 copies.",
    ]),
  ]),
  thread("t-archive-1", "me:archive", "Notes from the offsite", [
    msg(people.jonas, me, "2026-10-12T16:00:00.000Z", [
      "Notes are in the shared folder. The three decisions are at the top.",
    ]),
  ]),
  thread("t-spam", "me:spam", "You have won a free cruise", [
    msg({ email: "promo@winners.example" }, me, "2026-12-01T03:12:00.000Z", [
      "Claim your prize now. Click the link within 24 hours.",
    ]),
  ]),
  thread("t-trash", "me:trash", "Old parking permit", [
    msg({ name: "City Parking", email: "permits@city.example" }, me, "2026-09-02T08:00:00.000Z", [
      "Your permit expired on 31 August.",
    ]),
  ]),

  thread(
    "t-support-reset",
    "support:inbox",
    "Cannot reset my password",
    [
      msg(
        people.customer1,
        [SUPPORT],
        "2026-12-02T08:40:00.000Z",
        [
          "Hello, the reset link I get by email says it has expired, even when I click it right away.",
        ],
        { unread: true },
      ),
    ],
    { tags: ["follow-up"] },
  ),
  thread("t-support-dark", "support:inbox", "Feature request: dark mode for exports", [
    msg(people.customer2, [SUPPORT], "2026-12-01T14:00:00.000Z", [
      "Our exports print on white, but the app is dark. Could exports follow the theme?",
    ]),
    msg(SUPPORT, [people.customer2], "2026-12-01T15:30:00.000Z", [
      "Thanks Tim, I've added this to the list. We'll tell you when it ships.",
    ]),
  ]),
  thread(
    "t-support-refund",
    "support:inbox",
    "Refund for order 4821",
    [
      msg(
        people.customer3,
        [SUPPORT],
        "2026-11-30T09:10:00.000Z",
        ["I was charged twice for order 4821. Could you refund one of the payments?"],
        { unread: true },
      ),
    ],
    { starred: true, tags: ["finance"] },
  ),
  thread("t-support-thanks", "support:sent", "Re: Thanks for the quick fix", [
    msg(people.customer1, [SUPPORT], "2026-11-25T12:00:00.000Z", ["Thanks for the quick fix!"]),
    msg(SUPPORT, [people.customer1], "2026-11-25T12:20:00.000Z", ["Glad it works. Enjoy!"]),
  ]),

  thread("t-studio-brief", "studio:inbox", "New brief: packaging for a tea brand", [
    msg(
      people.studio,
      [STUDIO],
      "2026-12-01T10:00:00.000Z",
      [
        "A new client wants three packaging options by January. Budget is fixed; timeline is tight.",
      ],
      { unread: true, attachments: [pdf("a4", "brief-tea-brand.pdf", 1_204_880)] },
    ),
  ]),
  thread("t-studio-fonts", "studio:inbox", "Font licence question", [
    msg(people.mara, [STUDIO], "2026-11-29T09:00:00.000Z", [
      "Does our licence cover the new typeface for print runs above 10,000?",
    ]),
  ]),
];

export const mailSeedContacts: MailAddress[] = [
  ...Object.values(people),
  { name: "Lena Fischer", email: "lena@example.org" },
  { name: "Omar Haddad", email: "omar@example.org" },
];

export function createMailSeedData(): MailUIData {
  return {
    accounts: mailSeedAccounts,
    mailboxes: mailSeedMailboxes,
    threads: mailSeedThreads,
    contacts: mailSeedContacts,
  };
}
