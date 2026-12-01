import { EllipsisVertical } from "lucide-react";
import { IconButton } from "@/button/src/icon-button";
import { Button } from "@/button/src/button";
import { DataTable, type DataTableColumn } from "@/data-table/src/data-table";
import { formatRelativeDay, parseTimestamp } from "@/lib/datetime/format-list-date";
import type { AppPassword } from "@/lib/api/wgw/app-passwords";
import { WorkspaceAppIcon, WorkspaceHomeIcon } from "@/lib/workspace-app-icon";
import type { WorkspaceAppId } from "@/lib/workspace-app-icons";
import {
  appPasswordLabels as labels,
  appPasswordScopeLabel,
} from "@/settings-core/src/settings-app-passwords-labels";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";

/** The suite icon of the kind of app: Calendar stands for Calendars & tasks, Drive for Files. */
const SCOPE_APP_ICON: Partial<Record<string, WorkspaceAppId>> = {
  carddav: "contacts",
  caldav: "calendar",
  files: "drive",
  meet: "meet",
};

/** "2 days ago", or "Never" for a password no app has used yet. */
export function appPasswordLastUsed(row: AppPassword, now = new Date()): string {
  const used = row.lastUsedAt ? parseTimestamp(row.lastUsedAt) : null;
  if (used === null) return labels.never;
  return formatRelativeDay(new Date(used), now, { capitalised: true });
}

/** Day and month; the year too when it is not this year. */
export function appPasswordDay(raw: string, now = new Date()): string {
  const ms = parseTimestamp(raw);
  if (ms === null) return raw;
  const date = new Date(ms);
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(date);
}

/** App icon and name, then (muted) the book it is limited to, or that the book is gone. */
function AccessCell({ row }: { row: AppPassword }) {
  const { service, collection, collectionName } = row.scope;
  const appId = SCOPE_APP_ICON[service];
  let limit: string | null = null;
  if (collection !== null) {
    if (!row.available) limit = labels.scopeUnavailable;
    else if (collectionName) limit = labels.accessIn(collectionName);
  }
  return (
    <span className="settings-app-passwords__access">
      {appId ? <WorkspaceAppIcon appId={appId} /> : <WorkspaceHomeIcon />}
      <span>{appPasswordScopeLabel(service)}</span>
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
  onRevokeAll: () => void;
};

/**
 * The app passwords as a table: name, what each reaches, when it was last used, and a row menu
 * (the day it was made, Revoke). Under it a count, with Revoke all beside it from two on.
 * Renaming needs a PATCH on the server; the row menu has no Rename until there is one.
 */
export function AppPasswordsTable({ rows, onRevoke, onRevokeAll }: TableProps) {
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
            <DropdownMenuLabel className="settings-app-passwords__created">
              {labels.created(appPasswordDay(row.createdAt))}
            </DropdownMenuLabel>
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
      <p className="settings-app-passwords__footer">
        <span>{labels.count(rows.length)}</span>
        {rows.length > 1 ? (
          <Button type="button" variant="ghost" size="xs" onClick={onRevokeAll}>
            {labels.removeAllButton}
          </Button>
        ) : null}
      </p>
    </>
  );
}
