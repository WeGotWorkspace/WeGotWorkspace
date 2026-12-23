/**
 * A Mail call that did not go through (#401): the JMAP error or set-error `type` (`notFound`,
 * `forbiddenToSend`, `serverFail`, `offline`, …). In the outbox it reads as a passing failure
 * (status 503), so the row is tried again; refusals for good never throw there.
 */
export class MailError extends Error {
  readonly type: string;
  readonly status = 503;

  constructor(type: string, description?: string) {
    super(description ? `${type}: ${description}` : type);
    this.type = type;
  }
}
