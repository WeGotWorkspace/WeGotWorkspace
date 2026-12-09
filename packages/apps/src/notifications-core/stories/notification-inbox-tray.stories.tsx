import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { NotificationInboxTray } from "@/notifications-core/src/notification-inbox-tray";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

/**
 * Unread-only fixtures (matches production tray: GET ?unread=1).
 * Raw `data` facts — tray formats via formatNotificationCopy.
 */
const UNREAD_ITEMS: NotificationInboxItem[] = [
  {
    id: "1",
    domain: "chat",
    action: "message_posted",
    title: "New chat message",
    body: null,
    data: {
      actor: "Marcel",
      channelKind: "channel",
      channelName: "administrators",
      snippet: "@wouter can you join the STAK call at 15:00?",
      isDm: false,
    },
    navigate: "/meet/channels/administrators",
    tag: "chat.message:1",
    readAt: null,
    createdAt: minutesAgo(4),
  },
  {
    id: "2",
    domain: "calendar",
    action: "invite",
    title: "Calendar invitation",
    body: null,
    data: {
      actor: "Nathalie",
      summary: "Zaterdag Open",
      start: "2026-09-19T09:00:00Z",
      end: "2026-09-19T12:00:00Z",
      location: "Dorpsstraat",
    },
    navigate: "/calendar",
    tag: "calendar.invite:zaterdag-open",
    readAt: null,
    createdAt: minutesAgo(12),
  },
  {
    id: "3",
    domain: "calendar",
    action: "alert_due",
    title: "Calendar reminder",
    body: null,
    data: {
      summary: "Zaterdag Open",
      start: "2026-09-19T09:00:00Z",
      end: "2026-09-19T12:00:00Z",
      location: "Dorpsstraat",
    },
    navigate: "/calendar",
    tag: "calendar.alert_due:3",
    readAt: null,
    createdAt: minutesAgo(22),
  },
  {
    id: "4",
    domain: "docs",
    action: "shared",
    title: "A document was shared with you",
    body: null,
    data: {
      actor: "Matthijs",
      path: "/users/matthijs/Agenda Anne & Co.md",
      fileName: "Agenda Anne & Co.md",
    },
    navigate: "/docs",
    tag: "docs.shared:4",
    readAt: null,
    createdAt: minutesAgo(60),
  },
  {
    id: "5",
    domain: "tasks",
    action: "alert_due",
    title: "Task reminder",
    body: null,
    data: {
      summary: "Invoice STAK Q3",
      start: "2026-09-19T17:00:00Z",
      end: "2026-09-19T17:00:00Z",
    },
    navigate: "/tasks",
    tag: "tasks.alert_due:5",
    readAt: null,
    createdAt: minutesAgo(90),
  },
];

const meta = {
  title: "Features/Workspace/Components/NotificationInboxTray",
  component: NotificationInboxTray,
  tags: ["vitest-ci"],
  args: {
    onOpenItem: fn(),
    onMarkAllRead: fn(),
    onToggleSoundMute: fn(),
    soundMuted: false,
  },
} satisfies Meta<typeof NotificationInboxTray>;

export default meta;
type Story = StoryObj<typeof NotificationInboxTray>;

export const Unread: Story = {
  args: {
    items: UNREAD_ITEMS,
    unreadCount: UNREAD_ITEMS.length,
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Notifications (5 unread)" }));
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.getByRole("heading", { name: "Notifications (5)" })).toBeInTheDocument();
    await expect(body.getByRole("button", { name: "Mute notification sound" })).toBeInTheDocument();
    await expect(body.getByRole("button", { name: "Mark all as read" })).toBeInTheDocument();
    // App shows as the icon badge (or the icon itself for reminders), not a text label.
    const apps = Array.from(
      canvasElement.ownerDocument.querySelectorAll<HTMLElement>(".notification-inbox-tray__row"),
    ).map((row) => row.dataset.app);
    await expect(apps).toEqual(["meet", "calendar", "calendar", "docs", "tasks"]);
    await expect(body.getByText("Esc to dismiss")).toBeInTheDocument();
    await expect(
      body.getByText((_, el) =>
        Boolean(
          el?.classList.contains("notification-item__title") &&
          (el.textContent ?? "").replace(/\s+/g, " ").includes("Marcel in #administrators"),
        ),
      ),
    ).toBeInTheDocument();
    const marcelActor = body.getByText((_, el) =>
      Boolean(
        el?.classList.contains("notification-item__actor") && el.textContent?.trim() === "Marcel",
      ),
    );
    await expect(marcelActor.tagName).toBe("STRONG");
    await expect(
      body.getByText((_, el) =>
        Boolean(
          el?.classList.contains("notification-item__title") &&
          (el.textContent ?? "")
            .replace(/\s+/g, " ")
            .includes("Nathalie invited you to Zaterdag Open"),
        ),
      ),
    ).toBeInTheDocument();
    await expect(body.getAllByText("Zaterdag Open").length).toBeGreaterThanOrEqual(1);
    // Times read in the viewer's own zone, so the expected text follows the machine's zone.
    const at = (iso: string) => {
      const d = new Date(iso);
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
          weekday: "short",
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
          .formatToParts(d)
          .map((p) => [p.type, p.value]),
      );
      return {
        day: `${parts.weekday} ${parts.day} ${parts.month}`,
        clock: `${parts.hour}:${parts.minute}`,
      };
    };
    const from = at("2026-09-19T09:00:00Z");
    const to = at("2026-09-19T12:00:00Z");
    await expect(
      body.getAllByText(`${from.day} · ${from.clock} · 3 h · Dorpsstraat`).length,
    ).toBeGreaterThanOrEqual(1);
    await expect(
      body.getAllByText(`${from.day} · ${from.clock} – ${to.clock}`).length,
    ).toBeGreaterThanOrEqual(1);
    await expect(
      body.getByText((_, el) =>
        Boolean(
          el?.classList.contains("notification-item__title") &&
          (el.textContent ?? "")
            .replace(/\s+/g, " ")
            .includes("Matthijs shared Agenda Anne & Co.md"),
        ),
      ),
    ).toBeInTheDocument();
    await expect(body.getByText("Invoice STAK Q3")).toBeInTheDocument();
    await expect(body.queryByText("Andrea messaged you")).not.toBeInTheDocument();
    await userEvent.click(body.getByRole("button", { name: "Mute notification sound" }));
    await expect(args.onToggleSoundMute).toHaveBeenCalled();
    await userEvent.click(body.getByRole("button", { name: "Mark all as read" }));
    await expect(args.onMarkAllRead).toHaveBeenCalled();
  },
};

