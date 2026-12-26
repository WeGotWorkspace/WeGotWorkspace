/** Copy for the login screen and its second step (#2274). */
export const loginLabels = {
  welcome: "Welcome back.",
  connect: "Connect Assistant",
  /** The native app; the server names it too (`NativeClient::NAME`). */
  authorizeApp: "Authorize WeGotDrive",
  authorizeAppLead:
    "Sign in to give the app access to your files. Next, you see the name of the device and choose whether to authorize it.",
  twoFactorOn:
    "Two-factor sign-in is on. Sign in again with your password and a code from your app.",
  codeTitle: "Two-factor auth",
  replaceTitle: "Set up your app again.",
  codesTitle: "Save your new recovery codes.",
  setupTitle: "Set up two-factor sign-in.",
  setupLead:
    "Your workspace asks you to sign in with a code from an authenticator app. Scan this QR code with the app, then enter the code it shows.",
  setupUntil: (day: string | null) =>
    day
      ? `You can skip this until ${day}. After that, you need it to sign in.`
      : "You can skip this for now. Soon you need it to sign in.",
  setupRequiredNow: "You need this to sign in.",
  skipEnded: "The time to skip this has ended. Set it up to sign in.",
  skipSetup: "Skip for now",
  turnOn: "Turn on",
  codeLead: "Enter the 6-digit code from your authenticator app.",
  recoveryLead: "Enter one of the recovery codes you saved when you turned on two-factor sign-in.",
  replaceLead:
    "That recovery code is now used up, even if you stop here. Scan this QR code with your authenticator app, then enter the code it shows.",
  codesLead:
    "Your old recovery codes no longer work. Each of these works once, when your phone is not at hand.",
  useRecovery: "Use a recovery code",
  useApp: "Use a code from the app",
  startOver: "Sign in to another account",
  verify: "Verify",
  verifying: "Verifying...",
  continue: "Continue",
  signIn: "Sign in",
  signingIn: "Signing in...",
  required: "Username and password are required.",
  codeRequired: "Enter the 6-digit code from your app.",
  recoveryRequired: "Enter a recovery code.",
  invalid: "That username or password does not match this server.",
  wrongCode: "That code does not match.",
  expired: "That sign-in step has ended. Enter your password again.",
  tooManyWrongCodes: "Too many wrong codes. Sign in again with your password.",
  throttled: (at: string | null) =>
    at
      ? `Too many sign-in attempts. Try again at ${at}.`
      : "Too many sign-in attempts. Wait a few minutes and try again.",
  offline: "You are offline. Connect to the internet and try again.",
  failed: "Could not sign in.",
} as const;
