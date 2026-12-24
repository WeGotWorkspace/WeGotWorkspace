import type { MailAPIOperations, MailDriveAccess, MailUIData } from "@/lib/models/mail-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import type { MailUILabels } from "@/mail-core/src/mail-labels";

export type MailWorkspaceProps = {
  data: MailUIData;
  session: WorkspaceSession;
  labels?: Partial<MailUILabels>;
  /** Backend writes. Absent, the workspace still works on its own state. */
  operations?: MailAPIOperations;
  /** Drive for "Save to Drive…" (the folder picker). Absent: only the default folder is offered. */
  drive?: MailDriveAccess;
  /** Show the list spinner while the first mail loads (shell and sidebar stay visible). */
  listLoading?: boolean;
  /** Fixed "now" so a demo reads the same every time. The live clock when absent. */
  now?: Date;
  onLogout?: () => void;
  className?: string;
  /** Where to start, e.g. `all-inboxes`, `mb:me:inbox`, `label:travel`. */
  initialView?: string;
  /** The conversation to open on load. */
  initialThreadId?: string;
  onViewChange?: (view: string) => void;
  onThreadChange?: (threadId: string) => void;
};
