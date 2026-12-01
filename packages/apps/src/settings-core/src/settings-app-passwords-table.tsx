import { EllipsisVertical } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import { DataTable, type DataTableColumn } from "@/data-table/src/data-table";
import { formatRelativeDay, parseTimestamp } from "@/lib/datetime/format-list-date";
import type { AppPassword } from "@/lib/api/wgw/app-passwords";
import { WorkspaceAppIcon, WorkspaceHomeIcon } from "@/lib/workspace-app-icon";
import { workspaceAppLabel } from "@/lib/workspace-app-icons";
import {
  APP_PASSWORD_SERVICE_APPS,
  appPasswordLabels as labels,
} from "@/settings-core/src/settings-app-passwords-labels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/** The suite icon(s) of a service for the Access option; All apps gets the suite mark. */
export function AppPasswordScopeIcons({ service }: { service: string }) {
  if (service === "all") return <WorkspaceHomeIcon />;
  return (
    <>
      {(APP_PASSWORD_SERVICE_APPS[service] ?? []).map((appId) => (
        <WorkspaceAppIcon key={appId} appId={appId} />
      ))}
    </>
  );
}

/** "2 days ago", or "Never" for a password no app has used yet. */
export function appPasswordLastUsed(row: AppPassword, now = new Date()): string {
  const used = row.lastUsedAt ? parseTimestamp(row.lastUsedAt) : null;
  if (used === null) return labels.never;
  return formatRelativeDay(new Date(used), now, { capitalised: true });
}

/** The app icons (names in their tooltips), then (muted) the book it is limited to, or that the book is gone. */
function AccessCell({ row }: { row: AppPassword }) {
  const { service, collection, collectionName } = row.scope;
  let limit: string | null = null;
  if (collection !== null) {
    if (!row.available) limit = labels.scopeUnavailable;
    else if (collectionName) limit = labels.accessIn(collectionName);
  }
  const appIds = APP_PASSWORD_SERVICE_APPS[service] ?? APP_PASSWORD_SERVICE_APPS.all!;
  const names = appIds.map(workspaceAppLabel);
  return (
    <span className="settings-app-passwords__access">
      {/* The names, written out for text and tests; the icons carry them for sight and hearing. */}
      <span className="sr-only" aria-hidden>
        {names.join(", ")}
      </span>
      {appIds.map((appId, index) => (
        <Tooltip key={appId}>
          <TooltipTrigger asChild>
            <span
              className="settings-app-passwords__app"
              role="img"
              aria-label={names[index]}
              tabIndex={-1}
            >
              <WorkspaceAppIcon appId={appId} />
            </span>
          </TooltipTrigger>
          <TooltipContent>{names[index]}</TooltipContent>
        </Tooltip>
      ))}
      {limit ? (
        <span
          className={
            row.available
              ? "settings-app-passwords__limit"
              : "settings-app-passwords__limit settings-app-passwords__limit--gone"
          }
        >
          {limit}
        </span>
      ) : null}
    </span>
  );
}

type TableProps = {
  rows: AppPassword[];
  onRevoke: (row: AppPassword) => void;
};

/**
 * The app passwords as a table: name, what each reaches, when it was last used, and a row menu
 * (Revoke).
 * Renaming needs a PATCH on the server; the row menu has no Rename until there is one.
 */
export function AppPasswordsTable({ rows, onRevoke }: TableProps) {
  const columns: DataTableColumn<AppPassword>[] = [
    {
      key: "name",
      header: labels.columnName,
      headerClassName: "w-full sm:w-2/5",
      cellClassName: "max-w-0 truncate",
      render: (row) => row.name,
    },
    {
      key: "access",
      header: labels.columnAccess,
      render: (row) => <AccessCell row={row} />,
    },
    {
      key: "lastUsed",
      header: labels.columnLastUsed,
      muted: true,
      shrink: true,
      // The app that signed in last is a detail: it sits in the cell's tooltip.
      render: (row) => (
        <span title={row.lastUsedClient ?? undefined}>{appPasswordLastUsed(row)}</span>
      ),
    },
    {
      key: "actions",
      header: <span className="sr-only">{labels.columnActions}</span>,
      align: "end",
      shrink: true,
      render: (row) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              type="button"
              variant="ghost"
              label={labels.moreOptions(row.name)}
              icon={<EllipsisVertical aria-hidden />}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              className="menu-item--severity-danger menu-item--interactive"
              onSelect={() => onRevoke(row)}
            >
              {labels.removeButton}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];
  return (
    <>
      <DataTable data={rows} columns={columns} rowKey={(row) => String(row.id)} />
    </>
  );
}
