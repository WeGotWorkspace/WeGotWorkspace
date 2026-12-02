import { useMemo } from "react";
import {
  createWorkspaceSource,
  mocksInBuild,
  mocksNotInBuild,
} from "@/lib/api/create-workspace-source";
import { createMockAppPasswordOperations } from "@/lib/api/mock/app-passwords";
import { createMockTwoFactorOperations } from "@/lib/api/mock/two-factor-settings";
import { createWgwAppPasswordOperations } from "@/lib/api/wgw/app-passwords";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { createWgwTwoFactorOperations } from "@/lib/api/wgw/two-factor-settings";
import type { ContactsAppleContactsSource } from "@/contacts-core/src/contacts-apple-contacts";

/**
 * The live app-password and two-factor reads for the "Add to Apple Contacts" dialog (in-memory
 * ones without an API). Undefined without a username (a guest): the section stays hidden.
 */
export function useContactsAppleContactsSource(
  username: string | undefined,
): ContactsAppleContactsSource | undefined {
  return useMemo(() => {
    const name = username?.trim();
    if (!name) return undefined;
    const isLive = wgwLiveApiEnabled();
    const passwords = createWorkspaceSource({
      isLive,
      createLiveSource: createWgwAppPasswordOperations,
      createMockSource: mocksInBuild ? () => createMockAppPasswordOperations() : mocksNotInBuild,
    });
    const twoFactor = createWorkspaceSource({
      isLive,
      createLiveSource: createWgwTwoFactorOperations,
      createMockSource: mocksInBuild ? () => createMockTwoFactorOperations() : mocksNotInBuild,
    });
    return {
      username: name,
      serverUrl: window.location.origin,
      createAppPassword: passwords.create,
      listAppPasswords: passwords.list,
      revokeAppPassword: passwords.revoke,
      readTwoFactorOn: async () => (await twoFactor.state()).enabled,
    };
  }, [username]);
}
