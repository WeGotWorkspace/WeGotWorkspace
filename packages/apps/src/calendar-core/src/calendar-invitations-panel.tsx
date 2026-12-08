import { useMemo, useRef, useState } from "react";
import { CheckCheck, Inbox } from "lucide-react";
import { calendarInviteUidFromSearch } from "@/calendar-core/src/calendar-route-search";
import type { CalendarEventSelectionOrigin } from "@/calendar-core/src/calendar-event-preview";
import { useCalendarDisplayPrefs } from "@/calendar-core/src/use-calendar-display-prefs";
import { defaultPickerCalendarId } from "@/lib/calendar-event-calendar-picker";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import { CalendarInvitationCard } from "@/calendar-core/src/calendar-invitation-card";
import {
  filterInvitationsByTab,
  type CalendarInvitationInboxTab,
} from "@/calendar-core/src/calendar-invitation-event";
import type { CalendarInfo } from "@/lib/models/calendar-types";
import type {
  CalendarSchedulingNotification,
  CalendarSchedulingRespondStatus,
} from "@/lib/api/wgw/calendar-scheduling";
import { DocsCollabSidebarPanel } from "@/text-editor-core/docs-collab/docs-collab-card";
import "./calendar-invitations-panel.css";

export type CalendarInvitationsPanelProps = {
  notifications: CalendarSchedulingNotification[];
  labels: CalendarUILabels;
  locale: string;
  calendars?: CalendarInfo[];
  defaultCalendarId?: string;
  activeId?: string | null;
  showCloseButton?: boolean;
  tab?: CalendarInvitationInboxTab;
  onTabChange?: (tab: CalendarInvitationInboxTab) => void;
  onClose: () => void;
  onRespond: (
    id: string,
    status: CalendarSchedulingRespondStatus,
    calendarId?: string,
  ) => void | Promise<void>;
  onOpenEvent?: (eventId: string, origin?: CalendarEventSelectionOrigin) => void;
  onSelect?: (id: string) => void;
};

/** A notification link (`?invite=<uid>`) opens this panel on that invitation. */
function linkedInviteUid(): string | null {
  return typeof window === "undefined" ? null : calendarInviteUidFromSearch(window.location.search);
}

export const hasInviteLink = () => linkedInviteUid() !== null;

export function CalendarInvitationsPanel({
  notifications,
  labels,
  locale,
  calendars = [],
  defaultCalendarId,
  activeId = null,
  showCloseButton = true,
  tab: tabProp,
  onTabChange,
  onClose,
  onRespond,
  onOpenEvent,
  onSelect,
}: CalendarInvitationsPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [linkedUid] = useState(linkedInviteUid);
  const [uncontrolledTab, setUncontrolledTab] = useState<CalendarInvitationInboxTab>("new");
  const tab = tabProp ?? uncontrolledTab;
  const visible = useMemo(() => filterInvitationsByTab(notifications, tab), [notifications, tab]);
  const count = visible.length;
  const { inviteCalendarId } = useCalendarDisplayPrefs();
  const inviteTargetId = defaultPickerCalendarId(calendars, inviteCalendarId || defaultCalendarId);

  return (
    <DocsCollabSidebarPanel
      className="calendar-invitations-panel"
      ariaLabel={labels.invitationsSection}
      title={labels.invitationsSection}
      closeLabel={labels.invitationsClosePanel}
      onClose={onClose}
      showCloseButton={showCloseButton}
      scrollRef={scrollRef}
      empty={count === 0}
      emptyLabel={tab === "responded" ? labels.invitationsEmptyResponded : labels.invitationsEmpty}
      listClassName="docs-collab-sidebar-panel__list calendar-invitations-panel__list"
      filter={{
        value: tab,
        onChange: (next) => {
          if (tabProp === undefined) setUncontrolledTab(next);
          onTabChange?.(next);
        },
        ariaLabel: labels.invitationsFilterAria,
        className: "calendar-invitations-panel__filter",
        options: [
          {
            value: "new",
            label: labels.invitationsTabNew,
            icon: <Inbox className="size-4" aria-hidden />,
          },
          {
            value: "responded",
            label: labels.invitationsTabResponded,
            icon: <CheckCheck className="size-4" aria-hidden />,
          },
        ],
      }}
    >
      {visible.map((notification) => (
        <CalendarInvitationCard
          key={notification.id}
          notification={notification}
          labels={labels}
          locale={locale}
          calendars={calendars}
          defaultCalendarId={inviteTargetId}
          active={activeId === notification.id || notification.uid === linkedUid}
          onSelect={(origin) => {
            onSelect?.(notification.id);
            const eventId = notification.eventId?.trim() || notification.id;
            onOpenEvent?.(eventId, origin);
          }}
          onRespond={(status, calendarId) => onRespond(notification.id, status, calendarId)}
        />
      ))}
    </DocsCollabSidebarPanel>
  );
}
