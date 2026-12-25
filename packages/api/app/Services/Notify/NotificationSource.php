<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;

/**
 * Turns the references a notification row stores back into the facts its
 * reader may see (#3034): the source as it is now, read as the reader. The
 * formatters word the bell row and the push from those facts, as they did
 * from the copies rows used to keep.
 *
 * Implementations are tagged {@see self::TAG}.
 */
interface NotificationSource
{
    public const TAG = 'wgw.notification-sources';

    /**
     * The kinds this source resolves, as `domain.action`.
     *
     * @return list<string>
     */
    public function kinds(): array;

    /**
     * True when the row's facts are references this source reads. Rows
     * written before their kind stored references keep their own facts.
     *
     * @param  array<string, mixed>  $data
     */
    public function handles(array $data): bool;

    /**
     * What a row of these kinds stores from the event's facts: references and
     * facts that are not user-written (ids, usernames, enums, counts, dates),
     * never the source's words. The listener stores only these, with the
     * kind's neutral line as the title and no body.
     *
     * @param  array<string, mixed>  $facts
     * @return array<string, mixed>
     */
    public function references(array $facts): array;

    /**
     * The facts of each row for `$reader`, keyed by row id: null, or no
     * entry, when the source is gone or the reader may not see it. One call
     * per batch; it must not query per row.
     *
     * @param  list<Notification>  $rows  rows of this source's kinds, all for `$reader`
     * @return array<string, array<string, mixed>|null>
     */
    public function resolve(string $reader, array $rows): array;
}
