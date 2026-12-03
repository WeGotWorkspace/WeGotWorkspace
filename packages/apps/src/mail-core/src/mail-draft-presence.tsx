import type { ReactNode } from "react";
import type { MailDraftRoom } from "@/lib/models/mail-types";
import { CollabSessionPresence } from "@/text-editor-core/docs-collab/collab-session-presence";

/** Who else is in a Team draft (the shared presence chrome of Notes and Tasks), then the save state. */
export function MailDraftPresence({ room, status }: { room: MailDraftRoom; status?: ReactNode }) {
  return (
    <span className="mail-compose__presence">
      <CollabSessionPresence session={room} peers={[]} variant="header" />
      {status}
    </span>
  );
}
