import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCheck, Inbox } from "lucide-react";
import { linkedInviteUid } from "@/calendar-core/src/calendar-route-search";
import type { CalendarEventSelectionOrigin } from "@/calendar-core/src/calendar-event-preview";
import { useCalendarDisplayPrefs } from "@/calendar-core/src/use-calendar-display-prefs";
import { defaultPickerCalendarId } from "@/lib/calendar-event-calendar-picker";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import { CalendarInvitationCard } from "@/calendar-core/src/calendar-invitation-card";
import {
  filterInvitationsByTab,
  linkedInvitationTab,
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
  const tabRef = useRef<{
    tab: CalendarInvitationInboxTab;
    setTab: (next: CalendarInvitationInboxTab) => void;
  }>({ tab, setTab: () => undefined });
  tabRef.current = {
    tab,
    setTab: (next) => {
      if (tabProp === undefined) setUncontrolledTab(next);
      onTabChange?.(next);
    },
  };
  // A notification link lands on the invitation: its tab first (once the list has it), then
  // the card scrolled into view.
  const linkedRef = useRef<"pending" | "tab" | "done">("pending");
  const settleTimerRef = useRef<number | null>(null);
  useEffect(() => () => window.clearTimeout(settleTimerRef.current ?? undefined), []);
  useEffect(() => {
    if (!linkedUid || linkedRef.current === "done") return;
    const linked = linkedInvitationTab(notifications, linkedUid);
    if (!linked) return;
    if (linkedRef.current === "pending") {
      linkedRef.current = "tab";
      if (linked.tab !== tabRef.current.tab) {
        tabRef.current.setTab(linked.tab);
        return;
      }
    }
    if (linked.tab !== tabRef.current.tab) return;
    const card = scrollRef.current?.querySelector(
      `[data-invitation-id="${CSS.escape(linked.id)}"]`,
    );
    if (!card) return;
    linkedRef.current = "done";
    card.scrollIntoView?.({ block: "nearest" });
    // The panel slides in and the cards settle (event-card upgrades): once more when they have.
    settleTimerRef.current = window.setTimeout(() => {
      if (card.isConnected) card.scrollIntoView?.({ block: "nearest" });
    }, 400);
  }, [linkedUid, notifications, tab, visible]);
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
