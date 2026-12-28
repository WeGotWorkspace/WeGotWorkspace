<?php

declare(strict_types=1);

namespace App\Services\Calendars\Availability;

use App\Models\CalendarInstance;
use Illuminate\Contracts\Cache\Repository;
use Illuminate\Support\Facades\Cache;

/**
 * One entry per (owner, UTC week, fingerprint) in the dedicated
 * `availability` cache store, holding the week's occurrences and its
 * `complete` flag. Viewer-independent: include, dedupe, exclusion and detail
 * are applied after the read.
 *
 * An entry holds a title or location only where some audience may see it
 * (#3038): {@see withoutHiddenDetails()} empties them on every other
 * occurrence before the put. Which calendars show details is part of the
 * fingerprint, so turning `details` on is a miss that reads the titles again.
 *
 * The fingerprint is every eligible source calendar id with its synctoken
 * (Sabre bumps it on every write path), the calendars that show details, and
 * a short hash of the app key, so a write, a detail change or a key rotation
 * is a miss, never a stale hit.
 *
 * @phpstan-import-type Occurrence from AvailabilityOccurrenceReader
 *
 * @phpstan-type WeekEntry array{occurrences: list<Occurrence>, complete: bool}
 */
final class AvailabilityWeekCache
{
    public const STORE = 'availability';

    public const TTL_SECONDS = 300;

    /**
     * @param  list<CalendarInstance>  $sources
     * @param  list<int>  $detailCalendars  from {@see detailCalendars()}
     */
    public function fingerprint(array $sources, array $detailCalendars): string
    {
        $tokens = [];
        foreach ($sources as $instance) {
            $tokens[(int) $instance->calendarid] = (int) ($instance->calendar->synctoken ?? 0);
        }
        ksort($tokens);
        sort($detailCalendars);
        $parts = [$tokens, $detailCalendars];

        return substr(hash('sha256', json_encode($parts, JSON_THROW_ON_ERROR).'|'.$this->appKeyId()), 0, 32);
    }

    /**
     * The personal source calendars whose titles and locations some audience
     * may see: included and set to `details`. Team calendars are always busy.
     *
     * @param  list<CalendarInstance>  $personal
     * @param  array<int, array{include: bool, detail: string}>  $prefs
     * @return list<int>
     */
    public static function detailCalendars(array $personal, array $prefs): array
    {
        $ids = [];
        foreach ($personal as $instance) {
            $id = (int) $instance->calendarid;
            if (AvailabilitySettings::includes($prefs, $id)
                && AvailabilitySettings::detail($prefs, $id) === AvailabilitySettings::DETAIL_DETAILS) {
                $ids[] = $id;
            }
        }

        return array_values(array_unique($ids));
    }

    /**
     * The entry as it may be stored: title and location only on a personal,
     * non-private occurrence of a calendar in $detailCalendars, the title
     * already cut and a URL location already dropped as the filter would.
     *
     * @param  WeekEntry  $entry
     * @param  list<int>  $detailCalendars
     * @return WeekEntry
     */
    public static function withoutHiddenDetails(array $entry, array $detailCalendars): array
    {
        $occurrences = [];
        foreach ($entry['occurrences'] as $occurrence) {
            $shown = $occurrence['kind'] === AvailabilityOccurrenceReader::KIND_PERSONAL
                && ! $occurrence['private']
                && in_array($occurrence['calendarId'], $detailCalendars, true);
            $occurrence['title'] = $shown ? AvailabilityPeriodFilter::shownTitle($occurrence['title']) : null;
            $occurrence['location'] = $shown ? AvailabilityPeriodFilter::shownLocation($occurrence['location']) : null;
            $occurrences[] = $occurrence;
        }

        return ['occurrences' => $occurrences, 'complete' => $entry['complete']];
    }

    /**
     * @return WeekEntry|null
     */
    public function get(string $owner, int $weekStart, string $fingerprint): ?array
    {
        $entry = $this->store()->get($this->key($owner, $weekStart, $fingerprint));
        if (! is_array($entry) || ! is_array($entry['occurrences'] ?? null) || ! is_bool($entry['complete'] ?? null)) {
            return null;
        }

        $occurrences = [];
        foreach ($entry['occurrences'] as $stored) {
            $occurrence = is_array($stored) ? self::occurrence($stored) : null;
            if ($occurrence === null) {
                return null;
            }
            $occurrences[] = $occurrence;
        }

        return ['occurrences' => $occurrences, 'complete' => $entry['complete']];
    }

    /**
     * Re-types one stored occurrence; anything unexpected is a miss.
     *
     * @param  array<mixed>  $stored
     * @return Occurrence|null
     */
    private static function occurrence(array $stored): ?array
    {
        $string = static fn (string $key): ?string => is_string($stored[$key] ?? null) ? $stored[$key] : null;
        $int = static fn (string $key): ?int => is_int($stored[$key] ?? null) ? $stored[$key] : null;
        $calendarId = $int('calendarId');
        $kind = $string('kind');
        $uid = $string('uid');
        $start = $string('start');
        $duration = $string('duration');
        $utcStart = $int('utcStart');
        $utcEnd = $int('utcEnd');
        if ($calendarId === null || $kind === null || $uid === null || $start === null || $duration === null
            || $utcStart === null || $utcEnd === null
            || ! is_bool($stored['private'] ?? null) || ! is_bool($stored['showWithoutTime'] ?? null)) {
            return null;
        }

        return [
            'calendarId' => $calendarId,
            'kind' => $kind,
            'private' => $stored['private'],
            'title' => $string('title'),
            'location' => $string('location'),
            'uid' => $uid,
            'start' => $start,
            'timeZone' => $string('timeZone'),
            'duration' => $duration,
            'showWithoutTime' => $stored['showWithoutTime'],
            'utcStart' => $utcStart,
            'utcEnd' => $utcEnd,
        ];
    }

    /**
     * @param  WeekEntry  $entry
     */
    public function put(string $owner, int $weekStart, string $fingerprint, array $entry): void
    {
        $this->store()->put($this->key($owner, $weekStart, $fingerprint), $entry, self::TTL_SECONDS);
    }

    /** HMAC of an event UID under the app key: never the raw UID. */
    public function uidHmac(string $uid): string
    {
        return hash_hmac('sha256', $uid, 'availability-uid|'.$this->appKey());
    }

    private function key(string $owner, int $weekStart, string $fingerprint): string
    {
        return 'availability:v3:'.hash('sha256', $owner).':'.$weekStart.':'.$fingerprint;
    }

    private function appKeyId(): string
    {
        return substr(hash('sha256', 'availability-key|'.$this->appKey()), 0, 12);
    }

    private function appKey(): string
    {
        $key = config('app.key');

        return is_string($key) ? $key : '';
    }

    private function store(): Repository
    {
        return Cache::store(self::STORE);
    }
}
