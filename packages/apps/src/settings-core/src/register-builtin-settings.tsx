import type { ComponentType } from "react";
import {
  Bot,
  Bug,
  CalendarDays,
  CheckCircle2,
  Contact,
  FileText,
  HardDrive,
  Info,
  KeyRound,
  Mail,
  Palette,
  StickyNote,
  User,
  Users,
  Video,
} from "lucide-react";
import { settingsLazyPane, type SettingsLazyPane } from "@/settings-core/src/settings-lazy-load";
import { settingsDiagnosticsLabels } from "@/settings-core/src/settings-diagnostics-labels";
import { docsPageSetupLabels } from "@/lib/docs-page-setup-labels";
import { incomingEmailLabels } from "@/settings-core/src/settings-incoming-email-labels";
import { projectsLabels } from "@/projects-ui/src/projects-labels";
import { appPasswordLabels } from "@/settings-core/src/settings-app-passwords-labels";
import { DEFAULT_COLLECTION_APP_META } from "@/lib/default-collection-prefs";
import {
  markBuiltinSettingsRegistered,
  registerPanel,
  registerSlice,
} from "@/settings-core/src/settings-registry";

/**
 * Server-backed Calendar cards: a chunk that fails to load leaves the card out instead of
 * replacing the page.
 */
function lazyCard(load: () => Promise<ComponentType>): SettingsLazyPane<object> {
  return settingsLazyPane(load, () => null);
}

/**
 * Every pane loads with its panel, not with the app shell (#3272, bundle-size budget):
 * the panes carry the Settings forms, zod and react-hook-form. `SettingsPanelHost` holds
 * the Suspense boundary and preloads a panel's slices together (each slice's `preload`).
 */
const SettingsAboutPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-about-pane").then((m) => m.SettingsAboutPane),
);
const SettingsAppearancePane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-appearance-pane").then((m) => m.SettingsAppearancePane),
);
const SettingsAssistantsPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-assistants-pane").then((m) => m.SettingsAssistantsPane),
);
const SettingsCalendarPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-calendar-pane").then((m) => m.SettingsCalendarPane),
);
const SettingsCalendarReplyFolderSection = settingsLazyPane(() =>
  import("@/settings-core/src/settings-calendar-reply-folder-section").then(
    (m) => m.SettingsCalendarReplyFolderSection,
  ),
);
const SettingsCalendarWorkingHoursSection = lazyCard(() =>
  import("@/settings-core/src/settings-calendar-working-hours-section").then(
    (m) => m.SettingsCalendarWorkingHoursSection as ComponentType,
  ),
);
const SettingsCalendarAvailabilitySection = lazyCard(() =>
  import("@/settings-core/src/settings-calendar-availability-section").then(
    (m) => m.SettingsCalendarAvailabilitySection as ComponentType,
  ),
);
const SettingsDiagnosticsPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-diagnostics-pane").then((m) => m.SettingsDiagnosticsPane),
);
const SettingsDocsPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-docs-pane").then((m) => m.SettingsDocsPane),
);
const defaultCollectionPanes = () => import("@/settings-core/src/settings-default-collection-pane");
const SettingsContactsPane = settingsLazyPane(() =>
  defaultCollectionPanes().then((m) => m.SettingsContactsPane),
);
const SettingsNotesPane = settingsLazyPane(() =>
  defaultCollectionPanes().then((m) => m.SettingsNotesPane),
);
const SettingsNotesTypographyPane = settingsLazyPane(() =>
  defaultCollectionPanes().then((m) => m.SettingsNotesTypographyPane),
);
const SettingsTasksPane = settingsLazyPane(() =>
  defaultCollectionPanes().then((m) => m.SettingsTasksPane),
);
const SettingsTasksNewTaskPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-tasks-new-task-pane").then(
    (m) => m.SettingsTasksNewTaskPane,
  ),
);
const SettingsIncomingEmailPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-incoming-email-pane").then(
    (m) => m.SettingsIncomingEmailPane,
  ),
);
const SettingsMailAccountPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-mail-account-pane").then((m) => m.SettingsMailAccountPane),
);
/** Mail's device preferences and image senders, under the mailboxes. */
const SettingsMailPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-mail-pane").then((m) => m.SettingsMailPane),
);
const SettingsMeetPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-meet-pane").then((m) => m.SettingsMeetPane),
);
const SettingsMembershipsPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-memberships-pane").then((m) => m.SettingsMembershipsPane),
);
const SettingsOfflinePane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-offline-pane").then((m) => m.SettingsOfflinePane),
);
const SettingsProfilePane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-profile-pane").then((m) => m.SettingsProfilePane),
);
const SettingsSecurityPane = settingsLazyPane(() =>
  import("@/settings-core/src/settings-security-pane").then((m) => m.SettingsSecurityPane),
);

