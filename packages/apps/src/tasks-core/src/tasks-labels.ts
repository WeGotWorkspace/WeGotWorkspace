import type { CollabExternalWriteDialogLabels } from "@/collab-ui/collab-external-write-dialog";
import { noPeopleOrTeamsFoundCopy, sharePrincipalCopy } from "@/share-ui/share-labels";
import type { TaskWriteRefusal } from "@/lib/offline/tasks/tasks-refused-write";
import { defaultOwnerScopeLabels } from "@/ui/owner-scope-labels";
import { mergeWorkspaceLabels, workspaceLabels } from "@/lib/workspace/workspace-labels";

export type TasksUILabels = {
  appName: string;
  sidebarStatus: string;
  sidebarPriority: string;
  sidebarInbox: string;
  sidebarProjects: string;
  /** The sidebar section of people (Me first) whose tasks you can open. */
  sidebarAssignedTo: string;
  /** Marks you among other people (assignee field and picker, the sidebar row). */
  assigneeMeTag: string;
  /** Your own row in the sidebar: your display name, marked as you. */
  assignedToMeRow: (displayName: string) => string;
  sidebarSharedWithMe: string;
  /** The sidebar's Tags section: the tags in use, as chips (#2935). */
  sidebarTags: string;
  /** Shown when a newly typed tag is outside a-z and hyphen. */
  tagCharsetHint: string;
  toastTagAdded: (tag: string) => string;
  toastTagRemoved: (tag: string) => string;
  /** Tasks dropped on a tag in the sidebar. */
  toastTasksTagged: (count: number, tag: string) => string;
  toastTagUndone: string;
  toastTagRemovalUndone: string;
  /** Header pencil on a tag view: opens the rename tag dialog. */
  editTag: string;
  renameTagTitle: string;
  renameTagDescription: string;
  renameTagNameLabel: string;
  renameTagConfirm: string;
  /** Shown when the new name is already a tag: the two will merge. */
  renameTagMergeHint: (tag: string) => string;
  tagRenamed: (tag: string, count: number) => string;
  tagRenamedSomeSkipped: (tag: string, count: number, skipped: number) => string;
  tagRenameInvalidMessage: string;
  tagRenameReadOnlyMessage: string;
  tagRenameUndone: string;
  stateAll: string;
  newTaskMenu: string;
  addList: string;
  importTasks: string;
  importTasksOffline: string;
  importDialogTitle: string;
  importDestinationLegend: string;
  importNewList: string;
  importSubmit: string;
  importDone: string;
  importFileInvalid: string;
  importNoTasksInFile: string;
  importFileTooLarge: string;
  importFailed: string;
  importOffline: string;
  importedTasks: (count: number) => string;
  importNoneImported: string;
  importNotImportedHeading: (count: number) => string;
  importNotesHeading: string;
  importUntitledTask: string;
  importErrorAlreadyExists: string;
  importErrorTooComplex: string;
  importEventsSkipped: (count: number) => string;
  editList: string;
  viewOnlyListBadge: string;
  shareListSectionTitle: string;
  shareListSectionHint: string;
  shareListAddPlaceholder: string;
  shareListSearchEmpty: string;
  shareListOffline: string;
  shareListFailed: string;
  removeListShareTitle: string;
  removeListShareConfirm: string;
  removeSharedList: string;
  removeSharedListConfirmTitle: string;
  removeSharedListConfirmDescription: string;
  deleteList: string;
  deleteListConfirmTitle: string;
  deleteListConfirmDescription: string;
  toastListShareRemoved: string;
  toastListDeleted: string;
  stateToday: string;
  stateUpcoming: string;
  stateOverdue: string;
  stateAssignedToMe: string;
  stateNeedsAction: string;
  stateInProcess: string;
  stateCompleted: string;
  stateCancelled: string;
  newTask: string;
  listTasks: (count: number) => string;
  listSelected: (count: number) => string;
  refreshList: string;
  emptyDetail: string;
  selectTask: string;
  /** The open task's pane could not load (offline before it was cached). */
  detailLoadFailed: string;
  /** The List / Board switch above the tasks. */
  viewSwitchLabel: string;
  viewList: string;
  viewBoard: string;
  /** The board card quick view: open the full task. */
  boardOpenTask: string;
  boardExpand: string;
  boardCloseTask: string;
  boardMoreActions: string;
  boardComments: (count: number) => string;
  /** Dialog footer on phones. */
  boardDone: string;
  fallbackViewTitle: string;
  statusNeedsAction: string;
  statusInProcess: string;
  statusCompleted: string;
  statusCancelled: string;
  priorityNone: string;
  priorityHigh: string;
  priorityMedium: string;
  priorityLow: string;
  addTaskPriority: string;
  addTaskDue: string;
  dueLabel: string;
  dueToday: string;
  dueYesterday: string;
  dueTomorrow: string;
  /** The list row's due day, with `when` relative and mid-sentence ("in 3 days"). */
  dueRelative: (when: string) => string;
  noDue: string;
  descriptionLabel: string;
  remindMe: string;
  noReminders: string;
  remindersCount: (count: number) => string;
  remindingBefore: (durations: string) => string;
  remindingAfter: (durations: string) => string;
  remindingAfterClause: (durations: string) => string;
  /** The due time dropdown's empty choice: a due day without a time. */
  dueAllDay: string;
  dueTimeLabel: string;
  remindAtTimeOfTask: string;
  kanbanToggle: string;
  listView: string;
  /** Names the list menu beside the quick add field (a colleague's view). */
  quickAddListLabel: string;
  /** Quick add placeholder when no list is shared with the person being viewed. */
  quickAddNoSharedList: string;
  /** The list header filter button (status and priority). */
  filterTasks: string;
  addTaskName: string;
  addTaskNamePlaceholder: string;
  addTaskDescriptionPlaceholder: string;
  addTaskList: string;
  newProject: string;
  projectNameLabel: string;
  projectColorLabel: string;
  projectScopeLabel: string;
  projectScopePersonal: (ownerLabel: string) => string;
  projectScopeGroup: (name: string) => string;
  projectScopeReadOnlyLabel: string;
  changeListOwnerConfirmTitle: string;
  changeListOwnerConfirmToGroup: (groupName: string) => string;
  changeListOwnerConfirmToPersonal: string;
  changeListOwnerConfirm: string;
  createProjectButton: string;
  saveProjectButton: string;
  toastProjectCreated: string;
  toastProjectRenamed: (name: string) => string;
  toastProjectSaveFailed: string;
  addTaskStatus: string;
  addTaskButton: string;
  editTask: string;
  editTaskTitle: string;
  editTaskPrompt: string;
  saveTaskButton: string;
  markComplete: string;
  markIncomplete: string;
  taskActions: string;
  delete: string;
  deleteConfirmTitle: string;
  deleteConfirmBody: string;
  cancel: string;
  toastSaved: string;
  toastTaskAdded: string;
  toastTaskUpdated: string;
  /** Includes that comments stay in the old list (#2173). */
  toastTaskMoved: (count: number, listName: string) => string;
  toastCompleteUndone: string;
  toastTaskStatusChanged: (statusName: string) => string;
  toastStatusUndone: string;
  toastTaskReordered: string;
  toastDeleteUndone: string;
  toastMoveUndone: string;
  toastListUpdated: string;
  toastListRefreshFailed: string;
  createTaskTitle: string;
  untitledTask: string;
  subtasksLabel: string;
  tasksDisabledTitle: string;
  tasksDisabledMessage: string;
  pendingSync: string;
  /** List pane: the quick add field at the top of the list. */
  quickAddPlaceholder: string;
  quickAddLabel: string;
  searchPlaceholder: string;
  emptyList: string;
  /** Detail pane: the notes field and the field rows. */
  detailNotesPlaceholder: string;
  /** One alarm row, numbered from 1. */
  detailAlarm: (number: number) => string;
  assigneeLabel: string;
  /** Subtasks (#1415): the section in a task's detail and the parent link. */
  subtasksProgress: (done: number, total: number) => string;
  addSubtask: string;
  addSubtaskWaiting: string;
  openSubtask: (title: string) => string;
  openParentTask: (title: string) => string;
  deleteSubtask: (title: string) => string;
  subtaskOf: string;
  /** The "Subtask of" field's value when the task has no parent. */
  noParentTask: string;
  toastSubtaskParentSet: (parentTitle: string) => string;
  toastSubtaskParentCleared: string;
  toastSubtaskParentUndone: string;
  assigneeUnassigned: string;
  assigneePeople: (count: number) => string;
  assigneeSearch: string;
  assigneeLoading: string;
  /** Shown in place of the empty label while the other lists are still loading. */
  tasksLoading: string;
  assigneeLoadFailed: string;
  assigneeConnect: string;
  assigneeNoMatches: string;
  assigneeReadOnly: string;
  assigneeNoAccess: string;
  assigneeExternal: string;
  assigneeMore: (count: number) => string;
  /** Live text (#2208): why the save waits, access lost, and the outside-edit question. */
  liveTextTitleRequired: string;
  liveTextTooLong: string;
  liveTextAccessLostTitle: string;
  liveTextAccessLost: string;
  liveTextExternalWrite: CollabExternalWriteDialogLabels;
  /** Multi-select: the selection bar, the detail pane and the move dialog. */
  selectionLabel: string;
  selectionTitle: (count: number) => string;
  selectionComplete: string;
  selectionMoveToList: string;
  selectionMoveDescription: string;
  selectionDone: string;
  moveConfirm: string;
  /** Moving the open task to another list (same confirm as Notes and Contacts). */
  moveTaskTitle: string;
  /** Names where the comments stay (#2173): `fromListName` is the task's list now. */
  moveTaskDescription: (listName: string, fromListName?: string) => string;
  deleteSelectedTitle: (count: number) => string;
  deleteSelectedBody: (count: number) => string;
  toastTasksCompleted: (count: number) => string;
  toastTasksReopened: (count: number) => string;
  toastTasksDeleted: (count: number) => string;
  conflictTitle: string;
  conflictDescription: (title: string) => string;
  conflictRemaining: (count: number) => string;
  conflictKeepMine: string;
  conflictUseServer: string;
  conflictDescriptionFieldMerge: (title: string) => string;
  conflictFieldLocal: string;
  conflictFieldServer: string;
  conflictApplyMerge: string;
  /** A queued write the server refused for good (#1825). */
  taskWriteRefused: (title: string, reason: TaskWriteRefusal) => string;
  /** The dialog that asks where refused offline tasks go (#1825). */
  rescueStep: (step: number, total: number) => string;
  rescueListTitle: (count: number, listName: string) => string;
  rescueReason: (listName: string, reason: "gone" | "readOnly") => string;
  rescueEditsAsNew: string;
  rescueDestinationLabel: string;
  rescueNewList: string;
  rescueNewListLabel: string;
  rescueNewListName: (listName: string, reason: "gone" | "readOnly") => string;
  rescueMove: (count: number) => string;
  rescueDiscard: (count: number) => string;
  rescueLater: string;
  rescueNotice: (count: number, listNames: string[]) => string;
  rescueReview: string;
  /** Accessible name of the notice bar under the header. */
  noticeBarLabel: string;
  syncFailedNotice: string;
  retrySync: string;
  rescueMoved: (count: number, listName: string) => string;
  rescueDiscarded: (count: number) => string;
  rescueFailed: string;
  rescueOpenElsewhere: string;
};

