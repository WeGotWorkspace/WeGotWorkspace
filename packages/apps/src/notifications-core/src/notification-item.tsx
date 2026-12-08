import { MeetChannelKindIcon } from "@/projects-ui/src/meet-channel-kind-icon";
import type { MeetChannel } from "@/lib/models/meet-types";
import {
  chatNotificationChannel,
  isChatDirectMessage,
} from "@/notifications-core/src/chat-notification-channel";
import { WorkspaceAppIcon } from "@/lib/workspace-app-icon";
import type { WorkspaceAppId } from "@/lib/workspace-app-icons";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import {
  formatNotificationCopy,
  notificationCopyObject,
} from "@/notifications-core/src/format-notification-copy";
import {
  notificationInboxAppId,
  notificationInboxDomainLabel,
} from "@/notifications-core/src/notification-inbox-row-meta";
import { UserAvatar, avatarColorForUserId } from "@/user-avatar/src/user-avatar";
import "@/notifications-core/src/notification-item.css";

function actorKey(item: NotificationInboxItem, actor: string): string {
  const username = item.data?.actorUsername;
  return typeof username === "string" && username.trim() !== "" ? username : actor;
}

/**
 * Who + where: the actor's avatar with the app icon as a corner badge.
 * An item without an actor (a reminder) shows the app icon on its own.
 */
function NotificationItemMark({
  appId,
  domain,
  actor,
  actorKey: key,
  channel,
  isDirectMessage = false,
}: {
  appId: WorkspaceAppId;
  domain: string;
  actor: string | null;
  actorKey: string;
  /** A chat's channel: its Meet sidebar mark is the badge, in place of the generic Meet icon. */
  channel?: MeetChannel | null;
  /** A DM: the sender's avatar already is the conversation, so no badge. */
  isDirectMessage?: boolean;
}) {
  if (actor == null) {
    return (
      <span className="notification-item__mark" title={domain} aria-hidden>
        <WorkspaceAppIcon appId={appId} className="notification-item__app-icon" />
      </span>
    );
  }
  return (
    <span className="notification-item__mark" title={domain} aria-hidden>
      <UserAvatar
        displayName={actor}
        compact
        size="xl"
        color={avatarColorForUserId(key)}
        className="notification-item__avatar"
      />
      {appId === "meet" && isDirectMessage ? null : channel ? (
        <span className="notification-item__app-badge notification-item__app-badge--channel">
          <MeetChannelKindIcon channel={channel} className="notification-item__channel-icon" />
        </span>
      ) : (
        <span className="notification-item__app-badge">
          <WorkspaceAppIcon appId={appId} className="notification-item__app-badge-icon" />
        </span>
      )}
    </span>
  );
}

/** The verb dims; the object it names ("Stand-up design", "#research") keeps full ink. */
function TitleRest({ rest, object }: { rest: string; object: string }) {
  const at = object ? rest.lastIndexOf(object) : -1;
  if (at < 0) return <span className="notification-item__rest">{rest}</span>;
  return (
    <>
      <span className="notification-item__rest">{rest.slice(0, at)}</span>
      <span className="notification-item__object">{object}</span>
      <span className="notification-item__rest">{rest.slice(at + object.length)}</span>
    </>
  );
}

/** A mention's quote: the @handles in the suite's blue. */
function MentionedBody({ text }: { text: string }) {
  return (
    <>
      {text.split(/(@[\w.-]+)/g).map((part, index) =>
        part.startsWith("@") ? (
          <span key={index} className="notification-item__handle">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/**
 * Types whose object is the content itself, not a place: a task's name reads better as the
 * body under "Member assigned you" than as the tail of a title that wraps. Files, channels,
 * events and lists stay in the title line.
 */
const OBJECT_IS_BODY = new Set(["tasks.assigned", "tasks.status_changed"]);

export type NotificationItemContentProps = {
  item: NotificationInboxItem;
  /** Read out before the title (the tray's "Unread."). */
  srPrefix?: string;
};

/**
 * One notification, the same wherever it shows: the mark (actor avatar + app
 * badge), the title with the actor in bold, and a two-line body. The inbox tray
 * row and the toast both render this; each adds only its own frame and controls
 * (the tray's unread dot, time and "Mark as read"; the toast's frosted surface).
 */
export function NotificationItemContent({ item, srPrefix }: NotificationItemContentProps) {
  const appId = notificationInboxAppId(item);
  const domain = notificationInboxDomainLabel(appId);
  const copy = formatNotificationCopy(item);
  const { title, titleActor, body: copyBody } = copy;
  const hasActor = titleActor != null && copy.titleRest != null;
  const object = notificationCopyObject(item);
  const objectIsBody =
    hasActor && object !== "" && OBJECT_IS_BODY.has(`${item.domain}.${item.action}`);
  // The object leaves the title and leads the body; a body the copy already had follows it.
  const titleRest =
    objectIsBody && copy.titleRest != null
      ? copy.titleRest.replace(object, "").trimEnd()
      : copy.titleRest;
  const body = objectIsBody ? object : copyBody;

  return (
    <>
      <NotificationItemMark
        appId={appId}
        domain={domain}
        actor={hasActor ? titleActor : null}
        actorKey={hasActor ? actorKey(item, titleActor) : ""}
        channel={chatNotificationChannel(item)}
        isDirectMessage={isChatDirectMessage(item)}
      />
      <span className="notification-item__main" data-has-body={body ? "" : undefined}>
        <span
          className={
            hasActor
              ? "notification-item__title"
              : "notification-item__title notification-item__title--plain"
          }
        >
          {srPrefix ? <span className="sr-only">{srPrefix} </span> : null}
          {hasActor ? (
            <>
              {/* A text space, so an accessible name does not run the two together. */}
              <strong className="notification-item__actor">{titleActor}</strong>{" "}
              <TitleRest rest={(titleRest ?? "").trimStart()} object={objectIsBody ? "" : object} />
            </>
          ) : (
            title
          )}
          <span className="sr-only">, {domain}</span>
        </span>
        {body ? (
          <span
            className="notification-item__body"
            data-quote={item.action === "mentioned" ? "" : undefined}
          >
            {item.action === "mentioned" ? <MentionedBody text={body} /> : body}
          </span>
        ) : null}
      </span>
    </>
  );
}
