<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push;

use App\Services\Calendars\CollectionKind;

/**
 * One source of push state: what can wake a browser, as one small class (Epic #2525).
 *
 * A source owns one or more push types that share one state, the gate that decides whether
 * this instance serves it, and the function that reads the state for a user. Sources are
 * listed once, in `WgwServiceProvider`; {@see JmapPushStateResolver} loops that list, and the
 * OpenAPI type list and the types table of `docs/architecture/jmap-push.md` are generated from it.
 *
 * The state must come from the same code as the pull of that type, so a state never covers
 * data the user cannot read, and a read is O(collections or roots the user can see).
 */
interface PushStateSource
{
    /** Short key, also the name of the source in `Server-Timing`. */
    public function name(): string;

    /**
     * The push types of this source, in id order. Task names follow the JMAP Tasks draft.
     *
     * @return list<string>
     */
    public function types(): array;

    /** The JMAP capability that must be enabled for this source to be served, or null. */
    public function capability(): ?string;

    /** A further gate, such as an app setting; the capability gate is checked apart. */
    public function enabled(): bool;

    /** The CalDAV kind whose accessible instances this source reads from the shared read, or null. */
    public function calDavKind(): ?CollectionKind;

    public function state(PushStateContext $context): PushState;

    /** Docs: what the state is made of (one line, shown in the types table). */
    public function stateSource(): string;

    /** Docs: what the type is and what the client does with the wake (one line). */
    public function note(): string;
}