export const Empty: Story = {
  args: {
    items: [],
    unreadCount: 0,
    onOpenItem: () => undefined,
    onMarkAllRead: () => undefined,
  },
};

export const SoundMuted: Story = {
  args: {
    items: UNREAD_ITEMS,
    unreadCount: UNREAD_ITEMS.length,
    soundMuted: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const bell = canvas.getByRole("button", { name: "Notifications (5 unread), sound muted" });
    await expect(bell).toHaveAttribute("data-muted");
    await expect(bell.querySelector(".lucide-bell-off")).not.toBeNull();
    await userEvent.click(bell);
    const body = within(canvasElement.ownerDocument.body);
    await expect(
      body.getByRole("button", { name: "Unmute notification sound" }),
    ).toBeInTheDocument();
  },
};

export const EnableAlerts: Story = {
  args: {
    items: UNREAD_ITEMS,
    unreadCount: UNREAD_ITEMS.length,
    onEnablePush: () => undefined,
    pushEnabled: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Notifications (5 unread)" }));
    const body = within(canvasElement.ownerDocument.body);
    await expect(body.getByRole("button", { name: "Enable alerts" })).toBeInTheDocument();
    await expect(body.getByRole("button", { name: "Mute notification sound" })).toBeInTheDocument();
    await expect(body.getByRole("button", { name: "Mark all as read" })).toBeInTheDocument();
  },
};

/**
 * Inside an app the header offers a scope: every app's notifications, or only this
 * app's. The bell counts the picked scope, and each unread row can be marked read
 * on its own.
 */
export const CurrentAppScope: Story = {
  args: {
    items: UNREAD_ITEMS,
    unreadCount: UNREAD_ITEMS.length,
    currentAppId: "calendar",
    onMarkReadWhere: fn(),
  },
  play: async ({ args, canvasElement }) => {
    const doc = canvasElement.ownerDocument;
    const canvas = within(canvasElement);
    const body = within(doc.body);
    const rows = () =>
      Array.from(doc.querySelectorAll<HTMLElement>(".notification-inbox-tray__row"));
    await userEvent.click(canvas.getByRole("button", { name: /^Notifications \(/ }));
    // Start from every app, whatever an earlier story picked.
    await userEvent.click(body.getByRole("button", { name: /^Showing .* change$/ }));
    await userEvent.click(await body.findByRole("menuitem", { name: /All apps/ }));
    await expect(rows()).toHaveLength(5);
    await expect(canvas.getByRole("button", { name: "Notifications (5 unread)" })).toBeVisible();

    await userEvent.click(
      body.getByRole("button", { name: "Showing notifications from all apps, change" }),
    );
    await userEvent.click(await body.findByRole("menuitem", { name: /Current app/ }));
    await expect(rows().map((row) => row.dataset.app)).toEqual(["calendar", "calendar"]);
    await expect(
      canvas.getByRole("button", { name: "Notifications (2 unread in Calendar)" }),
    ).toBeVisible();

    const [markFirst] = body.getAllByRole("button", { name: "Mark as read" });
    await userEvent.click(markFirst!);
    await expect(args.onMarkReadWhere).toHaveBeenCalledTimes(1);

    // Leave the shared setting as other stories expect it.
    await userEvent.click(
      body.getByRole("button", { name: "Showing Calendar notifications, change" }),
    );
    await userEvent.click(await body.findByRole("menuitem", { name: /All apps/ }));
  },
};

/** Unread and read rows together — read rows drop the dot and wash. */
export const MixedReadState: Story = {
  args: {
    items: UNREAD_ITEMS.map((item, index) =>
      index >= 2 ? { ...item, readAt: minutesAgo(1) } : item,
    ),
    unreadCount: 2,
  },
};
