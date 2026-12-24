import { CollectionSidebarRow } from "@/collection-sidebar/src/collection-sidebar-row";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { BIRTHDAYS_CALENDAR_COLOR } from "@/calendar-core/src/calendar-birthday-overlay";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";

/**
 * "Other" → Birthdays: the generated calendar of contact birthdays (#2934). Only a show/hide
 * checkbox; the row is never selected, so it never becomes the calendar new events go to.
 */
export function CalendarBirthdaysSidebar({
  hidden,
  onToggleVisibility,
  labels,
}: {
  hidden: boolean;
  onToggleVisibility: () => void;
  labels: Pick<CalendarUILabels, "otherCalendarsSection" | "birthdaysCalendar">;
}) {
  return (
    <SidebarSection title={labels.otherCalendarsSection}>
      <CollectionSidebarRow
        blockName="calendar-sidebar-row"
        name={labels.birthdaysCalendar}
        color={BIRTHDAYS_CALENDAR_COLOR}
        selected={false}
        visible={!hidden}
        onToggleVisibility={onToggleVisibility}
      />
    </SidebarSection>
  );
}
