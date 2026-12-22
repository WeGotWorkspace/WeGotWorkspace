import type { MailAppBootstrap, MailUIData } from "@/lib/models/mail-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";

import { createMailSeedData, MAIL_ME } from "./mail-seed";

/** The demo viewer: the owner of the personal account in the seed. */
export const mockMailSession: WorkspaceSession = {
  user: {
    displayName: MAIL_ME.name ?? "",
    email: MAIL_ME.email,
    username: "alex",
  },
  viewerInboxLabel: "me",
};

export function createMailAppBootstrap(overrides?: {
  data?: MailUIData;
  session?: WorkspaceSession;
}): MailAppBootstrap {
  return {
    data: overrides?.data ?? createMailSeedData(),
    session: overrides?.session ?? mockMailSession,
  };
}
