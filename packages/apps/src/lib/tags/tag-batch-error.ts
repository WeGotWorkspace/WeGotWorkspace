/**
 * A tag batch the server applied only in part (#2402): JMAP `/set` is not atomic, so when some
 * items are rejected the others are already tagged. Carries the tags of the items that landed,
 * by path, so the caller can mark them done (Undo takes exactly those back) and cache them.
 */
export class TagBatchPartialError extends Error {
  readonly applied: ReadonlyMap<string, string[]>;
  readonly cause: unknown;

  constructor(applied: ReadonlyMap<string, string[]>, cause: unknown) {
    super(cause instanceof Error ? cause.message : "Some items could not be tagged.");
    this.name = "TagBatchPartialError";
    this.applied = applied;
    this.cause = cause;
  }
}
