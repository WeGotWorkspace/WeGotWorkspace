import { publicFeedLabels } from "@/calendar-core/src/calendar-public-feed-labels";
import { defaultAlarmsCardLabels } from "@/alarms-card/src/alarms-card";
import { noPeopleOrTeamsFoundCopy, sharePrincipalCopy } from "@/share-ui/share-labels";
import { CALENDAR_LIST_EMPTY_LABEL } from "@/lib/calendar-elements/CalendarListView/calendar-list-empty-label";
import type { CalendarViewId } from "@/lib/models/calendar-types";
import { defaultOwnerScopeLabels } from "@/ui/owner-scope-labels";
import { mergeWorkspaceLabels, workspaceLabels } from "@/lib/workspace/workspace-labels";

export type CalendarUILabels = {
  appTitle: string;
  viewMonth: string;
  viewWeek: string;
  viewDay: string;
  viewYear: string;
  viewSelectLabel: string;
  showAsList: string;
  showAsCalendar: string;
  today: string;
  /** Prev/next accessible names — match `shiftAnchor` step unit per view. */
  previousDay: string;
  nextDay: string;
  previousWeek: string;
  nextWeek: string;
  previousMonth: string;
  nextMonth: string;
  previousYear: string;
  nextYear: string;
  newEvent: string;
  /** Accessible name for the New event menu chevron. */
  newEventMenu: string;
  importIcs: string;
  importDialogTitle: string;
  importFileInvalid: string;
  importDestinationLegend: string;
  importSubmit: string;
  toastImportSuccess: string;
  toastImportPartial: string;
  toastImportFailed: string;
  toastImportOffline: string;
  /** Toast line when the file also had tasks (VTODOs), which Calendar leaves out. */
  importTasksSkipped: (count: number) => string;
  /** Dialog error when the file has tasks but no events. */
  importFileHasOnlyTasks: string;
  myCalendarsSection: string;
  myCalendarsShowAll: string;
  myCalendarsHideAll: string;
  sharedWithMeSection: string;
  /** Owned + group reminder lists in the Calendar sidebar overlay. */
  tasksSection: string;
  tasksSectionShowAll: string;
  tasksSectionHideAll: string;
  /** Inbound shared reminder lists. Distinct from calendar Shared with me. */
  sharedTaskListsSection: string;
  untitledTask: string;
  taskDueOpenInTasks: string;
  taskDueListLabel: string;
  /** Sidebar section for generated calendars (Birthdays). */
  otherCalendarsSection: string;
  birthdaysCalendar: string;
  birthdayOpenInContacts: string;
  birthdayAddressBookLabel: string;
  /** "Turns 36" in the birthday popover; `{age}` is replaced. */
  birthdayTurnsAge: string;
  subscribedCalendarsSection: string;
  teamCalendarBadge: string;
  viewOnlyCalendarBadge: string;
  calendarDirectoryLabel: string;
  calendarDirectoryPersonal: (ownerLabel: string) => string;
  calendarDirectoryGroup: (name: string) => string;
  calendarDirectoryReadOnlyLabel: string;
  newCalendar: string;
  createCalendar: string;
  editCalendar: string;
  editCalendarTitle: string;
  createCalendarTitle: string;
  calendarNameLabel: string;
  calendarColorLabel: string;
  deleteCalendar: string;
  deleteCalendarConfirmTitle: string;
  deleteCalendarConfirmDescription: string;
  changeCalendarOwnerConfirmTitle: string;
  changeCalendarOwnerConfirmToGroup: (groupName: string) => string;
  changeCalendarOwnerConfirmToPersonal: string;
  changeCalendarOwnerConfirm: string;
  subscribeCalendar: string;
  subscribeCalendarTitle: string;
  /** Primary action in the subscribe dialog. */
  subscribeCalendarSubmit: string;
  subscribeUrlLabel: string;
  subscribeUrlPlaceholder: string;
  unsubscribeCalendar: string;
  unsubscribeCalendarConfirmTitle: string;
  unsubscribeCalendarConfirmDescription: string;
  removeSharedCalendar: string;
  removeSharedCalendarConfirmTitle: string;
  removeSharedCalendarConfirmDescription: string;
  /** Tooltip / accessible name for the subscribed-calendar sidebar mark. */
  subscribedCalendarBadge: string;
  /** Sidebar mark on a calendar with a public feed. */
  publishedCalendarBadge: string;
  publishCalendarTitle: string;
  publishCalendarEnabledHint: string;
  publishCalendarDisabledHint: string;
  publishCalendarHttpsLabel: string;
  publishCalendarBusyLabel: string;
  publishCalendarBusyHint: string;
  publishCalendarTurnOn: string;
  publishCalendarTurnOff: string;
  publishCalendarBusyTurnOn: string;
  publishCalendarBusyTurnOff: string;
  copyHttpsUrl: string;
  /** Tooltip / accessible name for the webcal:// subscribe link. */
  openInCalendar: string;
  unpublishCalendarTitle: string;
  unpublishCalendarDescription: string;
  unpublishCalendarConfirm: string;
  toastCalendarCreated: string;
  toastCalendarUpdated: string;
  toastCalendarDeleted: string;
  toastCalendarSubscribed: string;
  toastCalendarUnsubscribed: string;
  toastCalendarShareRemoved: string;
  toastCalendarSubscribeFailed: string;
  toastFeedPublished: string;
  toastFeedUnpublished: string;
  toastFeedCopied: string;
  toastMeetLinkReplaced: string;
  toastFeedFailed: string;
  toastCalendarSaveFailed: string;
  viewsSection: string;
  untitledEvent: string;
  /** Detail pane (list mode) with no event selected. */
  selectEvent: string;
  allDay: string;
  noEventsInRange: string;
  searchPlaceholder: string;
  searchTitle: string;
  searchNoMatch: string;
  /** `{start}` / `{end}` are locale month+year of the searched window. */
  toastEventCreated: string;
  toastEventUpdated: string;
  toastEventSaveUndone: string;
  deleteEventConfirmTitle: string;
  deleteEventsConfirmTitle: (count: number) => string;
  deleteEventsConfirmBody: (count: number) => string;
  toastEventsDeleted: (count: number) => string;
  toastEventsMoved: (count: number) => string;
  selectionLabel: string;
  selectionTitle: (count: number) => string;
  selectionMoveToCalendar: string;
  selectionMoveDescription: string;
  selectionMoveField: string;
  selectionMove: string;
  selectionDone: string;
  deleteEventConfirmBody: string;
  toastEventDeleted: string;
  toastEventDeleteUndone: string;
  toastEventSaveFailed: string;
  recurrenceScopeEditTitle: string;
  recurrenceScopeDeleteTitle: string;
  /** Scope prompt when changing RSVP on a repeating invitation. */
  recurrenceScopeRsvpTitle: string;
  recurrenceScopeEditDescription: string;
  recurrenceScopeDeleteDescription: string;
  recurrenceScopeRsvpDescription: string;
  recurrenceScopeThisInstance: string;
  recurrenceScopeThisAndFuture: string;
  /** Delete only — destroy the master series. */
  recurrenceScopeAllInstances: string;
  editEventTitle: string;
  createEventTitle: string;
  eventTitleLabel: string;
  eventTitlePlaceholder: string;
  eventCalendarLabel: string;
  eventStartLabel: string;
  eventEndLabel: string;
  eventAllDayLabel: string;
  /** Card heading for all-day, start, end, and time zone. */
  eventWhenSectionTitle: string;
  eventTimeZoneLabel: string;
  /** Floating / wall-clock option (no fixed TZID). */
  eventTimeZoneLocalLabel: string;
  eventLocationLabel: string;
  /** Placeholder for the location field (e.g. "Add location"). */
  eventLocationPlaceholder: string;
  /** Card heading for the meeting URL field. */
  eventMeetSectionTitle: string;
  /** Row caption of the meeting link in the event form. */
  eventMeetLinkLabel: string;
  /** Accessible name for the Meet actions menu trigger. */
  eventMeetAdd: string;
  /** Menu item: generate an ad-hoc meeting link. */
  eventMeetNewLink: string;
  /** Channel-list heading inside the Meet actions menu. */
  eventMeetPickChannel: string;
  eventMeetChannelsLoading: string;
  /** Shown as a retryable menu item when the channel list fetch fails. */
  eventMeetChannelsError: string;
  eventMeetChannelsEmpty: string;
  /** Menu item under a partial channel list: loads the next page. */
  eventMeetChannelsMore: string;
  /** Confirm title when generating over a non-empty meeting URL. */
  eventMeetReplaceTitle: string;
  eventMeetReplaceDescription: string;
  eventMeetReplaceConfirm: string;
  eventMeetJoin: string;
  eventMeetUrlLabel: string;
  eventMeetUrlPlaceholder: string;
  /** Apply-to control when editing a recurring occurrence. */
  eventMeetApplyTo: string;
  /** GET 404 / swept room — same copy as Meet missing-invite. */
  eventMeetDeadLink: string;
  /** Channel URL + email-only invitees — choice dialog. */
  eventMeetChannelEmailTitle: string;
  eventMeetChannelEmailDescription: string;
  eventMeetChannelEmailKeepBoth: string;
  eventMeetChannelEmailStripEmails: string;
  eventMeetChannelEmailReplaceLink: string;
  /** Persistent hint after keeping both. */
  eventMeetEmailGuestsNoAccessHint: string;
  eventNotesLabel: string;
  eventNotesPlaceholder: string;
  /** Compact details popover — opens the existing event dialog. */
  eventDetailsEdit: string;
  eventDetailsMoreInvitees: (count: number) => string;
  /** Standalone field label for busy/free “Show as”. */
  eventShowAs: string;
  eventShowAsBusy: string;
  eventShowAsFree: string;
  /** Under "Show as" while an all-day event is Free (#1927). */
  eventAlarmsLabel: string;
  eventAlarmsNone: string;
  eventAlarmAdd: string;
  eventAlarmRemove: string;
  /** Visible label on each alarm row (not the card title). */
  eventAlarmRow: string;
  /** Empty offset option and trailing unused slot. */
  eventAlarmNone: string;
  /** Offset select on a single alarm row (not the card title). */
  eventAlarmOffset: string;
  eventAlarmAtStart: string;
  eventAlarm5Min: string;
  eventAlarm10Min: string;
  eventAlarm15Min: string;
  eventAlarm30Min: string;
  eventAlarm1Hour: string;
  eventAlarm1Day: string;
  eventRepeatLabel: string;
  eventRecurrenceEndsLabel: string;
  eventRecurrenceEndsNever: string;
  eventRecurrenceEndsOnDate: string;
  eventRecurrenceEndsAfter: string;
  eventRecurrenceEndsCountSuffix: string;
  save: string;
  /** Primary submit on the edit surface (popover / dialog). */
  saveChanges: string;
  cancel: string;
  delete: string;
  invitationsSection: string;
  invitationsEmpty: string;
  invitationsEmptyResponded: string;
  invitationsDismiss: string;
  invitationsClosePanel: string;
  invitationsCountOne: string;
  invitationsCountMany: (count: number) => string;
  invitationsRespondedCountOne: string;
  invitationsRespondedCountMany: (count: number) => string;
  invitationsTabNew: string;
  invitationsTabResponded: string;
  invitationsFilterAria: string;
  invitationsToggleShow: string;
  invitationsToggleHide: string;
  invitationsOrganizerUnknown: string;
  eventAttendeesLabel: string;
  eventAttendeesHint: string;
  eventAttendeesAdd: string;
  eventAttendeesEmpty: string;
  eventAttendeesEmailPlaceholder: string;
  eventAttendeesEmailAdd: string;
  eventAttendeesEmailUnavailable: string;
  eventAttendeesRemove: string;
  eventAttendeesSearchEmpty: string;
  eventAttendeesTeammate: string;
  /** Search-row meta for a person inside the Project who shares no Team (#2841). */
  eventAttendeesProjectCollaborator: string;
  eventAttendeesContactWork: string;
  eventAttendeesContactHome: string;
  eventAttendeesContactSchool: string;
  eventAttendeesOrganizer: string;
  eventAttendeesRsvpAccepted: string;
  eventAttendeesRsvpTentative: string;
  eventAttendeesRsvpDeclined: string;
  eventAttendeesRsvpDelegated: string;
  eventAttendeesRsvpNeedsAction: string;
  /** Busy tooltip heading. */
  eventAttendeesAvailabilityBusyWith: string;
  /** Busy tooltip row for a period without a title (owner shares the time only). */
  eventAttendeesAvailabilityBusyUntitled: string;
  /** Busy tooltip time for an all-day period. */
  eventAttendeesAvailabilityAllDay: string;
  /** #2933: free, but outside the teammate's working hours. */
  eventAttendeesAvailabilityOutsideHours: string;
  eventAttendeesAvailabilityWorks: (hours: string, timeZone: string) => string;
  eventAttendeesAvailabilityDayOff: (weekday: string) => string;
  rsvpAccept: string;
  rsvpMaybe: string;
  rsvpDecline: string;
  rsvpLabel: string;
  rsvpRespond: string;
  rsvpSeriesHint: string;
  toastRsvpFailed: string;
  toastRsvpUpdated: string;
  toastRsvpUndone: string;
  toastInvitationCancelled: string;
  pendingSync: string;
  shareCalendarSectionTitle: string;
  shareCalendarSectionHint: string;
  shareCalendarAddPlaceholder: string;
  shareCalendarSearchEmpty: string;
  shareCalendarOffline: string;
  shareCalendarFailed: string;
  sharedCalendar: string;
  removeCalendarShareTitle: string;
  removeCalendarShareConfirm: string;
  conflictTitle: string;
  conflictDescription: (title: string) => string;
  conflictRemaining: (count: number) => string;
  conflictKeepMine: string;
  conflictUseServer: string;
  /** Team availability sidebar and its offline notice (#1910). */
  teamAvailabilitySection: string;
  teamAvailabilitySelf: (displayName: string) => string;
  teamAvailabilityShow: (name: string) => string;
  teamAvailabilityHide: (name: string) => string;
  teamAvailabilityShowSelf: string;
  teamAvailabilityHideSelf: string;
  teamAvailabilityFilter: string;
  teamAvailabilityNoMatch: string;
  teamAvailabilityIncomplete: string;
  teamAvailabilityShowAll: string;
  teamAvailabilityHideAll: string;
  /** The notice bar's accessible name, the same in every app. */
  noticeBarLabel: string;
  /** The notice bar row while calendar changes fail to sync (#1895). */
  syncFailedNotice: string;
  retrySync: string;
  teamAvailabilityOfflineUpdated: (age: string) => string;
  teamAvailabilityOfflineUncached: string;
  teamAvailabilityOfflineNone: string;
  teamAvailabilityJustNow: string;
  /** Title of a busy block whose owner shares no details. */
  teamAvailabilityBusy: string;
  // Busy-block popover (#1911).
  teamAvailabilityPreviewTitle: (name: string) => string;
  teamAvailabilityPreviewNoDetails: string;
  teamAvailabilityPreviewTime: string;
  teamAvailabilityPreviewLocation: string;
};

