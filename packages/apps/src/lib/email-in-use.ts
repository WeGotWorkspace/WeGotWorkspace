/**
 * The server's 400 for an email address another account already uses (#2508). The admin create and
 * edit dialogs need this: their 400 can name the username, the email or a refused role change, and
 * all carry the same `bad_request` code, so the words are all that tell them apart. Everything else
 * classifies on status.
 */
export function isEmailInUseMessage(message: string): boolean {
  return /email address is already in use/i.test(message);
}
