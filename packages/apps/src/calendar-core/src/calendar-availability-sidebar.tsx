import { useMemo, useState } from "react";
import { CircleAlert } from "lucide-react";
import type { CalendarAvailabilityPublicLinkOperations } from "@/lib/api/wgw/calendar-availability-public-link";
import {
  CollectionSidebarMark,
  CollectionSidebarRow,
} from "@/collection-sidebar/src/collection-sidebar-row";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { sectionToggleAll } from "@/sidebar-section/src/section-toggle-all";
import { Input } from "@/ui/input";
import type { JmapTeamMember } from "@/lib/jmap-client/availability/types";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import { availabilityColor } from "@/calendar-core/src/calendar-availability-overlay";
import { CalendarAvailabilityDialog } from "@/calendar-core/src/calendar-availability-dialog";
import { calendarAvailabilityLinkLabels } from "@/calendar-core/src/calendar-availability-link-labels";
import type { TeamAvailabilityState } from "@/calendar-core/src/use-team-availability";
import "./calendar-availability-sidebar.css";

/** A filter shows once the section has more rows than this. */
export const TEAM_AVAILABILITY_FILTER_THRESHOLD = 8;

type SidebarLabels = Pick<
  CalendarUILabels,
  | "teamAvailabilitySection"
  | "teamAvailabilitySelf"
  | "teamAvailabilityShow"
  | "teamAvailabilityHide"
  | "teamAvailabilityShowSelf"
  | "teamAvailabilityHideSelf"
  | "teamAvailabilityFilter"
  | "teamAvailabilityNoMatch"
  | "teamAvailabilityIncomplete"
  | "teamAvailabilityShowAll"
  | "teamAvailabilityHideAll"
>;

export type CalendarAvailabilitySidebarProps = {
  /** Members null or empty renders nothing. */
  availability: Pick<
    TeamAvailabilityState,
    | "members"
    | "shownIds"
    | "incompleteIds"
    | "collapsed"
    | "toggleShown"
    | "setShown"
    | "toggleCollapsed"
  > &
    Partial<Pick<TeamAvailabilityState, "colors">>;
  labels: SidebarLabels;
  /** Stories and tests: the public link behind the own row's pencil. */
  publicLinkOperations?: CalendarAvailabilityPublicLinkOperations;
};

function rowName(member: JmapTeamMember, labels: SidebarLabels): string {
  return member.isSelf ? labels.teamAvailabilitySelf(member.name) : member.name;
}

/** "Show/Hide {name}'s availability"; the own row reads "your own availability". */
function visibilityLabel(member: JmapTeamMember, shown: boolean, labels: SidebarLabels): string {
  if (member.isSelf) {
    return shown ? labels.teamAvailabilityHideSelf : labels.teamAvailabilityShowSelf;
  }
  return shown
    ? labels.teamAvailabilityHide(member.name)
    : labels.teamAvailabilityShow(member.name);
}

/**
 * Team availability, after Shared with me (#1910). One row per teammate who
 * shares with the user, hidden by default; ticking one paints their busy
 * blocks on the grid. The heading's dot shows or hides everyone at once.
 * Collapsible, with a filter above eight rows. The user's own row has a pencil
 * that opens "Edit availability" with the public link (#2404); that row exists
 * only while the user shares, which the link needs.
 */
export function CalendarAvailabilitySidebar({
  availability,
  labels,
  publicLinkOperations,
}: CalendarAvailabilitySidebarProps) {
  const { members, shownIds, incompleteIds, collapsed, colors } = availability;
  const onToggleShown = availability.toggleShown;
  const [filter, setFilter] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const showFilter = (members?.length ?? 0) > TEAM_AVAILABILITY_FILTER_THRESHOLD;
  const query = showFilter ? filter.trim().toLocaleLowerCase() : "";
  const rows = useMemo(
    () =>
      (members ?? []).filter(
        (member) =>
          !query ||
          member.name.toLocaleLowerCase().includes(query) ||
          member.id.toLocaleLowerCase().includes(query),
      ),
    [members, query],
  );
  if (!members || members.length === 0) return null;
  // Over everyone listed, not just the rows a filter leaves.
  const memberIds = members.map((member) => member.id);

  return (
    <>
      <SidebarSection
        title={labels.teamAvailabilitySection}
        className="calendar-availability-sidebar"
        collapsed={collapsed}
        onToggleCollapsed={availability.toggleCollapsed}
        toggleAll={sectionToggleAll({
          ids: memberIds,
          isOn: (id) => shownIds.has(id),
          onSetAll: (on) => availability.setShown(memberIds, on),
          showLabel: labels.teamAvailabilityShowAll,
          hideLabel: labels.teamAvailabilityHideAll,
        })}
        beforeList={
          showFilter ? (
            <div className="calendar-availability-sidebar__filter">
              <Input
                type="search"
                variant="search"
                size="sm"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={labels.teamAvailabilityFilter}
                aria-label={labels.teamAvailabilityFilter}
              />
            </div>
          ) : null
        }
      >
        {rows.map((member) => {
          const name = rowName(member, labels);
          const shown = shownIds.has(member.id);
          return (
            <CollectionSidebarRow
              key={member.id}
              blockName="calendar-sidebar-row"
              className="calendar-availability-sidebar__row"
              name={name}
              color={availabilityColor(member.id, colors)}
              visible={shown}
              visibilityLabel={visibilityLabel(member, shown, labels)}
              onToggleVisibility={() => onToggleShown(member.id)}
              onEdit={member.isSelf ? () => setEditOpen(true) : undefined}
              editLabel={member.isSelf ? calendarAvailabilityLinkLabels.editSelf : undefined}
              badges={
                shown && incompleteIds.has(member.id) ? (
                  <CollectionSidebarMark
                    label={labels.teamAvailabilityIncomplete}
                    className="calendar-availability-sidebar__incomplete"
                  >
                    <CircleAlert className="size-3.5" aria-hidden />
                  </CollectionSidebarMark>
                ) : null
              }
            />
          );
        })}
        {rows.length === 0 ? (
          <li className="sidebar-section__note">{labels.teamAvailabilityNoMatch}</li>
        ) : null}
      </SidebarSection>
      <CalendarAvailabilityDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        publicLinkOperations={publicLinkOperations}
      />
    </>
  );
}
