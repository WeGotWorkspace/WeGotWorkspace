import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Activity,
  Copy,
  FolderTree,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  ScrollText,
  StopCircle,
  Users,
} from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { DataTable, type DataTableColumn } from "@/data-table/src/data-table";
import { useAppToast } from "@/hooks/use-app-toast";
import {
  googleMigrationApi,
  type GoogleMigrationAccessTest,
  type GoogleMigrationApi,
  type GoogleMigrationConnection,
  type GoogleMigrationInventory,
  type GoogleMigrationPerson,
  type GoogleMigrationProgress,
  type GoogleMigrationReport,
  type GoogleMigrationSharedDrive,
} from "@/lib/api/wgw/google-migration";
import { formatBytesCompact } from "@/lib/files/file-name-utils";
import { copyShareText } from "@/share-ui/share-path-utils";
import { Tag, type TagTone } from "@/tag/src/tag";
import { Checkbox } from "@/ui/checkbox";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { WorkspacePageSection } from "@/workspace-shell/src/workspace-page";

const TYPES = [
  { id: "calendar", label: "Calendars" },
  { id: "contacts", label: "Contacts" },
  { id: "tasks", label: "Tasks" },
  { id: "keep", label: "Keep notes" },
  { id: "drive", label: "Drive" },
] as const;
type MoveType = (typeof TYPES)[number]["id"];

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

