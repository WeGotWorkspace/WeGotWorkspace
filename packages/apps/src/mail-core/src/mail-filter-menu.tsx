import { memo } from "react";
import { ListFilter } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import type { MailUILabels } from "@/mail-core/src/mail-labels";
import { mailFiltersActive, type MailListFilters } from "@/mail-core/src/mail-list-model";

export type MailFilterMenuProps = {
  L: MailUILabels;
  filters: MailListFilters;
  threaded: boolean;
  onToggleFilter: (key: keyof MailListFilters) => void;
  onSetThreaded: (threaded: boolean) => void;
};

/**
 * The list header's filter, as in Tasks: one icon button and a menu of checkable rows that toggle
 * without closing it, with a dot on the button while a filter is on. The second segment picks
 * conversations or single messages.
 */
export const MailFilterMenu = memo(function MailFilterMenu({
  L,
  filters,
  threaded,
  onToggleFilter,
  onSetThreaded,
}: MailFilterMenuProps) {
  const items: DropdownMenuEntry[] = [
    { type: "heading", id: "show-heading", label: L.filterShow },
    {
      id: "filter:unread",
      label: L.unreadOnly,
      checked: filters.unread,
      keepOpen: true,
      onClick: () => onToggleFilter("unread"),
    },
    {
      id: "filter:starred",
      label: L.filterStarred,
      checked: filters.starred,
      keepOpen: true,
      onClick: () => onToggleFilter("starred"),
    },
    {
      id: "filter:attachments",
      label: L.filterAttachments,
      checked: filters.attachments,
      keepOpen: true,
      onClick: () => onToggleFilter("attachments"),
    },
    { type: "separator", id: "filter-separator" },
    { type: "heading", id: "group-heading", label: L.filterGroup },
    {
      id: "group:threads",
      label: L.groupConversations,
      checked: threaded,
      keepOpen: true,
      onClick: () => onSetThreaded(true),
    },
    {
      id: "group:messages",
      label: L.groupMessages,
      checked: !threaded,
      keepOpen: true,
      onClick: () => onSetThreaded(false),
    },
  ];
  const filtered = mailFiltersActive(filters);
  return (
    <DropdownMenu
      align="end"
      items={items}
      trigger={
        <IconButton
          label={L.filterMail}
          data-filtered={filtered ? "true" : undefined}
          icon={
            <span className="mail-list-panel__filter-icon">
              <ListFilter className="size-4" aria-hidden />
              {filtered ? <span className="mail-list-panel__filter-dot" aria-hidden /> : null}
            </span>
          }
          size="md"
          variant="outline"
        />
      }
    />
  );
});
