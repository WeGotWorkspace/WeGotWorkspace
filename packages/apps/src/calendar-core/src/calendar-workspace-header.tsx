import type { ReactNode, RefObject } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "@/button/src/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { CollectionGhostButton } from "@/ui/collection-ghost-select";
import { ViewHeader } from "@/view-header/src/view-header";
import { ViewModeToggle } from "@/view-mode-toggle/src/view-mode-toggle";
import type { CalendarPresentation, CalendarViewId } from "@/lib/models/calendar-types";
import {
  calendarPeriodNavLabels,
  type CalendarUILabels,
} from "@/calendar-core/src/calendar-labels";
import { CALENDAR_SEARCH_MIN_QUERY_LENGTH } from "@/calendar-core/src/calendar-route-search";
import { CALENDAR_VIEW_ORDER } from "@/calendar-core/src/calendar-workspace-nav";

export type CalendarWorkspaceHeaderProps = {
  L: CalendarUILabels;
  title: string;
  compactTitle?: string;
  view: CalendarViewId;
  presentation: CalendarPresentation;
  /** List mode's search is showing results (the range controls rest). */
  searching: boolean;
  /** Wide list mode has room for the full range title. */
  wideList: boolean;
  /** Multi-select hides the search field. */
  multiSelected: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  searchQuery: string;
  onSearchInput: (query: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onPresentationChange: (presentation: CalendarPresentation) => void;
  /** A header menu (range, grid/list) is open: the grid ignores the pointer meanwhile. */
  onMenuOpenChange: (open: boolean) => void;
  onSelectView: (view: CalendarViewId) => void;
  onToday: () => void;
  onPrevious: () => void;
  onNext: () => void;
  /** The invitations inbox, in both modes (list mode opens it as a side drawer). */
  invitationsTrigger: ReactNode;
};

/**
 * The calendar's header. Wide screens open with the calendar/list switch, then the range title
 * (its menu holds Today); the wide grid keeps one row with the period menu, previous / next and
 * the inbox. List mode puts the period menu and arrows on a second row. Phones: the title row,
 * then calendar/list (a menu) and the period menu, with the arrows at the end.
 */
export function CalendarWorkspaceHeader({
  L,
  title,
  compactTitle,
  view,
  presentation,
  searching,
  wideList,
  multiSelected,
  sidebarOpen,
  onToggleSidebar,
  searchQuery,
  onSearchInput,
  searchInputRef,
  onPresentationChange,
  onMenuOpenChange,
  onSelectView,
  onToday,
  onPrevious,
  onNext,
  invitationsTrigger,
}: CalendarWorkspaceHeaderProps) {
  const listLayout = presentation === "list";
  const periodNav = calendarPeriodNavLabels(view, L);
  const viewLabels: Record<CalendarViewId, string> = {
    month: L.viewMonth,
    week: L.viewWeek,
    day: L.viewDay,
    year: L.viewYear,
  };
  const periodMenu: DropdownMenuEntry[] = CALENDAR_VIEW_ORDER.map((id) => ({
    id,
    label: viewLabels[id],
    checked: view === id,
    onClick: () => onSelectView(id),
  }));
  // The range title's menu has one entry: back to today.
  const titleMenu: DropdownMenuEntry[] = [
    { id: "today", label: L.today, icon: <CalendarDays />, onClick: onToday },
  ];
  const isMobile = useIsMobile();
  // The grid has the full width for one row; the list header only has its narrow column.
  const oneRow = !isMobile && !listLayout;
  const periodMenuButton = (
    <DropdownMenu
      items={periodMenu}
      disabled={searching}
      onOpenChange={onMenuOpenChange}
      trigger={
        <CollectionGhostButton
          className="calendar-header-toolbar__period"
          label={viewLabels[view]}
          disabled={searching}
        />
      }
    />
  );
  const presentationSwitch = (
    <ViewModeToggle
      value={presentation}
      onChange={onPresentationChange}
      gridLabel={L.showAsCalendar}
      listLabel={L.showAsList}
      disabled={searching}
      // Phones keep the compact menu; wide headers show both modes side by side.
      variant={isMobile ? "menu" : "segmented"}
      onOpenChange={onMenuOpenChange}
    />
  );
  const periodArrows = (
    <>
      <IconButton
        label={periodNav.previous}
        icon={<ChevronLeft className="size-4" />}
        size="md"
        variant="ghost"
        disabled={searching}
        onClick={onPrevious}
      />
      <IconButton
        label={periodNav.next}
        icon={<ChevronRight className="size-4" />}
        size="md"
        variant="ghost"
        disabled={searching}
        onClick={onNext}
      />
    </>
  );
  const toolbar = (
    <div
      className={cn("calendar-header-toolbar", isMobile && "calendar-header-toolbar--with-switch")}
    >
      {isMobile ? presentationSwitch : null}
      {periodMenuButton}
      <div className="calendar-header-toolbar__end">{periodArrows}</div>
    </div>
  );
  return (
    <>
      <div className="calendar-header-row">
        <ViewHeader
          title={searching ? L.searchTitle : title}
          // Narrow headers (phones, the grid) fall back to the short range.
          compactTitle={searching || wideList ? undefined : compactTitle}
          titleMenu={searching ? undefined : titleMenu}
          onTitleMenuOpenChange={onMenuOpenChange}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={onToggleSidebar}
          {...(listLayout
            ? {
                searchPlaceholder: L.searchPlaceholder,
                searchValue: searchQuery,
                onSearchInput,
                searchMinLength: CALENDAR_SEARCH_MIN_QUERY_LENGTH,
                searchHidden: multiSelected,
                searchInputRef,
              }
            : {})}
          actions={
            !oneRow ? undefined : (
              <div className="calendar-header-actions">
                {periodMenuButton}
                <div className="calendar-header-actions__arrows">{periodArrows}</div>
              </div>
            )
          }
          // Wide screens: calendar/list leads the title row; phones keep it on the second row.
          titlePrefix={isMobile ? undefined : presentationSwitch}
          titleTrailing={invitationsTrigger}
        />
      </div>
      {oneRow ? null : toolbar}
    </>
  );
}
