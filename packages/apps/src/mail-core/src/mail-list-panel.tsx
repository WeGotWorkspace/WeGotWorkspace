import { MailFilterMenu } from "@/mail-core/src/mail-filter-menu";
import {
  mailFiltersActive,
  mailListRows,
  type MailListFilters,
  type MailListRowItem,
} from "@/mail-core/src/mail-list-model";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Inbox } from "lucide-react";
import { CollectionListEnd } from "@/collection-layout/src/collection-list-end";
import { useCollectionListEndReached } from "@/collection-layout/src/use-collection-list-end-reached";
import { bindItemDragHandlers } from "@/list-item/src/use-delegated-list-item-events";
import type { MailAccount, MailThread } from "@/lib/models/mail-types";
import { ViewHeader } from "@/view-header/src/view-header";
import { WorkspaceList } from "@/workspace-list/src/workspace-list";
import { LoadingSpinner } from "@/loading-spinner/src/loading-spinner";
import { ListStickyHeader } from "@/list-sticky-header/src/list-sticky-header";
import { ListFilter } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { MAIL_SEARCH_SCOPES, type MailSearchScope } from "@/mail-core/src/mail-search";
import { MailListRow } from "@/mail-core/src/mail-list-row";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import "@/mail-core/src/mail-list-panel.css";

/** A row before it is measured: sender line, subject, a two-line preview and the gap under it. */
const MAIL_ROW_ESTIMATE_PX = 108;
/** A date header: the shared sticky header's height (2.25rem). */
const MAIL_HEADER_ESTIMATE_PX = 36;
const rowKey = (row: MailListRowItem) => row.key;
const rowEstimate = (row: MailListRowItem) =>
  row.kind === "header" ? MAIL_HEADER_ESTIMATE_PX : MAIL_ROW_ESTIMATE_PX;
const isDateHeader = (row: MailListRowItem) => row.kind === "header";
const headerId = (key: string) => `mail-list-${key.replace(/[^a-z0-9-]/gi, "-")}`;

/** A date section: its sticky header sticks for exactly its own rows. */
function renderDateSection(header: MailListRowItem, content: ReactNode[]) {
  return <section aria-labelledby={headerId(header.key)}>{content}</section>;
}

/**
 * End of a folder's list: when it scrolls into view, one more page of older mail is asked for
 * (past what the device keeps). Stops when there is nothing older or no connection.
 */
function MailListOlder({ loadOlder }: { loadOlder: () => Promise<boolean> }) {
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  // Another folder: start asking again.
  useEffect(() => setMore(true), [loadOlder]);
  const onEnd = useCallback(() => {
    setLoading(true);
    loadOlder()
      .then(setMore, () => setMore(false))
      .finally(() => setLoading(false));
  }, [loadOlder]);
  useCollectionListEndReached(listEndRef, more && !loading, onEnd);
  return more ? <CollectionListEnd listEndRef={listEndRef} /> : null;
}

/**
 * Where plain words look, at the search field's end: a filter icon button, as the list header's
 * filter, with a menu of All, From, To, Subject and Body. A dot while it is not All.
 */
function MailSearchScopeMenu({
  L,
  scope,
  onScope,
}: {
  L: MailUILabels;
  scope: MailSearchScope;
  onScope: (scope: MailSearchScope) => void;
}) {
  const items: DropdownMenuEntry[] = [
    { type: "heading", id: "scope-heading", label: L.searchScope },
    ...MAIL_SEARCH_SCOPES.map((option) => ({
      id: `scope:${option}`,
      label: L.searchScopes[option],
      checked: scope === option,
      onClick: () => onScope(option),
    })),
  ];
  const scoped = scope !== "all";
  return (
    <DropdownMenu
      align="end"
      items={items}
      trigger={
        <IconButton
          size="sm"
          label={scoped ? `${L.searchScope}: ${L.searchScopes[scope]}` : L.searchScope}
          data-filtered={scoped ? "true" : undefined}
          icon={
            <span className="mail-list-panel__filter-icon">
              <ListFilter className="size-4" aria-hidden />
              {scoped ? <span className="mail-list-panel__filter-dot" aria-hidden /> : null}
            </span>
          }
        />
      }
    />
  );
}

export type MailListPanelProps = {
  L: MailUILabels;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  viewLabel: string;
  threads: MailThread[];
  accounts: readonly MailAccount[];
  myEmails: ReadonlySet<string>;
  /** The list mixes accounts (a unified view or search): rows show their account. */
  showAccount: boolean;
  searching: boolean;
  listLoading: boolean;
  filters: MailListFilters;
  threaded: boolean;
  onToggleFilter: (key: keyof MailListFilters) => void;
  onSetThreaded: (threaded: boolean) => void;
  searchQuery: string;
  setSearchQuery: (value: string) => void;
  searchScope: MailSearchScope;
  setSearchScope: (scope: MailSearchScope) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  selectedIds: string[];
  selectionMode: boolean;
  activeId: string;
  isTouch: boolean;
  isItemDragging: (id: string) => boolean;
  handleSelect: (id: string, e: ReactMouseEvent) => void;
  enterSelectionFor: (id: string) => void;
  itemDragHandlers: (id: string) => Record<string, unknown>;
  toggleStar: (id: string) => void;
  archive: (ids: string[]) => void;
  selectionBar: ReactNode;
  /** A folder view that may hold older mail than the list: asks for another page of it. */
  loadOlder?: () => Promise<boolean>;
};

