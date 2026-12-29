<?php

declare(strict_types=1);

namespace App\Dav\Storage;

/**
 * How calendar, card and scheduling data is kept in its column (#3037).
 *
 * Every read and write of `calendarobjects.calendardata`, `cards.carddata`
 * and `schedulingobjects.calendardata` goes through this: the DavPayload
 * Eloquent cast, WgwCalPdo and WgwCardBackend. Etags, sizes and the
 * denormalized columns are computed from the plain data, so a codec that
 * changes the stored form changes nothing a client sees.
 */
interface DavPayloadCodec
{
    /** The form to store for this iCalendar or vCard text. */
    public function store(string $plain): string;

    /** The iCalendar or vCard text a stored value holds; null stays null. */
    public function load(?string $stored): ?string;
}