export const defaultTasksLabels: TasksUILabels = {
  appName: "Tasks",
  sidebarStatus: "Status",
  sidebarPriority: "Priority",
  sidebarInbox: "Inbox",
  sidebarProjects: "Lists",
  sidebarAssignedTo: "Assigned to",
  assigneeMeTag: "(Me)",
  assignedToMeRow: (displayName) => `${displayName} (Me)`,
  sidebarSharedWithMe: workspaceLabels.sharing.sharedWithMe,
  sidebarTags: "Tags",
  tagCharsetHint: "Use letters a–z and -",
  toastTagAdded: (tag) => `Added ${tag}`,
  toastTagRemoved: (tag) => `Removed ${tag}`,
  toastTasksTagged: (count, tag) => `Tagged ${count} task${count === 1 ? "" : "s"} with ${tag}`,
  toastTagUndone: "Tag assignment undone.",
  toastTagRemovalUndone: "Tag removal undone.",
  editTag: "Edit tag",
  renameTagTitle: "Rename tag",
  renameTagDescription: "Every task with this tag gets the new name.",
  renameTagNameLabel: "Tag name",
  renameTagConfirm: "Rename",
  renameTagMergeHint: (tag) => `“${tag}” already exists. The two tags will be merged.`,
  tagRenamed: (tag, count) => `Renamed to “${tag}” on ${count} task${count === 1 ? "" : "s"}`,
  tagRenamedSomeSkipped: (tag, count, skipped) =>
    `Renamed to “${tag}” on ${count} task${count === 1 ? "" : "s"}. ${skipped} read-only task${skipped === 1 ? "" : "s"} kept the old tag.`,
  tagRenameInvalidMessage: "A tag may only use letters a–z and -",
  tagRenameReadOnlyMessage: "Every task with this tag is read-only, so nothing was renamed.",
  tagRenameUndone: "Tag rename undone.",
  stateAll: "All Tasks",
  newTaskMenu: workspaceLabels.list.moreCreateOptions,
  addList: "Create list",
  importTasks: "Import tasks",
  importTasksOffline: "Needs an internet connection",
  importDialogTitle: "Import tasks",
  importDestinationLegend: "Destination list",
  importNewList: "New list",
  importSubmit: "Import",
  importDone: "Done",
  importFileInvalid: "Choose an .ics file",
  importNoTasksInFile: "This file has no tasks.",
  importFileTooLarge: "This file is too large to import.",
  importFailed: "Could not import tasks",
  importOffline: "Importing tasks needs an internet connection",
  importedTasks: (count) => (count === 1 ? "Imported 1 task" : `Imported ${count} tasks`),
  importNoneImported: "No tasks imported",
  importNotImportedHeading: (count) => `Not imported (${count})`,
  importNotesHeading: "Good to know",
  importUntitledTask: "Untitled task",
  importErrorAlreadyExists: "Already in this list",
  importErrorTooComplex: "Too many repeats or reminders",
  importEventsSkipped: (count) =>
    count === 1
      ? "1 event was skipped. Import it in Calendar."
      : `${count} events were skipped. Import them in Calendar.`,
  editList: "Edit list",
  viewOnlyListBadge: workspaceLabels.sharing.viewOnly,
  shareListSectionTitle: workspaceLabels.sharing.teamAccess,
  shareListSectionHint: sharePrincipalCopy.sectionHint,
  shareListAddPlaceholder: sharePrincipalCopy.addPlaceholder,
  shareListSearchEmpty: noPeopleOrTeamsFoundCopy,
  shareListOffline: "Sharing changes require a connection.",
  shareListFailed: "Could not update sharing.",
  removeListShareTitle: workspaceLabels.sharing.removeAccessTitle,
  removeListShareConfirm: sharePrincipalCopy.removeConfirm("list"),
  removeSharedList: "Remove list",
  removeSharedListConfirmTitle: "Remove this list?",
  removeSharedListConfirmDescription:
    "It disappears from your sidebar. The owner’s list is unchanged, so it can be added again later.",
  deleteList: "Delete list",
  deleteListConfirmTitle: "Delete list?",
  deleteListConfirmDescription:
    "Tasks on this list will be permanently deleted. This cannot be undone.",
  toastListShareRemoved: "List removed",
  toastListDeleted: "List deleted",
  stateToday: "Today",
  stateUpcoming: "Upcoming",
  stateOverdue: "Overdue",
  stateAssignedToMe: "Assigned to me",
  stateNeedsAction: "Not started",
  stateInProcess: "In progress",
  stateCompleted: "Completed",
  stateCancelled: "Cancelled",
  newTask: "New task",
  listTasks: (count) => (count === 1 ? "1 task" : `${count} tasks`),
  listSelected: (count) => (count === 1 ? "1 selected" : `${count} selected`),
  refreshList: "Refresh",
  emptyDetail: "Select a task or create a new one.",
  selectTask: "Select a task",
  detailLoadFailed: "Couldn't open this task. Check your connection and open it again.",
  viewSwitchLabel: "View",
  viewList: "List",
  viewBoard: "Board",
  boardOpenTask: "Open task",
  boardExpand: "Open in side panel",
  boardCloseTask: "Close",
  boardMoreActions: "More actions",
  boardComments: (count) => (count === 1 ? "1 comment" : `${count} comments`),
  boardDone: "Done",
  fallbackViewTitle: "Tasks",
  statusNeedsAction: "Not started",
  statusInProcess: "In progress",
  statusCompleted: "Completed",
  statusCancelled: "Cancelled",
  priorityNone: "None",
  priorityHigh: "High",
  priorityMedium: "Medium",
  priorityLow: "Low",
  addTaskPriority: "Priority",
  addTaskDue: "Due date",
  dueLabel: "Due",
  dueToday: "Today",
  dueYesterday: "Yesterday",
  dueTomorrow: "Tomorrow",
  dueRelative: (when) => `Due ${when}`,
  noDue: "No due date",
  descriptionLabel: "Notes",
  remindMe: "Remind me",
  noReminders: "No reminders",
  remindersCount: (count) => (count === 1 ? "1 reminder" : `${count} reminders`),
  remindingBefore: (durations) => `Reminding ${durations} before`,
  remindingAfter: (durations) => `Reminding ${durations} after`,
  remindingAfterClause: (durations) => `${durations} after`,
  dueAllDay: "All day",
  dueTimeLabel: "Time",
  remindAtTimeOfTask: "At time of task",
  kanbanToggle: "Kanban",
  listView: "List",
  filterTasks: "Filter",
  quickAddListLabel: "List",
  quickAddNoSharedList: "No list is shared with this person",
  addTaskName: "Task name",
  addTaskNamePlaceholder: "Task name",
  addTaskDescriptionPlaceholder: "Description",
  addTaskList: "List",
  newProject: "Create list",
  projectNameLabel: "List name",
  projectColorLabel: workspaceLabels.dialog.colorField,
  projectScopeLabel: defaultOwnerScopeLabels.label,
  projectScopePersonal: defaultOwnerScopeLabels.personal,
  projectScopeGroup: defaultOwnerScopeLabels.group,
  projectScopeReadOnlyLabel: defaultOwnerScopeLabels.readOnlyLabel,
  changeListOwnerConfirmTitle: workspaceLabels.sharing.changeOwnerTitle,
  changeListOwnerConfirmToGroup: (groupName) =>
    `This list will move to ${groupName}. Tasks and existing shares stay. People who are not in that team lose access unless they have a share.`,
  changeListOwnerConfirmToPersonal:
    "This list will move to your personal lists. Tasks and existing shares stay. Other Team members lose access unless they have a share.",
  changeListOwnerConfirm: workspaceLabels.sharing.changeOwner,
  createProjectButton: workspaceLabels.dialog.create,
  saveProjectButton: workspaceLabels.dialog.save,
  toastProjectCreated: "List created",
  toastProjectRenamed: (name) => `Renamed to ${name}`,
  toastProjectSaveFailed: "Could not save list",
  addTaskStatus: "Status",
  addTaskButton: "Add task",
  editTask: workspaceLabels.dialog.edit,
  editTaskTitle: "Edit task",
  editTaskPrompt: "Task title",
  saveTaskButton: workspaceLabels.dialog.save,
  markComplete: "Mark complete",
  markIncomplete: "Mark incomplete",
  taskActions: "Task actions",
  delete: workspaceLabels.dialog.delete,
  deleteConfirmTitle: "Delete task?",
  deleteConfirmBody: "This task will be removed from your list.",
  cancel: workspaceLabels.dialog.cancel,
  toastSaved: "Saved",
  toastTaskAdded: "Task added",
  toastTaskUpdated: "Task updated",
  toastTaskMoved: (count, listName) =>
    count === 1
      ? `Moved to ${listName}. Its comments stay in the old list.`
      : `Moved ${count} tasks to ${listName}. Their comments stay in the old lists.`,
  toastCompleteUndone: "Completion undone.",
  toastTaskStatusChanged: (statusName) => `Moved to ${statusName}.`,
  toastStatusUndone: "Status change undone.",
  toastTaskReordered: "Task moved.",
  toastDeleteUndone: "Deletion undone.",
  toastMoveUndone: "Move undone.",
  toastListUpdated: workspaceLabels.list.listUpdated,
  toastListRefreshFailed: "Could not refresh tasks. Please try again.",
  createTaskTitle: "New task",
  untitledTask: "Untitled task",
  subtasksLabel: "Subtasks",
  tasksDisabledTitle: "Tasks unavailable",
  tasksDisabledMessage: "Tasks are disabled for this workspace.",
  pendingSync: workspaceLabels.sync.pending,
  quickAddPlaceholder: "Create a task…",
  quickAddLabel: "Quick add task",
  searchPlaceholder: "Search tasks...",
  emptyList: "No tasks",
  detailNotesPlaceholder: "Add notes…",
  detailAlarm: (number) => `Alarm ${number}`,
  assigneeLabel: "Assignee",
  subtasksProgress: (done, total) => `${done} of ${total} subtasks done`,
  addSubtask: "Add a subtask",
  addSubtaskWaiting: "You can add subtasks once this task is saved",
  openSubtask: (title) => `Open ${title}`,
  openParentTask: (title) => `Open parent: ${title}`,
  deleteSubtask: (title) => `Delete ${title}`,
  subtaskOf: "Subtask of",
  noParentTask: "None",
  toastSubtaskParentSet: (parentTitle) => `Now a subtask of ${parentTitle}`,
  toastSubtaskParentCleared: "No longer a subtask",
  toastSubtaskParentUndone: "Subtask change undone",
  assigneeUnassigned: "Unassigned",
  assigneePeople: (count) => `${count} people`,
  assigneeSearch: "Search people",
  assigneeLoading: "Loading people…",
  tasksLoading: "Loading tasks…",
  assigneeLoadFailed: "Couldn't load people",
  assigneeConnect: "Connect to load people",
  assigneeNoMatches: "No one found",
  assigneeReadOnly: "Can only view this list",
  assigneeNoAccess: "No longer has access",
  assigneeExternal: "Not in this workspace",
  assigneeMore: (count) => `+${count}`,
  liveTextTitleRequired: "A task needs a title",
  liveTextTooLong: "Too long to save. Shorten it to save again.",
  liveTextAccessLostTitle: "Access lost",
  liveTextAccessLost:
    "You no longer have access to this task. Your last changes were not saved here.",
  liveTextExternalWrite: {
    title: "This task was changed elsewhere",
    description: (name) =>
      `"${name}" was changed elsewhere, and you also have unsaved changes. Nothing has been overwritten.`,
    keepMine: "Keep mine",
    useOutside: "Use the other version",
  },
  selectionLabel: "Multiple selection",
  selectionTitle: (count) => (count === 1 ? "1 task selected" : `${count} tasks selected`),
  selectionComplete: "Mark complete",
  selectionMoveToList: "Move to list",
  selectionMoveDescription:
    "Choose a list for the selected tasks. Their comments stay in the lists they are in now; people in the new list start with empty threads.",
  selectionDone: workspaceLabels.dialog.done,
  moveConfirm: workspaceLabels.dialog.move,
  moveTaskTitle: "Move task?",
  moveTaskDescription: (listName, fromListName) =>
    fromListName
      ? `Move this task to “${listName}”? Comments stay in “${fromListName}”. People in “${listName}” start with an empty thread.`
      : `Move this task to “${listName}”? Its comments stay in the current list. People in “${listName}” start with an empty thread.`,
  deleteSelectedTitle: (count) => (count === 1 ? "Delete task?" : `Delete ${count} tasks?`),
  deleteSelectedBody: (count) =>
    count === 1
      ? "This task will be removed from your list."
      : "These tasks will be removed from their lists.",
  toastTasksCompleted: (count) => (count === 1 ? "Task completed" : `${count} tasks completed`),
  toastTasksReopened: (count) =>
    count === 1 ? "Marked incomplete" : `${count} tasks marked incomplete`,
  toastTasksDeleted: (count) => (count === 1 ? "Task deleted" : `${count} tasks deleted`),
  conflictTitle: workspaceLabels.sync.conflictTitle,
  conflictDescription: (title) =>
    `Your offline edits to “${title}” conflict with a newer version on the server.`,
  conflictRemaining: (count) => `${count} more task${count === 1 ? "" : "s"} to review`,
  conflictKeepMine: workspaceLabels.sync.keepMine,
  conflictUseServer: "Use server version",
  conflictDescriptionFieldMerge: (title) =>
    `Choose which values to keep for “${title}”. Unselected fields use the server version.`,
  conflictFieldLocal: "Your edits",
  conflictFieldServer: "Server version",
  conflictApplyMerge: "Apply merged changes",
  taskWriteRefused: (title, reason) =>
    ({
      gone: `“${title}” was deleted, or you no longer have access to its list. Your offline changes to it were not kept.`,
      readOnly: `You can only view the list with “${title}” now. Your offline changes to it were not saved.`,
      notSaved: `Your offline changes to “${title}” could not be saved. It shows the server version again.`,
    })[reason],
  rescueStep: (step, total) => `List ${step} of ${total}`,
  rescueListTitle: (count, listName) => {
    const list = listName ? `“${listName}”` : "a list";
    return count === 1 ? `A task from ${list}` : `${count} tasks from ${list}`;
  },
  rescueReason: (listName, reason) => {
    const list = listName ? `“${listName}”` : "This list";
    return reason === "readOnly"
      ? `You can only view ${list} now, so your offline changes could not be saved there. Choose where to keep them.`
      : `${list} was deleted or is no longer shared with you, so your offline changes could not be saved there. Choose where to keep them.`;
  },
  rescueEditsAsNew: "Edited tasks are kept as new tasks.",
  rescueDestinationLabel: "Move to",
  rescueNewList: "New list",
  rescueNewListLabel: "Name of the new list",
  rescueNewListName: (listName, reason) =>
    !listName ? "Rescued tasks" : reason === "readOnly" ? `${listName} (copy)` : listName,
  rescueMove: (count) => (count === 1 ? "Move task" : `Move ${count} tasks`),
  rescueDiscard: (count) => (count === 1 ? "Discard task" : `Discard ${count} tasks`),
  rescueLater: "Decide later",
  rescueNotice: (count, listNames) => {
    if (listNames.length > 1) {
      const tasks = count === 1 ? "1 task" : `${count} tasks`;
      return `${tasks} from ${listNames.length} lists need a new list`;
    }
    const list = listNames[0] ? `“${listNames[0]}”` : "a list";
    return count === 1
      ? `A task from ${list} needs a new list`
      : `${count} tasks from ${list} need a new list`;
  },
  rescueReview: "Review",
  noticeBarLabel: "Needs your attention",
  syncFailedNotice: "Some changes could not sync. They are saved on this device.",
  retrySync: workspaceLabels.dialog.retry,
  rescueMoved: (count, listName) =>
    count === 1 ? `Moved 1 task to “${listName}”` : `Moved ${count} tasks to “${listName}”`,
  rescueDiscarded: (count) => (count === 1 ? "Discarded 1 task" : `Discarded ${count} tasks`),
  rescueFailed: "Some tasks could not be moved. They are still waiting for a list.",
  rescueOpenElsewhere:
    "These tasks are open in another Tasks tab. Choose where to keep them there.",
};

export function mergeTasksLabels(overrides?: Partial<TasksUILabels>): TasksUILabels {
  return mergeWorkspaceLabels(defaultTasksLabels, overrides);
}
