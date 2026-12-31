/**
 * Invite was cancelled or deleted before the queued RSVP could land. Its own module, so the
 * offline outbox can tell a gone invitation without loading the scheduling JMAP client into
 * the entry chunk.
 */
export class CalendarSchedulingGoneError extends Error {
  readonly notificationId: string;

  constructor(notificationId: string, message = "This invitation was cancelled") {
    super(message);
    this.name = "CalendarSchedulingGoneError";
    this.notificationId = notificationId;
  }
}
