<?php

declare(strict_types=1);

namespace App\Services\Calendars\Availability\PublicLink;

use App\Services\Calendars\Availability\AvailabilityResult;
use Sabre\VObject\Component\VCalendar;

/**
 * Turns busy periods into the public feed: one VCALENDAR of plain "Busy"
 * VEVENTs. The output is built from start and end alone. Periods are clipped
 * to the window, empty ones dropped and overlapping or touching ones merged,
 * so a reader cannot count events or see their edges. UIDs are keyed hashes of
 * the merged block under the link's secret: no event UID leaves the server and
 * a new link changes every UID.
 *
 * A period that carries a title (only when the owner turned "Busy only" off and
 * chose "Title and location" for its calendar; the calculator already redacted
 * it) is its own VEVENT with that title and location, never merged.
 */
final class AvailabilityPublicFeedBuilder
{
    /**
     * @param  int  $windowStart  Unix seconds, Monday 00:00 UTC
     * @param  int  $windowEnd  Unix seconds, exclusive
     */
    public function build(AvailabilityResult $result, int $windowStart, int $windowEnd, string $uidKey, int $stamp, string $calendarName = 'Availability'): string
    {
        $out = new VCalendar;
        $out->PRODID = '-//WeGotWorkspace//Availability//EN';
        $out->add('X-WR-CALNAME', $calendarName);
        $out->add('NAME', $calendarName);
        $out->add('REFRESH-INTERVAL', 'PT1H', ['VALUE' => 'DURATION']);
        $out->add('X-PUBLISHED-TTL', 'PT1H');

        foreach (self::merge($result, $windowStart, $windowEnd) as [$start, $end]) {
            $out->add('VEVENT', self::event($start, $end, $stamp, $uidKey, null));
        }
        foreach (self::titled($result, $windowStart, $windowEnd) as [$start, $end, $title, $location]) {
            $event = self::event($start, $end, $stamp, $uidKey, $title);
            if ($location !== null) {
                $event['LOCATION'] = $location;
            }
            $out->add('VEVENT', $event);
        }

        return $out->serialize();
    }

    /**
     * $title null is a merged "Busy" block; its UID seed stays start and end, as before.
     *
     * @return array<string, mixed>
     */
    private static function event(int $start, int $end, int $stamp, string $uidKey, ?string $title): array
    {
        $seed = $title === null ? $start.'-'.$end : $start.'-'.$end.'-'.$title;

        return [
            'UID' => substr(hash_hmac('sha256', $seed, $uidKey), 0, 32).'@availability',
            'DTSTAMP' => new \DateTimeImmutable('@'.$stamp),
            'DTSTART' => new \DateTimeImmutable('@'.$start),
            'DTEND' => new \DateTimeImmutable('@'.$end),
            'SUMMARY' => $title ?? 'Busy',
            'TRANSP' => 'OPAQUE',
            'CLASS' => 'PUBLIC',
        ];
    }

    /**
     * Periods that carry a title, clipped to the window, in start order.
     *
     * @return list<array{0: int, 1: int, 2: string, 3: string|null}>
     */
    private static function titled(AvailabilityResult $result, int $windowStart, int $windowEnd): array
    {
        $out = [];
        foreach ($result->entries as $entry) {
            $title = $entry['period']['title'] ?? null;
            $start = max($entry['utcStart'], $windowStart);
            $end = min($entry['utcEnd'], $windowEnd);
            if (! is_string($title) || $title === '' || $end <= $start) {
                continue;
            }
            $location = $entry['period']['location'] ?? null;
            $out[] = [$start, $end, $title, is_string($location) && $location !== '' ? $location : null];
        }

        return $out;
    }

    /**
     * @return list<array{0: int, 1: int}> sorted, disjoint [start, end) in Unix seconds
     */
    public static function merge(AvailabilityResult $result, int $windowStart, int $windowEnd): array
    {
        $blocks = [];
        foreach ($result->entries as $entry) {
            if (isset($entry['period']['title']) && $entry['period']['title'] !== '') {
                continue;
            }
            $start = max($entry['utcStart'], $windowStart);
            $end = min($entry['utcEnd'], $windowEnd);
            if ($end <= $start) {
                continue;
            }
            $last = count($blocks) - 1;
            if ($last >= 0 && $start <= $blocks[$last][1]) {
                $blocks[$last][1] = max($blocks[$last][1], $end);

                continue;
            }
            $blocks[] = [$start, $end];
        }

        return $blocks;
    }
}
