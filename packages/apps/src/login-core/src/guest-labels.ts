/** Copy for the pages a person from outside sees (Epic #2840). */
export const guestLabels = {
  acceptTitle: "You're invited",
  openLead: "Someone shared something with you. Open the invitation to see it.",
  openAction: "Open invitation",
  nameLead: "Choose the name others will see next to your edits.",
  nameLabel: "Your name",
  namePlaceholder: "The name you go by",
  nameRequired: "Enter the name others will see.",
  acceptAction: "Accept and open",
  acceptingAction: "Opening…",
  signedInAs: (username: string | null) =>
    username
      ? `You're signed in as ${username}. Sign out first to use this link.`
      : "A share link is open in this browser. Sign out of it first to use this link.",
  signedInHere: "You're signed in in this browser. Sign out first to use this link.",
  signOutAction: "Sign out",
  signingOutAction: "Signing out…",
  noAccountHint: "You don't need an account or a password.",

  expiredTitle: "Invitation expired",
  expiredBody: "Ask the person who invited you to send it again.",
  dormantTitle: "Invitation on hold",
  dormantBody: "Ask the person who invited you. The invitation works again once they can share it.",
  existingAccountTitle: "You already have an account",
  existingAccountBody:
    "This address already has an account here, and the item is now shared with it. Sign in to open it.",
  invalidTitle: "Invitation already used",
  invalidBody:
    "An invitation opens once. If you accepted it before, sign in with the email address it was sent to.",
  incompleteTitle: "Link incomplete",
  incompleteBody: "Open the link from the email again, or sign in with your email address.",
  throttled: "Too many tries. Wait a few minutes and try again.",
  failed: "Something went wrong. Try again in a moment.",

  signInTitle: "Sign in as a guest",
  signInLead:
    "Enter the email address your invitation was sent to. We'll send you a link that signs you in.",
  emailLabel: "Email address",
  emailPlaceholder: "you@company.com",
  emailRequired: "Enter the email address your invitation was sent to.",
  sendLink: "Send sign-in link",
  sendingLink: "Sending…",
  linkSent: (email: string) =>
    `If ${email} was invited, a sign-in link is on its way. It works once, for 15 minutes.`,
  noMailHint: "No email? Ask the person who invited you for a new invitation.",
  signInLinkLead: "Use the button to sign in. The link works once.",
  signInAction: "Sign in",
  signingInAction: "Signing in…",
  linkInvalidTitle: "Link expired",
  linkInvalidBody: "A sign-in link works once, for 15 minutes. Ask for a new one.",
  askNewLink: "Send a new link",
  signInWithEmail: "Sign in with your email",
  memberSignIn: "Have an account here? Sign in",
} as const;
