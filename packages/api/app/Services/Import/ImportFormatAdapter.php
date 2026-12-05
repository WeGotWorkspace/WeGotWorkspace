<?php

declare(strict_types=1);

namespace App\Services\Import;

use App\Exceptions\ApiHttpException;

/**
 * One import format (#2388): how a file of that kind is cut into items, and how
 * one item is written. The job store, the step budget and the cursor commit are
 * format-agnostic; a format only answers these questions.
 *
 * A later adapter (ICS events and tasks, an Apple Contacts archive) plugs in by
 * implementing this interface and registering in {@see ImportAdapterRegistry}:
 * its items are byte ranges of the uploaded blob, and `import()` receives the
 * text of one item (vCard or iCalendar text) and writes it.
 */
interface ImportFormatAdapter
{
    /** The `kind` value of Import/set, e.g. `vcard`. */
    public function kind(): string;

    /**
     * Largest item the adapter writes. A longer item is counted as too large
     * without being read, so one step never holds more than this per item.
     */
    public function maxItemBytes(): int;

    /**
     * The principal may write to the target collection (called by Import/set
     * and again by every Import/step).
     *
     * @throws ApiHttpException 404 when the target is not visible, 403 when it is read-only
     */
    public function assertWritable(string $username, string $targetId): void;

    /**
     * Cuts the blob into importable items as one forward pass; the stream is
     * never loaded whole. Yields the byte range of each item in order.
     *
     * @param  resource  $stream
     * @return \Generator<int, ImportItemRange>
     */
    public function scan($stream): \Generator;

    /**
     * Writes one item. Never throws for a bad item: it answers the outcome.
     * Called inside the transaction that also advances the cursor, so a write
     * that throws is rolled back with it.
     */
    public function import(string $username, string $targetId, string $itemText): ImportOutcome;
}
