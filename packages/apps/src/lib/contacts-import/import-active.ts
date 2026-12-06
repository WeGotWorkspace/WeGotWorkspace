export { setImportSending, isImportSending } from "@/lib/local-import/throttle";

/**
 * Spike: the account of the open Contacts workspace, so the import hook does not need a new
 * option threaded through the (size-ratcheted) controller.
 */
let account: string | null = null;
export const setLocalImportAccount = (username: string | null | undefined): void => {
  account = username ?? null;
};
export const getLocalImportAccount = (): string | null => account;