/** Idempotent. Call from the SPA shell and from story-scope — not a side-effect import. */
export function registerBuiltinSettings(): void {
  if (!markBuiltinSettingsRegistered()) return;

  registerPanel({
    id: "profile",
    label: "Profile",
    description: "Your account details",
    icon: <User className="size-3.5" />,
    group: "account",
    needsSettingsApi: true,
  });
  registerPanel({
    id: "memberships",
    label: "Teams & Projects",
    description: projectsLabels.panelDescription,
    icon: <Users className="size-3.5" />,
    group: "account",
    needsSettingsApi: true,
  });
  registerPanel({
    id: "security",
    label: appPasswordLabels.panel,
    description: appPasswordLabels.panelDescription,
    icon: <KeyRound className="size-3.5" />,
    group: "account",
  });
  registerPanel({
    id: "offline",
    label: "Offline",
    description:
      "Whether this device is yours or shared, and how large a Drive file may be to be saved here.",
    icon: <HardDrive className="size-3.5" />,
    group: "device",
  });
  registerPanel({
    id: "appearance",
    label: "Appearance",
    description: "Light or dark theme on this device",
    icon: <Palette className="size-3.5" />,
    group: "device",
  });
  registerPanel({
    id: "assistants",
    label: "AI assistants",
    description: "Assistants that can act as you",
    icon: <Bot className="size-3.5" />,
    group: "connections",
    reachable: (ctx) => ctx.mcpEnabled === true,
    needsSettingsApi: true,
  });
  registerPanel({
    id: "incoming-email",
    label: incomingEmailLabels.panel,
    description: incomingEmailLabels.panelDescription,
    icon: <Mail className="size-3.5" />,
    group: "connections",
  });
  registerPanel({
    id: "calendar",
    label: "Calendar",
    description: "Default calendar, timezone, first day of week, working hours, and availability",
    icon: <CalendarDays className="size-3.5" />,
    group: "apps",
    appId: "calendar",
  });
  registerPanel({
    id: "tasks",
    label: DEFAULT_COLLECTION_APP_META.tasks.label,
    description: DEFAULT_COLLECTION_APP_META.tasks.description,
    icon: <CheckCircle2 className="size-3.5" />,
    group: "apps",
    appId: "tasks",
  });
  registerPanel({
    id: "contacts",
    label: DEFAULT_COLLECTION_APP_META.contacts.label,
    description: DEFAULT_COLLECTION_APP_META.contacts.description,
    icon: <Contact className="size-3.5" />,
    group: "apps",
    appId: "contacts",
  });
  registerPanel({
    id: "notes",
    label: DEFAULT_COLLECTION_APP_META.notes.label,
    description: DEFAULT_COLLECTION_APP_META.notes.description,
    icon: <StickyNote className="size-3.5" />,
    group: "apps",
    appId: "notes",
  });
  registerPanel({
    id: "docs",
    label: "Docs",
    description: docsPageSetupLabels.settingsDescription,
    icon: <FileText className="size-3.5" />,
    group: "apps",
    appId: "docs",
  });
  registerPanel({
    id: "mail",
    label: "Mail",
    description: "Your mailbox and the mailboxes of the Teams you manage",
    icon: <Mail className="size-3.5" />,
    group: "apps",
    appId: "mail",
    needsSettingsApi: true,
  });
  registerPanel({
    id: "meet",
    label: "Meet",
    description: "Low data mode on this device",
    icon: <Video className="size-3.5" />,
    group: "apps",
    appId: "meet",
  });
  registerPanel({
    id: "diagnostics",
    label: settingsDiagnosticsLabels.panel,
    description: settingsDiagnosticsLabels.panelDescription,
    icon: <Bug className="size-3.5" />,
    group: "device",
  });
  registerPanel({
    id: "about",
    label: "License",
    description: "License and source code",
    icon: <Info className="size-3.5" />,
    group: "about",
  });

  registerSlice({
    preload: SettingsProfilePane.preload,
    id: "profile",
    forCollaborators: true,
    panelIds: ["profile"],
    render: (props) => <SettingsProfilePane profile={props.profile} />,
  });
  registerSlice({
    preload: SettingsMembershipsPane.preload,
    id: "memberships",
    forCollaborators: true,
    panelIds: ["memberships"],
    render: (props) => (
      <SettingsMembershipsPane
        groups={props.memberships}
        currentUsername={props.profile.username}
      />
    ),
  });
  registerSlice({
    preload: SettingsSecurityPane.preload,
    id: "security-app-passwords",
    panelIds: ["security"],
    render: () => <SettingsSecurityPane />,
  });
  registerSlice({
    preload: SettingsOfflinePane.preload,
    id: "offline",
    panelIds: ["offline"],
    render: () => <SettingsOfflinePane />,
  });
  registerSlice({
    preload: SettingsIncomingEmailPane.preload,
    id: "incoming-email",
    panelIds: ["incoming-email"],
    render: () => <SettingsIncomingEmailPane />,
  });
  registerSlice({
    preload: SettingsAppearancePane.preload,
    id: "appearance",
    forCollaborators: true,
    panelIds: ["appearance"],
    render: () => <SettingsAppearancePane />,
  });
  registerSlice({
    preload: SettingsAssistantsPane.preload,
    id: "assistants",
    panelIds: ["assistants"],
    render: (props) => <SettingsAssistantsPane assistants={props.assistants} />,
  });
  registerSlice({
    preload: SettingsCalendarPane.preload,
    id: "calendar-display",
    forCollaborators: true,
    panelIds: ["calendar"],
    render: () => <SettingsCalendarPane />,
  });
  registerSlice({
    preload: SettingsCalendarWorkingHoursSection.preload,
    id: "calendar-working-hours",
    panelIds: ["calendar"],
    render: () => <SettingsCalendarWorkingHoursSection />,
  });
  registerSlice({
    preload: SettingsCalendarReplyFolderSection.preload,
    id: "calendar-reply-folder",
    panelIds: ["calendar"],
    render: () => <SettingsCalendarReplyFolderSection />,
  });
  registerSlice({
    preload: SettingsCalendarAvailabilitySection.preload,
    id: "calendar-availability",
    panelIds: ["calendar"],
    render: () => <SettingsCalendarAvailabilitySection />,
  });
  registerSlice({
    preload: SettingsTasksPane.preload,
    id: "tasks-default-collection",
    forCollaborators: true,
    panelIds: ["tasks"],
    render: () => <SettingsTasksPane />,
  });
  registerSlice({
    preload: SettingsTasksNewTaskPane.preload,
    id: "tasks-new-task-defaults",
    forCollaborators: true,
    panelIds: ["tasks"],
    render: () => <SettingsTasksNewTaskPane />,
  });
  registerSlice({
    preload: SettingsContactsPane.preload,
    id: "contacts-default-collection",
    panelIds: ["contacts"],
    render: () => <SettingsContactsPane />,
  });
  registerSlice({
    preload: SettingsNotesPane.preload,
    id: "notes-default-collection",
    forCollaborators: true,
    panelIds: ["notes"],
    render: () => <SettingsNotesPane />,
  });
  registerSlice({
    preload: SettingsNotesTypographyPane.preload,
    id: "notes-typography",
    forCollaborators: true,
    panelIds: ["notes"],
    render: () => <SettingsNotesTypographyPane />,
  });
  registerSlice({
    preload: SettingsDocsPane.preload,
    id: "docs-page-setup",
    forCollaborators: true,
    panelIds: ["docs"],
    render: () => <SettingsDocsPane />,
  });
  registerSlice({
    preload: SettingsMailAccountPane.preload,
    id: "mail-accounts",
    panelIds: ["mail"],
    render: (props) => (
      <SettingsMailAccountPane
        groups={props.memberships}
        user={{
          displayName: props.profile.displayNameForm.getValues("displayName"),
          email: props.profile.email,
          username: props.profile.username,
        }}
      />
    ),
  });
  registerSlice({
    preload: SettingsMailPane.preload,
    id: "mail-device",
    panelIds: ["mail"],
    render: () => <SettingsMailPane continued />,
  });
  registerSlice({
    preload: SettingsMeetPane.preload,
    id: "meet-device",
    forCollaborators: true,
    panelIds: ["meet"],
    render: () => <SettingsMeetPane />,
  });
  registerSlice({
    preload: SettingsDiagnosticsPane.preload,
    id: "diagnostics",
    panelIds: ["diagnostics"],
    render: () => <SettingsDiagnosticsPane />,
  });
  registerSlice({
    preload: SettingsAboutPane.preload,
    id: "about",
    panelIds: ["about"],
    render: () => <SettingsAboutPane />,
  });
}