/** The conversation list column: header with search, rows, empty and loading states. */
export function MailListPanel({
  L,
  sidebarOpen,
  onToggleSidebar,
  viewLabel,
  threads,
  accounts,
  myEmails,
  showAccount,
  searching,
  listLoading,
  filters,
  threaded,
  onToggleFilter,
  onSetThreaded,
  searchQuery,
  setSearchQuery,
  searchScope,
  setSearchScope,
  searchInputRef,
  selectedIds,
  selectionMode,
  activeId,
  isTouch,
  isItemDragging,
  handleSelect,
  enterSelectionFor,
  itemDragHandlers,
  toggleStar,
  archive,
  selectionBar,
  loadOlder,
}: MailListPanelProps) {
  const multiSelecting = selectionMode || selectedIds.length > 1;
  const headerCount = multiSelecting ? selectedIds.length : threads.length;
  const headerCountLabel = multiSelecting ? L.listSelected(headerCount) : L.listItems(headerCount);

  const handlersRef = useRef({ toggleStar, archive });
  handlersRef.current = { toggleStar, archive };
  const onToggleStar = useCallback((id: string) => handlersRef.current.toggleStar(id), []);
  const onArchive = useCallback((id: string) => handlersRef.current.archive([id]), []);

  const accountById = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts],
  );
  const renderThread = useCallback(
    (thread: MailThread) => (
      <MailListRow
        thread={thread}
        L={L}
        myEmails={myEmails}
        account={
          showAccount && accounts.length > 1 ? (accountById.get(thread.accountId) ?? null) : null
        }
        isTouch={isTouch}
        dragging={isItemDragging(thread.id)}
        onToggleStar={onToggleStar}
        onArchive={onArchive}
      />
    ),
    [
      L,
      myEmails,
      showAccount,
      accounts.length,
      accountById,
      isTouch,
      isItemDragging,
      onToggleStar,
      onArchive,
    ],
  );
  const rows = useMemo(() => mailListRows(threads), [threads]);
  const renderRow = useCallback(
    (row: MailListRowItem) =>
      row.kind === "header" ? (
        <ListStickyHeader id={headerId(row.key)} emphasis={row.label} variant="frost" />
      ) : (
        renderThread(row.thread)
      ),
    [renderThread],
  );
  const paintActiveId = !multiSelecting && selectedIds.includes(activeId) ? activeId : "";
  const pinnedKeys = useMemo(() => (activeId ? [activeId] : []), [activeId]);

  return {
    header: (
      <ViewHeader
        sidebarOpen={sidebarOpen}
        onToggleSidebar={onToggleSidebar}
        title={viewLabel}
        titleSuffix={
          <span className="view-header__title-count" aria-label={headerCountLabel}>
            ({headerCount})
          </span>
        }
        actions={
          <MailFilterMenu
            L={L}
            filters={filters}
            threaded={threaded}
            onToggleFilter={onToggleFilter}
            onSetThreaded={onSetThreaded}
          />
        }
        searchPlaceholder={
          searchScope === "all" ? L.searchPlaceholder : L.searchScopePlaceholders[searchScope]
        }
        searchEnd={<MailSearchScopeMenu L={L} scope={searchScope} onScope={setSearchScope} />}
        searchValue={searchQuery}
        onSearchInput={setSearchQuery}
        searchInputRef={searchInputRef}
        searchHidden={multiSelecting}
      />
    ),
    listContent: listLoading ? (
      <div className="mail-list-panel__loading" aria-busy>
        <LoadingSpinner size="lg" label={L.listLoading} />
      </div>
    ) : (
      <>
        <WorkspaceList
          className="mail-list-panel__list"
          items={rows}
          getKey={rowKey}
          renderItem={renderRow}
          estimateSize={rowEstimate}
          isHeader={isDateHeader}
          renderSection={renderDateSection}
          pinnedKeys={pinnedKeys}
          isTouch={isTouch}
          activeId={paintActiveId}
          selectedIds={selectedIds}
          selectionMode={multiSelecting}
          onItemClick={handleSelect}
          onItemLongPress={enterSelectionFor}
          {...bindItemDragHandlers(itemDragHandlers)}
        />
        {loadOlder ? <MailListOlder loadOlder={loadOlder} /> : null}
      </>
    ),
    hasItems: listLoading || threads.length > 0,
    emptyLabel: searching
      ? L.emptySearch
      : mailFiltersActive(filters)
        ? L.emptyFiltered
        : L.emptyList,
    emptyIcon: <Inbox className="size-12" />,
    floatingActionBar: selectionBar,
  };
}
