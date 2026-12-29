# Calendar extras over JMAP

#3228 (Epic #3216). The scheduling inbox, calendar subscriptions, working hours, availability settings, the reply mailbox and the invitee directory are JMAP types now. Their REST routes are gone. Public links stay HTTP: `calendars/availability/public-link`, the availability and calendar feeds (`…/feeds/{token}`, `calendars/{calendarId}/feed`) and the guest RSVP page (`calendar/rsvp/{token}`).

Both capabilities appear only while the Calendar app is on for the account (`CalendarsCapabilityProvider::isEnabled`). The account id is the username.

## `urn:wgw:jmap:calendar-inbox`

The caller's iTIP inbox (Sabre `schedulingobjects`): invitations and updates that reached them. External collaborators (guests) have it too: they answer invitations.

| Method | Notes |
| --- | --- |
| `CalendarSchedulingNotification/get` | The rows the REST list returned; `ids: null` up to `maxObjectsInGet` |
| `CalendarSchedulingNotification/changes` | From the last state the server handed out for this user (kept 7 days); older → `cannotCalculateChanges` |
| `CalendarSchedulingNotification/query` | Arrival order (as the REST list), `position`/`limit` in, `total` out, no filter or sort (#3134) |
| `CalendarSchedulingNotification/queryChanges` | Same snapshot as `/changes` |
| `CalendarSchedulingNotification/set` | `destroy` dismisses without a REPLY. `create` and `update` are `forbidden`: the server writes the inbox |
| `CalendarSchedulingNotification/respond` | `{ id, participationStatus: accepted\|tentative\|declined, calendarId?, recurrenceId?, scope?: this\|future }`. Sends the REPLY; returns `{ notification, newState }`. A missing or foreign id is `notFound` |

The state moves when an inbox row changes and when one of the caller's own or Team event calendars changes (a calendar someone else shares with them does not count), so an RSVP or a delivered invite rings the type. A read takes the state before the list, so an invitation that lands in between rings once more instead of hiding behind a state that already counts it.

## `urn:wgw:jmap:calendar-settings`

The caller's own settings. Not for guests (they had `wgw.not-external` on REST); a guest's request naming it is refused with `unknownCapability`.

| Method | Notes |
| --- | --- |
| `CalendarSubscription/get`, `/changes` | The caller's ICS/webcal subscriptions |
| `CalendarSubscription/set` | `create` `{ url, name?, color?, groupSlug? }` (SSRF checks, collision rules and Team-admin rule as before; refusals carry `wgw:code`). `destroy` unsubscribes. `update` is `forbidden` |
| `CalendarSubscription/refresh` | `{ ids }` (1–20): fetches the feeds now; returns `refreshed`, `notRefreshed`, `newState` |
| `WorkingHours/get`, `/changes`, `/set` | Singleton `singleton`. `/set` `update.singleton` is the old PUT body (partial; `days` replaces the list) |
| `AvailabilitySettings/get`, `/changes`, `/set` | Singleton, the old `GET\|PUT /calendars/availability` body |
| `CalendarReplyMailbox/get`, `/changes`, `/set` | Singleton `{ id, mailbox }`. `update.singleton = { mailbox: {...} }` saves (logs in first), `{ mailbox: null }` disconnects |
| `CalendarReplyMailbox/test` | Logs in to the saved mailbox; returns `{ mailbox, newState }`; no mailbox → `notFound` |
| `CalendarInvitee/get` | The directory the pickers use: one entry per person (`id` = username, `sharesTeam`, …) plus `canSubmitEmail`. No `/changes` and no push, like `TeamMember/get` |

Singletons refuse `create`, `destroy` and any other id. `WorkingHours`, `AvailabilitySettings` and `CalendarReplyMailbox` share one state: a write to one moves all three. A mailbox poll that only moves `lastCheckedAt` does not move it.

## Errors

A refusal that was an HTTP status on REST is a SetError (or method error) with the old `code` in `wgw:code` and the old text as the description:

| REST | JMAP |
| --- | --- |
| 404 | `notFound` |
| 403 | `forbidden` |
| 413 | `tooLarge` (method error: `invalidArguments`) |
| 429 | `rateLimit` with `retryAfter` (method error: `serverUnavailable`) |
| 400, 409, 422 | `invalidProperties` (with `properties` where known) |
| anything else | `serverFail` |

### Rate limit

The request is counted once on `wgw-api`, as before. Every write after the first in the same request costs one more hit, across method calls and shared with Chat's `/set`: each subscription create or destroy, each id of `/refresh`, each `/respond` and each dismissal. A spent budget refuses that write before it fetches a feed or mails an organizer: a `rateLimit` SetError (`notRefreshed` for `/refresh`), or a `serverUnavailable` method error with `retryAfter` for `/respond`. So batching never buys more fetches or mails than the same calls over REST did.

## Push

| Source | Types |
| --- | --- |
| `calendarinbox` | `CalendarSchedulingNotification` |
| `calendarsubscriptions` | `CalendarSubscription` |
| `calendarsettings` | `WorkingHours`, `AvailabilitySettings`, `CalendarReplyMailbox` |

The web app refreshes the invitations list on `CalendarSchedulingNotification` and re-reads an open settings pane on the settings types. See [docs/architecture/jmap-push.md](../../../../docs/architecture/jmap-push.md).
