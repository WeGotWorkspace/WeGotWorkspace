import { useCallback, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import type { DataTableColumn } from "@/data-table/src/data-table";
import { useAppToast } from "@/hooks/use-app-toast";
import type {
  GoogleMigrationPerson,
  GoogleMigrationProgress,
  GoogleMigrationReport,
  GoogleMigrationSharedDrive,
} from "@/lib/api/wgw/google-migration";
import { formatBytesCompact } from "@/lib/files/file-name-utils";
import { copyShareText } from "@/share-ui/share-path-utils";
import { Tag, type TagTone } from "@/tag/src/tag";
import { Checkbox } from "@/ui/checkbox";
import { Input } from "@/ui/input";

/** Pieces of the Move from Google pane: what moves, the tables' columns, small rows. */

export const TYPES = [
  { id: "calendar", label: "Calendars" },
  { id: "contacts", label: "Contacts" },
  { id: "tasks", label: "Tasks" },
  { id: "keep", label: "Keep notes" },
  { id: "drive", label: "Drive" },
] as const;
export type MoveType = (typeof TYPES)[number]["id"];

const JOB_LABEL: Record<string, string> = {
  calendar: "Calendars",
  contacts: "Contacts",
  tasks: "Tasks",
  keep: "Keep",
  drive: "Drive",
  shared_drive: "Team Drive",
};

const STATUS_TONE: Record<string, TagTone | undefined> = {
  done: "success",
  failed: "danger",
  running: "pending",
  pending: undefined,
};

/** The first number in a job's counters people care about. */
function jobSummary(type: string, counts: Record<string, number>): string {
  const n = (key: string) => counts[key] ?? 0;
  const moved = (prefix: string) =>
    n(`${prefix}_created`) + n(`${prefix}_replaced`) + n(`${prefix}_already_there`);
  switch (type) {
    case "calendar":
      return `${moved("events")} events`;
    case "contacts":
      return `${moved("contacts")} cards`;
    case "tasks":
      return `${moved("tasks")} tasks`;
    case "keep":
      return `${moved("notes")} notes`;
    default:
      return `${n("files") + n("exports") + n("files_already_there")} files`;
  }
}

export function useCopy(): (text: string) => void {
  const { showSuccess } = useAppToast();
  return useCallback(
    (text: string) => {
      void copyShareText(text).then((ok) => {
        if (ok) showSuccess("Copied");
      });
    },
    [showSuccess],
  );
}

export function peopleColumns(
  updatePerson: (email: string, patch: Partial<GoogleMigrationPerson>) => void,
): DataTableColumn<GoogleMigrationPerson>[] {
  return [
    {
      key: "pick",
      header: <span className="sr-only">Move</span>,
      shrink: true,
      render: (p) => (
        <Checkbox
          aria-label={`Move ${p.email}`}
          checked={p.selected}
          onCheckedChange={(v) => updatePerson(p.email, { selected: v === true })}
        />
      ),
    },
    {
      key: "google",
      header: "In Google",
      render: (p) => (
        <div className="flex flex-col">
          <span>{p.name}</span>
          <span className="text-muted-foreground text-xs">{p.email}</span>
        </div>
      ),
    },
    {
      key: "account",
      header: "Account here",
      render: (p) => (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Input
              size="sm"
              aria-label={`Username for ${p.email}`}
              value={p.username}
              disabled={p.account === "existing"}
              onChange={(e) => updatePerson(p.email, { username: e.target.value.toLowerCase() })}
            />
            <Tag className="shrink-0" label={p.account === "existing" ? "Existing" : "New"} />
          </div>
          {p.collision ? <span className="text-xs text-destructive">{p.collision}</span> : null}
          {p.suspended ? (
            <span className="text-muted-foreground text-xs">Suspended in Google</span>
          ) : null}
        </div>
      ),
    },
    {
      key: "admin",
      header: "Admin",
      shrink: true,
      render: (p) => (
        <div className="flex items-center gap-2">
          <Checkbox
            aria-label={`Make ${p.email} an admin`}
            checked={p.makeAdmin}
            onCheckedChange={(v) => updatePerson(p.email, { makeAdmin: v === true })}
          />
          {p.isAdmin ? <Tag label="Admin in Google" /> : null}
        </div>
      ),
    },
    {
      key: "drive",
      header: "Drive",
      align: "end",
      muted: true,
      shrink: true,
      render: (p) => (p.driveBytes < 0 ? "Unknown" : formatBytesCompact(p.driveBytes)),
    },
  ];
}

export function driveColumns(
  updateDrive: (id: string, patch: Partial<GoogleMigrationSharedDrive>) => void,
): DataTableColumn<GoogleMigrationSharedDrive>[] {
  return [
    {
      key: "pick",
      header: <span className="sr-only">Move</span>,
      shrink: true,
      render: (d) => (
        <Checkbox
          aria-label={`Move ${d.name}`}
          checked={d.selected}
          onCheckedChange={(v) => updateDrive(d.id, { selected: v === true })}
        />
      ),
    },
    { key: "name", header: "Shared drive", render: (d) => d.name },
    {
      key: "team",
      header: "Becomes Team",
      render: (d) => (
        <Input
          size="sm"
          aria-label={`Team for ${d.name}`}
          value={d.team}
          onChange={(e) => updateDrive(d.id, { team: e.target.value.toLowerCase() })}
        />
      ),
    },
    {
      key: "members",
      header: "People",
      align: "end",
      muted: true,
      shrink: true,
      render: (d) => String(d.members.length),
    },
    {
      key: "projects",
      header: "Top folders as Projects",
      shrink: true,
      render: (d) => (
        <Checkbox
          aria-label={`Make the top folders of ${d.name} Projects`}
          checked={d.projects}
          onCheckedChange={(v) => updateDrive(d.id, { projects: v === true })}
        />
      ),
    },
  ];
}

export type ProgressRow = GoogleMigrationProgress["people"][number];
export const progressColumns: DataTableColumn<ProgressRow>[] = [
  {
    key: "who",
    header: "Who",
    render: (row) => (
      <div className="flex flex-col">
        <span>{row.google}</span>
        <span className="text-muted-foreground text-xs">
          {row.kind === "team" ? `Team ${row.username}` : row.username}
        </span>
      </div>
    ),
  },
  {
    key: "jobs",
    header: "Progress",
    render: (row) => (
      <div className="flex flex-wrap gap-1">
        {row.jobs.map((job) => (
          <Tag
            key={job.type}
            dot
            tone={STATUS_TONE[job.status]}
            label={`${JOB_LABEL[job.type] ?? job.type}: ${job.status === "pending" ? "waiting" : jobSummary(job.type, job.counts)}${job.position && job.status === "running" ? ` (${job.position})` : ""}`}
          />
        ))}
      </div>
    ),
  },
];

export type LossRow = GoogleMigrationReport["losses"][number];
export const lossColumns: DataTableColumn<LossRow>[] = [
  { key: "who", header: "Who", muted: true, shrink: true, render: (row) => row.who },
  { key: "item", header: "Item", render: (row) => row.item },
  {
    key: "reason",
    header: "What happened",
    cellClassName: "whitespace-normal",
    render: (row) => row.reason,
  },
];

export const DEFAULT_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.user.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/carddav",
  "https://www.googleapis.com/auth/contacts.readonly",
  "https://www.googleapis.com/auth/tasks.readonly",
  "https://www.googleapis.com/auth/keep.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
];

export function statusLabel(run: GoogleMigrationProgress): string {
  if (run.status === "running") return "Moving";
  if (run.status === "cancelled") return "Cancelled";
  return run.losses > 0 ? `Done, ${run.losses} things to look at` : "Done";
}

export function CopyValue({
  value,
  short,
  onCopy,
}: {
  value: string;
  short?: string;
  onCopy: (v: string) => void;
}): ReactNode {
  return (
    <div className="flex items-center gap-2">
      <code className="text-sm truncate max-w-[22rem]" title={value}>
        {short ?? value}
      </code>
      <IconButton
        type="button"
        label="Copy"
        icon={<Copy className="size-3.5" aria-hidden />}
        size="sm"
        variant="outline"
        disabled={!value}
        onClick={() => onCopy(value)}
      />
    </div>
  );
}

export function ProgressBar({ done, total }: { done: number; total: number }): ReactNode {
  const percent = total > 0 ? Math.max(2, Math.round((done / total) * 100)) : 0;
  return (
    <div className="admin-updates-progress-track">
      <div className="admin-updates-progress-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}