function useCopy(): (text: string) => void {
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

export type AdminGoogleMigrationPaneProps = {
  api?: GoogleMigrationApi;
};

/**
 * Move a whole Google Workspace organization (Epic #2930): connect, check the people and
 * shared drives, start, watch, read what did not come over, and run again on switch-over day.
 * On shared hosting this tab drives the move; on an install with a worker the server does.
 */
export function AdminGoogleMigrationPane({
  api = googleMigrationApi,
}: AdminGoogleMigrationPaneProps) {
  const { showError } = useAppToast();
  const copy = useCopy();
  const [connection, setConnection] = useState<GoogleMigrationConnection | null>(null);
  const [tabDriveLimit, setTabDriveLimit] = useState(0);
  const [keyText, setKeyText] = useState("");
  const [keyName, setKeyName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [access, setAccess] = useState<GoogleMigrationAccessTest | null>(null);
  const [inventory, setInventory] = useState<GoogleMigrationInventory | null>(null);
  const [people, setPeople] = useState<GoogleMigrationPerson[]>([]);
  const [drives, setDrives] = useState<GoogleMigrationSharedDrive[]>([]);
  const [types, setTypes] = useState<Set<MoveType>>(new Set(TYPES.map((t) => t.id)));
  const [driver, setDriver] = useState<"tab" | "worker">("tab");
  const [run, setRun] = useState<GoogleMigrationProgress | null>(null);
  const [report, setReport] = useState<GoogleMigrationReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const guard = useCallback(
    async (label: string, task: () => Promise<void>) => {
      setBusy(label);
      try {
        await task();
      } catch (error) {
        showError(error instanceof Error ? error.message : "Something went wrong.");
      } finally {
        setBusy(null);
      }
    },
    [showError],
  );

  useEffect(() => {
    void guard("load", async () => {
      const state = await api.state();
      setConnection(state.connection);
      setTabDriveLimit(state.tabDriveLimitBytes);
      setAdminEmail(state.connection.adminEmail);
      setRun(state.run ?? null);
    });
  }, [api, guard]);

  // This tab drives a running move: one bounded step after the other, while it stays open.
  const driving = run?.status === "running" && run.driver === "tab";
  const runId = run?.id;
  useEffect(() => {
    if (!driving || runId === undefined) return;
    let stopped = false;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    void (async () => {
      while (!stopped) {
        try {
          const next = await api.step(runId);
          if (stopped) return;
          setRun(next);
          if (next.status !== "running") return;
        } catch (error) {
          if (!stopped) showError(error instanceof Error ? error.message : "The move paused.");
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      }
    })();
    return () => {
      stopped = true;
      window.removeEventListener("beforeunload", warn);
    };
  }, [api, driving, runId, showError]);

  // A server worker drives it: read progress now and then.
  const watching = run?.status === "running" && run.driver === "worker";
  useEffect(() => {
    if (!watching || runId === undefined) return;
    const timer = window.setInterval(() => {
      void api.progress(runId).then(setRun, () => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [api, watching, runId]);

  const runStatus = run?.status;
  useEffect(() => {
    if (runId === undefined || runStatus === "running") return;
    void api.report(runId).then(setReport, () => undefined);
  }, [api, runId, runStatus]);

  const selectedPeople = people.filter((p) => p.selected);
  const selectedDriveBytes = selectedPeople.reduce((sum, p) => sum + p.driveBytes, 0);
  const driveTooBigForTab =
    driver === "tab" && types.has("drive") && selectedDriveBytes > tabDriveLimit;
  const collisions = selectedPeople.filter((p) => p.collision !== "");

  const updatePerson = (email: string, patch: Partial<GoogleMigrationPerson>) =>
    setPeople((list) =>
      list.map((p) =>
        p.email === email
          ? { ...p, ...patch, collision: patch.username !== undefined ? "" : p.collision }
          : p,
      ),
    );
  const updateDrive = (id: string, patch: Partial<GoogleMigrationSharedDrive>) =>
    setDrives((list) => list.map((d) => (d.id === id ? { ...d, ...patch } : d)));

  const lookUp = () =>
    guard("inventory", async () => {
      const next = await api.inventory();
      setInventory(next);
      setPeople(next.people);
      setDrives(next.sharedDrives);
    });

  const start = () =>
    guard("start", async () => {
      setReport(null);
      setRun(
        await api.start({
          driver,
          types: [...types],
          people: selectedPeople,
          sharedDrives: drives.filter((d) => d.selected),
        }),
      );
    });

  const peopleColumns: DataTableColumn<GoogleMigrationPerson>[] = useMemo(
    () => [
      {
        key: "pick",
        header: "",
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
        render: (p) => formatBytesCompact(p.driveBytes),
      },
    ],
    // updatePerson only calls setPeople.

    [],
  );

  const driveColumns: DataTableColumn<GoogleMigrationSharedDrive>[] = useMemo(
    () => [
      {
        key: "pick",
        header: "",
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
    ],

    [],
  );

  type ProgressRow = GoogleMigrationProgress["people"][number];
  const progressColumns: DataTableColumn<ProgressRow>[] = useMemo(
    () => [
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
    ],
    [],
  );

  type LossRow = GoogleMigrationReport["losses"][number];
  const lossColumns: DataTableColumn<LossRow>[] = useMemo(
    () => [
      { key: "who", header: "Who", muted: true, shrink: true, render: (row) => row.who },
      { key: "item", header: "Item", render: (row) => row.item },
      {
        key: "reason",
        header: "What happened",
        cellClassName: "whitespace-normal",
        render: (row) => row.reason,
      },
    ],
    [],
  );

  const connected = connection?.connected === true;
  const running = run?.status === "running";

  return (
    <>
      <WorkspacePageSection title="Connection" icon={<KeyRound aria-hidden />}>
        {connected ? (
          <>
            <FieldLabelRow
              layout="inline"
              label="Client ID"
              description="In Google Admin, under Security › API controls › Domain-wide delegation, add this client with the scopes below."
            >
              <CopyValue value={connection.clientId} onCopy={copy} />
            </FieldLabelRow>
            <FieldLabelRow
              layout="inline"
              label="Scopes"
              description="Read-only. Paste them as one comma-separated line."
            >
              <CopyValue
                value={(access?.delegationScopes ?? DEFAULT_SCOPES).join(",")}
                onCopy={copy}
                short={`${(access?.delegationScopes ?? DEFAULT_SCOPES).length} scopes`}
              />
            </FieldLabelRow>
            <FieldLabelRow
              layout="inline"
              label="Access"
              description={`Acts as ${connection.adminEmail} to read the directory.`}
              below={
                access ? (
                  <div className="flex flex-wrap gap-1">
                    {access.types.map((t) => (
                      <Tag
                        key={t.type}
                        dot
                        tone={t.ok ? (t.readonly ? "success" : "warning") : "danger"}
                        label={
                          t.ok
                            ? t.readonly
                              ? t.type
                              : `${t.type}: read-write scope`
                            : `${t.type}: missing`
                        }
                      />
                    ))}
                  </div>
                ) : undefined
              }
            >
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => guard("test", async () => setAccess(await api.test()))}
                >
                  {busy === "test" ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
                  Test access
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy !== null || running}
                  onClick={() =>
                    guard("disconnect", async () => {
                      await api.disconnect();
                      setConnection({
                        connected: false,
                        clientId: "",
                        serviceAccount: "",
                        adminEmail: "",
                      });
                      setAccess(null);
                      setInventory(null);
                    })
                  }
                >
                  Disconnect
                </Button>
              </div>
            </FieldLabelRow>
          </>
        ) : (
          <>
            <FieldLabelRow
              layout="inline"
              label="Service-account key"
              description="The JSON key of a Google Cloud service account with domain-wide delegation. It is stored encrypted and never shown again."
            >
              <label className="flex items-center gap-2">
                <input
                  type="file"
                  accept="application/json,.json"
                  className="text-sm"
                  aria-label="Service-account key file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setKeyName(file.name);
                    void file.text().then(setKeyText);
                  }}
                />
                {keyName ? <Tag label={keyName} /> : null}
              </label>
            </FieldLabelRow>
            <FieldLabelRow
              layout="inline"
              label="Google super admin"
              description="The server acts as this person to list people and shared drives."
            >
              <Input
                type="email"
                aria-label="Google super admin email"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
              />
            </FieldLabelRow>
            <FieldLabelRow layout="inline" label="Connect">
              <Button
                variant="outline"
                size="sm"
                disabled={keyText === "" || adminEmail === "" || busy !== null}
                onClick={() =>
                  guard("connect", async () => {
                    setConnection(await api.connect(keyText, adminEmail));
                    setKeyText("");
                  })
                }
              >
                {busy === "connect" ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
                Connect
              </Button>
            </FieldLabelRow>
          </>
        )}
      </WorkspacePageSection>

      {connected ? (
        <WorkspacePageSection
          title="People"
          icon={<Users aria-hidden />}
          action={
            <Button
              type="button"
              variant="ghost"
              className="-me-3"
              disabled={busy !== null}
              onClick={lookUp}
            >
              {busy === "inventory" ? (
                <Loader2 className="size-4 mr-2 animate-spin" />
              ) : (
                <RefreshCw className="size-4 mr-2" />
              )}
              {inventory ? "Look up again" : "Look up people"}
            </Button>
          }
        >
          {inventory ? (
            <DataTable data={people} columns={peopleColumns} rowKey={(p) => p.email} />
          ) : (
            <FieldLabelRow
              layout="inline"
              label="Who moves"
              description="Lists everyone in Google with a proposed account here: an existing one with the same email, or a new one. New accounts get a random password; people set their own with Forgot password."
            >
              {null}
            </FieldLabelRow>
          )}
        </WorkspacePageSection>
      ) : null}

      {inventory && drives.length > 0 ? (
        <WorkspacePageSection title="Shared drives" icon={<FolderTree aria-hidden />}>
          <DataTable data={drives} columns={driveColumns} rowKey={(d) => d.id} />
          <FieldLabelRow
            layout="inline"
            label="How they move"
            description="Each shared drive becomes a Team with its people. Readers and commenters can edit once they are Team members. With Projects on, every Team member sees every Project; keep a client that only some people may see as its own Team."
          >
            {null}
          </FieldLabelRow>
        </WorkspacePageSection>
      ) : null}

      {inventory ? (
        <WorkspacePageSection title="Move" icon={<Play aria-hidden />}>
          <FieldLabelRow
            layout="inline"
            label="What moves"
            description="Invitations are never sent: attendees stay on events without being mailed."
          >
            <div className="flex flex-wrap gap-3">
              {TYPES.map((t) => (
                <label key={t.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={types.has(t.id)}
                    onCheckedChange={(v) =>
                      setTypes((set) => {
                        const next = new Set(set);
                        if (v === true) next.add(t.id);
                        else next.delete(t.id);
                        return next;
                      })
                    }
                  />
                  {t.label}
                </label>
              ))}
            </div>
          </FieldLabelRow>
          <FieldLabelRow
            layout="inline"
            label="Runs from"
            description={
              driver === "tab"
                ? `This tab moves everything while it stays open. Drive of the chosen people: ${formatBytesCompact(selectedDriveBytes)}; up to ${formatBytesCompact(tabDriveLimit)} can move from a tab.`
                : "The server moves everything: run wgw:google-migration:run on the server after starting."
            }
            below={
              driveTooBigForTab ? (
                <span className="text-sm text-destructive">
                  Drive is too large to move from a tab here. Leave Drive out, or move on an install
                  with a worker.
                </span>
              ) : undefined
            }
          >
            <Select
              value={driver}
              onValueChange={(v) => setDriver(v === "worker" ? "worker" : "tab")}
            >
              <CollectionGhostSelectTrigger id="google-migration-driver" label={<SelectValue />} />
              <SelectContent align="end">
                <SelectItem value="tab">This tab</SelectItem>
                <SelectItem value="worker">Server worker</SelectItem>
              </SelectContent>
            </Select>
          </FieldLabelRow>
          {inventory.groupSuggestions.length > 0 ? (
            <FieldLabelRow
              layout="inline"
              label="Google Groups"
              description={`Not moved. Make a Team of one later if it fits: ${inventory.groupSuggestions.map((g) => g.name).join(", ")}.`}
            >
              {null}
            </FieldLabelRow>
          ) : null}
          <FieldLabelRow
            layout="inline"
            label={run && run.status !== "running" ? "Move again" : "Start"}
            description={
              run && run.status !== "running"
                ? "On switch-over day: brings only what changed since the last pass."
                : `${selectedPeople.length} people, ${drives.filter((d) => d.selected).length} shared drives.`
            }
            below={
              collisions.length > 0 ? (
                <span className="text-sm text-destructive">
                  Choose another username for {collisions.map((p) => p.email).join(", ")}.
                </span>
              ) : undefined
            }
          >
            <Button
              variant="outline"
              size="sm"
              disabled={
                busy !== null ||
                running ||
                selectedPeople.length === 0 ||
                types.size === 0 ||
                driveTooBigForTab ||
                collisions.length > 0
              }
              onClick={start}
            >
              {busy === "start" ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
              {run && run.status !== "running" ? "Move again" : "Start the move"}
            </Button>
          </FieldLabelRow>
        </WorkspacePageSection>
      ) : null}

      {run ? (
        <WorkspacePageSection
          title={`Progress, pass ${run.pass}`}
          icon={<Activity aria-hidden />}
          action={
            running ? (
              <Button
                type="button"
                variant="ghost"
                className="-me-3"
                onClick={() => guard("cancel", async () => setRun(await api.cancel(run.id)))}
              >
                <StopCircle className="size-4 mr-2" />
                Cancel
              </Button>
            ) : undefined
          }
        >
          <FieldLabelRow
            layout="inline"
            label={statusLabel(run)}
            description={
              running && run.driver === "tab"
                ? "Keep this tab open until it is done. Closing it pauses the move; opening this page again goes on."
                : run.status === "done"
                  ? "When you no longer need it, remove our client from Google's domain-wide delegation."
                  : undefined
            }
            below={<ProgressBar done={run.jobsDone} total={run.jobsTotal} />}
          >
            <Tag
              dot
              tone={
                run.status === "done" ? "success" : run.status === "running" ? "pending" : "warning"
              }
              label={`${run.jobsDone} / ${run.jobsTotal}`}
            />
          </FieldLabelRow>
          <DataTable
            data={run.people}
            columns={progressColumns}
            rowKey={(row) => `${row.kind}:${row.google}`}
          />
        </WorkspacePageSection>
      ) : null}

      {report && report.losses.length > 0 ? (
        <WorkspacePageSection title="What did not come over" icon={<ScrollText aria-hidden />}>
          <DataTable
            data={report.losses}
            columns={lossColumns}
            rowKey={(row) => `${row.who}|${row.type}|${row.item}|${row.reason}`}
          />
        </WorkspacePageSection>
      ) : null}
    </>
  );
}

const DEFAULT_SCOPES = [
  "https://www.googleapis.com/auth/admin.directory.user.readonly",
  "https://www.googleapis.com/auth/admin.directory.group.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/carddav",
  "https://www.googleapis.com/auth/contacts.readonly",
  "https://www.googleapis.com/auth/tasks.readonly",
  "https://www.googleapis.com/auth/keep.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
];

function statusLabel(run: GoogleMigrationProgress): string {
  if (run.status === "running") return "Moving";
  if (run.status === "cancelled") return "Cancelled";
  return run.losses > 0 ? `Done, ${run.losses} things to look at` : "Done";
}

function CopyValue({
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

function ProgressBar({ done, total }: { done: number; total: number }): ReactNode {
  const percent = total > 0 ? Math.max(2, Math.round((done / total) * 100)) : 0;
  return (
    <div className="admin-updates-progress-track">
      <div className="admin-updates-progress-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}