export const defaultCalendarLabels: CalendarUILabels = {
  appTitle: "Calendar",
  viewMonth: "Month",
  viewWeek: "Week",
  viewDay: "Day",
  viewYear: "Year",
  viewSelectLabel: "Calendar view",
  showAsList: "List view",
  showAsCalendar: "Calendar view",
  today: "Today",
  previousDay: "Previous day",
  nextDay: "Next day",
  previousWeek: "Previous week",
  nextWeek: "Next week",
  previousMonth: "Previous month",
  nextMonth: "Next month",
  previousYear: "Previous year",
  nextYear: "Next year",
  newEvent: "New event",
  newEventMenu: "More calendar actions",
  importIcs: "Import ICS",
  importDialogTitle: "Import events",
  importFileInvalid: "Choose an .ics file",
  importDestinationLegend: "Destination calendar",
  importSubmit: "Import",
  toastImportSuccess: "Events imported",
  toastImportPartial: "Some events could not be imported",
  toastImportFailed: "Could not import events",
  toastImportOffline: "ICS import requires an internet connection",
  importTasksSkipped: (count) =>
    count === 1
      ? "1 task was skipped. Import it in Tasks."
      : `${count} tasks were skipped. Import them in Tasks.`,
  importFileHasOnlyTasks: "This file has tasks, not events. Import it in Tasks.",
  myCalendarsSection: "Calendars",
  myCalendarsShowAll: "Show all my calendars",
  myCalendarsHideAll: "Hide all my calendars",
  sharedWithMeSection: workspaceLabels.sharing.sharedWithMe,
  tasksSection: "Reminders",
  tasksSectionShowAll: "Show all reminders",
  tasksSectionHideAll: "Hide all reminders",
  sharedTaskListsSection: "Shared reminders",
  untitledTask: "Untitled task",
  taskDueOpenInTasks: "Open in Tasks",
  taskDueListLabel: "List",
  otherCalendarsSection: "Other",
  birthdaysCalendar: "Birthdays",
  birthdayOpenInContacts: "Open in Contacts",
  birthdayAddressBookLabel: "Address book",
  birthdayTurnsAge: "Turns {age}",
  subscribedCalendarsSection: "Subscriptions",
  teamCalendarBadge: "Team calendar",
  viewOnlyCalendarBadge: workspaceLabels.sharing.viewOnly,
  calendarDirectoryLabel: defaultOwnerScopeLabels.label,
  calendarDirectoryPersonal: defaultOwnerScopeLabels.personal,
  calendarDirectoryGroup: defaultOwnerScopeLabels.group,
  calendarDirectoryReadOnlyLabel: defaultOwnerScopeLabels.readOnlyLabel,
  newCalendar: "New calendar",
  createCalendar: "Create calendar",
  editCalendar: "Edit calendar",
  editCalendarTitle: "Edit calendar",
  createCalendarTitle: "New calendar",
  calendarNameLabel: workspaceLabels.dialog.nameField,
  calendarColorLabel: workspaceLabels.dialog.colorField,
  deleteCalendar: "Delete calendar",
  deleteCalendarConfirmTitle: "Delete calendar?",
  deleteCalendarConfirmDescription:
    "Events on this calendar will be permanently deleted. This cannot be undone.",
  changeCalendarOwnerConfirmTitle: workspaceLabels.sharing.changeOwnerTitle,
  changeCalendarOwnerConfirmToGroup: (groupName) =>
    `This calendar will move to ${groupName}. Events and existing shares stay. People who are not in that team lose access unless they have a share.`,
  changeCalendarOwnerConfirmToPersonal:
    "This calendar will move to your personal calendars. Events and existing shares stay. Other Team members lose access unless they have a share.",
  changeCalendarOwnerConfirm: workspaceLabels.sharing.changeOwner,
  subscribeCalendar: "Subscribe to a calendar",
  subscribeCalendarTitle: "Subscribe to calendar",
  subscribeCalendarSubmit: "Subscribe",
  subscribeUrlLabel: "Calendar URL",
  subscribeUrlPlaceholder: "https://… or webcal://…",
  unsubscribeCalendar: "Unsubscribe",
  unsubscribeCalendarConfirmTitle: "Unsubscribe?",
  unsubscribeCalendarConfirmDescription:
    "This removes the subscribed calendar and its events. The remote feed is unchanged.",
  removeSharedCalendar: "Remove calendar",
  removeSharedCalendarConfirmTitle: "Remove this calendar?",
  removeSharedCalendarConfirmDescription:
    "It disappears from your list. The owner’s share is unchanged, so it can be added again later.",
  subscribedCalendarBadge: "Subscribed calendar",
  publishedCalendarBadge: "Public link",
  publishCalendarTitle: publicFeedLabels.title,
  publishCalendarEnabledHint: "Anyone with the link can subscribe. Access is view only",
  publishCalendarDisabledHint: "Turn on to publish this calendar as an ICS / webcal feed.",
  publishCalendarHttpsLabel: publicFeedLabels.address,
  publishCalendarBusyLabel: publicFeedLabels.busyOnly,
  publishCalendarBusyHint: "Publish times only. Titles, people, and notes stay off the feed.",
  publishCalendarTurnOn: "Publish this calendar",
  publishCalendarTurnOff: "Stop publishing this calendar",
  publishCalendarBusyTurnOn: "Publish busy times only",
  publishCalendarBusyTurnOff: "Publish full event details",
  copyHttpsUrl: workspaceLabels.sharing.copyLink,
  openInCalendar: "Open in Calendar",
  unpublishCalendarTitle: publicFeedLabels.stopTitle,
  unpublishCalendarDescription: publicFeedLabels.stopDescription,
  unpublishCalendarConfirm: publicFeedLabels.stopConfirm,
  toastCalendarCreated: "Calendar created",
  toastCalendarUpdated: "Calendar updated",
  toastCalendarDeleted: "Calendar deleted",
  toastCalendarSubscribed: "Calendar subscribed",
  toastCalendarUnsubscribed: "Unsubscribed",
  toastCalendarShareRemoved: "Calendar removed",
  toastCalendarSubscribeFailed: "Could not subscribe to calendar",
  toastFeedPublished: "Calendar published",
  toastFeedUnpublished: "Feed unpublished",
  toastFeedCopied: "Link copied",
  toastMeetLinkReplaced: "New meeting link created. The old link no longer works.",
  toastFeedFailed: "Could not update calendar feed",
  toastCalendarSaveFailed: "Could not save calendar",
  viewsSection: "Views",
  untitledEvent: "Untitled event",
  selectEvent: "Select an event",
  allDay: "All day",
  noEventsInRange: CALENDAR_LIST_EMPTY_LABEL,
  searchPlaceholder: "Search events…",
  searchTitle: "Search",
  searchNoMatch: "No matching events in downloaded calendars",
  toastEventCreated: "Event created",
  toastEventUpdated: "Event updated",
  toastEventSaveUndone: "Event change undone.",
  deleteEventConfirmTitle: "Delete event?",
  deleteEventsConfirmTitle: (count) => (count === 1 ? "Delete event?" : `Delete ${count} events?`),
  deleteEventsConfirmBody: (count) =>
    count === 1
      ? "This event will be removed from your calendar."
      : "These events will be removed from your calendar. Repeating events lose only the selected dates.",
  toastEventsDeleted: (count) => (count === 1 ? "Event deleted" : `${count} events deleted`),
  toastEventsMoved: (count) => (count === 1 ? "Event moved" : `${count} events moved`),
  selectionLabel: "Multiple selection",
  selectionTitle: (count) => (count === 1 ? "1 event selected" : `${count} events selected`),
  selectionMoveToCalendar: "Move to calendar",
  selectionMoveDescription: "Repeating events move with their whole series.",
  selectionMoveField: "Calendar",
  selectionMove: workspaceLabels.dialog.move,
  selectionDone: workspaceLabels.dialog.done,
  deleteEventConfirmBody: "This event will be removed from your calendar.",
  toastEventDeleted: "Event deleted",
  toastEventDeleteUndone: "Deletion undone.",
  toastEventSaveFailed: "Could not save event",
  recurrenceScopeEditTitle: "You're changing a repeating event.",
  recurrenceScopeDeleteTitle: "You're deleting a repeating event.",
  recurrenceScopeRsvpTitle: "You're updating your RSVP for a repeating event.",
  recurrenceScopeEditDescription:
    "Do you want to change only this occurrence, or this and all future events?",
  recurrenceScopeDeleteDescription:
    "Do you want to delete only this occurrence, this and all future events, or the entire series?",
  recurrenceScopeRsvpDescription:
    "Do you want to update your RSVP for only this occurrence, or this and all future events?",
  recurrenceScopeThisInstance: "Only this event",
  recurrenceScopeThisAndFuture: "All future events",
  recurrenceScopeAllInstances: "All events",
  editEventTitle: "Edit event",
  createEventTitle: "New event",
  eventTitleLabel: "Title",
  eventTitlePlaceholder: "Add title",
  eventCalendarLabel: "Calendar",
  eventStartLabel: "Starts",
  eventEndLabel: "Ends",
  eventAllDayLabel: "All day",
  eventWhenSectionTitle: "When",
  eventTimeZoneLabel: "Time zone",
  eventTimeZoneLocalLabel: "Local (floating)",
  eventLocationLabel: "Location",
  eventLocationPlaceholder: "Add location",
  eventMeetSectionTitle: "Meet",
  eventMeetLinkLabel: "Meeting link",
  eventMeetAdd: "Create Meet Room URL",
  eventMeetNewLink: "New meeting link",
  eventMeetPickChannel: "Attach a Meet channel link",
  eventMeetChannelsLoading: "Loading channels…",
  eventMeetChannelsError: "Could not load channels. Try again",
  eventMeetChannelsEmpty: "No channels yet",
  eventMeetChannelsMore: "More channels",
  eventMeetReplaceTitle: "Replace Meet link?",
  eventMeetReplaceDescription:
    "A new meeting link will replace the current one. The previous room will expire, and anyone with the current join URL will lose access.",
  eventMeetReplaceConfirm: "Replace",
  eventMeetJoin: "Join",
  eventMeetUrlLabel: "Meeting link",
  eventMeetUrlPlaceholder: "https://…",
  eventMeetApplyTo: "Apply Meet to",
  eventMeetDeadLink: "This meeting is not active. Ask the host for a fresh invite link.",
  eventMeetChannelEmailTitle: "Email guests can't join this Meet channel",
  eventMeetChannelEmailDescription:
    "This meeting uses a members-only Meet channel. People invited by email only cannot join the Meet. They can still receive a calendar invitation and RSVP. Workspace members keep Meet access.",
  eventMeetChannelEmailKeepBoth: "Ignore",
  eventMeetChannelEmailStripEmails: "Remove Email Invites",
  eventMeetChannelEmailReplaceLink: "Use Meeting Link",
  eventMeetEmailGuestsNoAccessHint:
    "Email guests will receive a calendar invite but cannot join this Meet. The channel is members-only.",
  eventNotesLabel: "Description",
  eventNotesPlaceholder: "Add description",
  eventDetailsEdit: workspaceLabels.dialog.edit,
  eventDetailsMoreInvitees: (count) => (count === 1 ? "+1 more" : `+${count} more`),
  eventShowAs: "Show as",
  eventShowAsBusy: "Busy",
  eventShowAsFree: "Free",
  eventAlarmsLabel: defaultAlarmsCardLabels.eventAlarmsLabel,
  eventAlarmsNone: "No alarms",
  eventAlarmAdd: "Add alert",
  eventAlarmRemove: defaultAlarmsCardLabels.eventAlarmRemove,
  eventAlarmRow: "Alert",
  eventAlarmNone: defaultAlarmsCardLabels.eventAlarmNone,
  eventAlarmOffset: defaultAlarmsCardLabels.eventAlarmOffset,
  eventAlarmAtStart: defaultAlarmsCardLabels.eventAlarmAtStart,
  eventAlarm5Min: defaultAlarmsCardLabels.eventAlarm5Min,
  eventAlarm10Min: defaultAlarmsCardLabels.eventAlarm10Min,
  eventAlarm15Min: defaultAlarmsCardLabels.eventAlarm15Min,
  eventAlarm30Min: defaultAlarmsCardLabels.eventAlarm30Min,
  eventAlarm1Hour: defaultAlarmsCardLabels.eventAlarm1Hour,
  eventAlarm1Day: defaultAlarmsCardLabels.eventAlarm1Day,
  eventRepeatLabel: "Repeat",
  eventRecurrenceEndsLabel: "Ends",
  eventRecurrenceEndsNever: "Ends never",
  eventRecurrenceEndsOnDate: "Ends on date",
  eventRecurrenceEndsAfter: "Ends after",
  eventRecurrenceEndsCountSuffix: "times",
  save: workspaceLabels.dialog.save,
  saveChanges: workspaceLabels.dialog.save,
  cancel: workspaceLabels.dialog.cancel,
  delete: workspaceLabels.dialog.delete,
  invitationsSection: "Invitations",
  invitationsEmpty: "No pending invitations. Invites you receive will appear here.",
  invitationsEmptyResponded: "No responded invitations yet.",
  invitationsDismiss: "Dismiss",
  invitationsClosePanel: "Close invitations",
  invitationsCountOne: "1 pending",
  invitationsCountMany: (count: number) => `${count} pending`,
  invitationsRespondedCountOne: "1 responded",
  invitationsRespondedCountMany: (count: number) => `${count} responded`,
  invitationsTabNew: "New",
  invitationsTabResponded: "Responded",
  invitationsFilterAria: "Invitation inbox",
  invitationsToggleShow: "Show invitations",
  invitationsToggleHide: "Hide invitations",
  invitationsOrganizerUnknown: "Organizer",
  eventAttendeesLabel: "Participants",
  eventAttendeesHint: "Add teammates, contacts, or anyone with an email address.",
  eventAttendeesAdd: "Add participants",
  eventAttendeesEmpty: "No participants yet.",
  eventAttendeesEmailPlaceholder: "Add participants…",
  eventAttendeesEmailAdd: "Add email",
  eventAttendeesEmailUnavailable:
    "System email is unavailable. External invitees are saved on the event but will not receive an invitation.",
  eventAttendeesRemove: "Remove participant",
  eventAttendeesSearchEmpty: noPeopleOrTeamsFoundCopy,
  eventAttendeesTeammate: "Teammate",
  eventAttendeesProjectCollaborator: "Project collaborator",
  eventAttendeesContactWork: "Work",
  eventAttendeesContactHome: "Home",
  eventAttendeesContactSchool: "School",
  eventAttendeesOrganizer: "Organizer",
  eventAttendeesRsvpAccepted: "Accepted",
  eventAttendeesRsvpTentative: "Maybe",
  eventAttendeesRsvpDeclined: "Declined",
  eventAttendeesRsvpDelegated: "Delegated",
  eventAttendeesRsvpNeedsAction: "Needs response",
  eventAttendeesAvailabilityBusyWith: "Busy at this time",
  eventAttendeesAvailabilityBusyUntitled: "Busy",
  eventAttendeesAvailabilityAllDay: "All day",
  eventAttendeesAvailabilityOutsideHours: "Outside working hours",
  eventAttendeesAvailabilityWorks: (hours, timeZone) => `Works ${hours} (${timeZone})`,
  eventAttendeesAvailabilityDayOff: (weekday) => `Not working on ${weekday}`,
  rsvpAccept: "Accept",
  rsvpMaybe: "Maybe",
  rsvpDecline: "Decline",
  rsvpLabel: "RSVP",
  rsvpRespond: "Respond",
  rsvpSeriesHint: "Accept and Decline apply to the entire series.",
  toastRsvpFailed: "Could not send RSVP",
  toastRsvpUpdated: "Invitation updated",
  toastRsvpUndone: "Invitation change undone.",
  toastInvitationCancelled: "This invitation was cancelled",
  pendingSync: workspaceLabels.sync.pending,
  shareCalendarSectionTitle: workspaceLabels.sharing.teamAccess,
  shareCalendarSectionHint: sharePrincipalCopy.sectionHint,
  shareCalendarAddPlaceholder: sharePrincipalCopy.addPlaceholder,
  shareCalendarSearchEmpty: noPeopleOrTeamsFoundCopy,
  shareCalendarOffline: "Sharing changes require a connection.",
  shareCalendarFailed: "Could not update sharing.",
  sharedCalendar: "Shared with you",
  removeCalendarShareTitle: workspaceLabels.sharing.removeAccessTitle,
  removeCalendarShareConfirm: sharePrincipalCopy.removeConfirm("calendar"),
  conflictTitle: workspaceLabels.sync.conflictTitle,
  conflictDescription: (title) =>
    `"${title}" was changed on the server while you were offline. Keep your version or use the server copy?`,
  conflictRemaining: (count) =>
    count === 1 ? "1 more conflict waiting" : `${count} more conflicts waiting`,
  conflictKeepMine: workspaceLabels.sync.keepMine,
  conflictUseServer: "Use server",
  teamAvailabilitySection: "Team availability",
  teamAvailabilitySelf: (displayName) => `${displayName} (you)`,
  teamAvailabilityShow: (name) => `Show ${name}'s availability`,
  teamAvailabilityHide: (name) => `Hide ${name}'s availability`,
  teamAvailabilityShowSelf: "Show your own availability",
  teamAvailabilityHideSelf: "Hide your own availability",
  teamAvailabilityFilter: "Filter teammates",
  teamAvailabilityNoMatch: "No teammates match",
  teamAvailabilityIncomplete: "Some busy times could not be loaded.",
  teamAvailabilityShowAll: "Show all teammates' availability",
  teamAvailabilityHideAll: "Hide all teammates' availability",
  noticeBarLabel: workspaceLabels.noticeBarLabel,
  syncFailedNotice: workspaceLabels.sync.failedNotice,
  retrySync: workspaceLabels.dialog.retry,
  teamAvailabilityOfflineUpdated: (age) => `Offline · teammates' availability updated ${age}.`,
  teamAvailabilityOfflineUncached: "Some weeks in view are not available offline.",
  teamAvailabilityOfflineNone:
    "Offline · teammates' availability for this period is not available offline.",
  teamAvailabilityJustNow: "just now",
  teamAvailabilityBusy: "Busy",
  teamAvailabilityPreviewTitle: (name) => `${name}'s availability`,
  teamAvailabilityPreviewNoDetails: "Only busy times are shared.",
  teamAvailabilityPreviewTime: "Time",
  teamAvailabilityPreviewLocation: "Location",
};

