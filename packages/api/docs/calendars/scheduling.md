# Calendar scheduling (iTIP)

Same-instance meeting invites use Sabre’s `ITip\Broker` and CalDAV Scheduling (RFC 6638). Event writes from JMAP `CalendarEvent/set` and CalDAV PUT share that path: a REQUEST (or CANCEL) lands in the attendee’s `schedulingobjects` inbox and a tentative VEVENT is copied to their default calendar.

## Which object a message changes

UID lookups for scheduling never search a read-only shared calendar. Delivery to an attendee and the attendee's inbox copy only use calendars the attendee owns (own calendars first, then group calendars). The organizer's event, for a REPLY or a guest RSVP link, is looked up in the organizer's own calendars, then group calendars, then calendars shared to the organizer with write access. A REQUEST or CANCEL updates the attendee's copy only when its ORGANIZER is the sender. A REPLY updates the organizer's own event only for an attendee already on it. When the attendee already owns an object with that UID that does not qualify, the message is not delivered to that attendee and the object stays unchanged (CalDAV: schedule status `3.8`). The skip is not temporary: it lasts until the attendee removes or changes the blocking object, and until then every later REQUEST or CANCEL from that organizer for the UID is skipped for that attendee too (for example after the attendee imported the same event without an ORGANIZER). Each skip logs a `calendar.scheduling_delivery_skipped` warning with the UID, the recipient principal and the method (no event content), so a missing update can be traced on the server. An object with the same UID in a calendar shared to the attendee never blocks delivery; the attendee gets a separate copy in a calendar they own. The inbox RSVP answers the attendee's own copy; a guest RSVP link answers the organizer's own event.

## Inbox over JMAP

The inbox is the `CalendarSchedulingNotification` type of `urn:wgw:jmap:calendar-inbox` (#3228, [jmap-calendar-extras.md](jmap-calendar-extras.md)): `/get`, `/query` (paged), `/changes`, `/queryChanges`, `/set` (destroy dismisses without a REPLY) and `/respond` (`accepted` / `tentative` / `declined`, sends the REPLY). Own inbox only; it omits events that have entirely ended (one-off DTEND/DTSTART before now, or recurring series with no remaining instances).

Another user’s notification id is `notFound`. Local delivery never emails instance users.

## External attendees (iMIP)

Mailto addresses that do not match a local principal are sent through `MailDeliveryService` as multipart iMIP (`text/calendar; method=REQUEST|REPLY|CANCEL`). Each REQUEST includes a public RSVP URL. REPLY is a status notification (no new token). When `canSubmit` is false, the participant is still stored and no mail is sent.

Both write paths send through `CalendarImipService`, so the same rules apply: the external-invites setting, the per-event attendee cap, the hourly and daily caps of the signed-in user, and the mail transport. The web app (JMAP) calls it from `CalendarSchedulingService`. A native CalDAV client's write reaches it through `CalendarImipDeliveryPlugin`, which runs on Sabre's `schedule` event after local delivery and, only for a recipient with no local principal, hands the message to `CalendarDavImipDelivery` (also the entry point for other DAV-side callers). On CalDAV the attendee's schedule status is `1.1` when the mail went out. When it is skipped (setting off, a cap, no transport) the status stays what Sabre set (`3.7`, no principal found).

SEQUENCE follows the iTIP Broker `significantChange` flag (RFC 5546). Description/color edits and attendee PARTSTAT-only writes do not bump SEQUENCE or send a new REQUEST. Significant updates revoke outstanding RSVP tokens before issuing a replacement. Tokens are stored as SHA-256 hashes; the public RSVP routes are rate-limited.

| Method | Path | Access |
|--------|------|--------|
| GET | `/calendar/rsvp/{token}` | Guest |
| POST | `/calendar/rsvp/{token}` | Guest — `{ participationStatus }` |

The invitee directory (colleagues, admins: every user, each with `sharesTeam`, plus `canSubmitEmail`) is `CalendarInvitee/get` of `urn:wgw:jmap:calendar-settings`.

Expired or unknown RSVP tokens are **404**. Duplicate POSTs with the same PARTSTAT are idempotent. Significant updates and CANCEL invalidate outstanding tokens.

## Tasks inbox URI

Sabre `CalendarHome::getChild('inbox')` is always the schedule-inbox. The Tasks VTODO collection is `tasks-inbox` (`role: inbox` on REST).