export function mergeCalendarLabels(overrides?: Partial<CalendarUILabels>): CalendarUILabels {
  return mergeWorkspaceLabels(defaultCalendarLabels, overrides);
}

/** Tooltip / aria-label pair for header prev/next — same unit `shiftAnchor` steps. */
export function calendarPeriodNavLabels(
  view: CalendarViewId,
  labels: Pick<
    CalendarUILabels,
    | "previousDay"
    | "nextDay"
    | "previousWeek"
    | "nextWeek"
    | "previousMonth"
    | "nextMonth"
    | "previousYear"
    | "nextYear"
  >,
): { previous: string; next: string } {
  switch (view) {
    case "day":
      return { previous: labels.previousDay, next: labels.nextDay };
    case "week":
      return { previous: labels.previousWeek, next: labels.nextWeek };
    case "month":
      return { previous: labels.previousMonth, next: labels.nextMonth };
    case "year":
      return { previous: labels.previousYear, next: labels.nextYear };
  }
}

/** The generic toast for a calendar dialog that the server refused or could not save. */
export function calendarDialogFailedToast(
  labels: Pick<CalendarUILabels, "toastCalendarSubscribeFailed" | "toastCalendarSaveFailed">,
  mode: "create" | "edit" | "subscribe",
): string {
  return mode === "subscribe"
    ? labels.toastCalendarSubscribeFailed
    : labels.toastCalendarSaveFailed;
}
