<?php

declare(strict_types=1);

namespace App\Services\Calendars\WorkingHours;

use App\Exceptions\ApiHttpException;
use DateTimeZone;

/**
 * The REST resource `GET|PUT /calendars/working-hours` (#2933). A PUT is
 * partial (`enabled`, `timeZone`, `days`; `days` replaces the whole list) and
 * checked in full before anything is written: a wrong type or format is 400;
 * an unknown zone, a range that does not end after it starts, a day listed
 * twice, or switching on without a zone is 422.
 *
 * @phpstan-import-type WorkingDay from WorkingHoursSchedule
 */
final class WorkingHoursPayload
{
    private const TIME = '/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/';

    public function __construct(private readonly WorkingHoursStore $store) {}

    /** @return array{enabled: bool, timeZone: string|null, days: list<WorkingDay>} */
    public function show(string $username): array
    {
        return $this->store->forUser($username)->toArray();
    }

    /** @return array{enabled: bool, timeZone: string|null, days: list<WorkingDay>} */
    public function update(string $username, mixed $payload): array
    {
        if (! is_array($payload) || ($payload !== [] && array_is_list($payload))) {
            throw new ApiHttpException(400, 'Body must be an object.', 'bad_request');
        }
        $unknown = array_diff(array_keys($payload), ['enabled', 'timeZone', 'days']);
        if ($unknown !== []) {
            throw new ApiHttpException(400, 'Unknown field: '.implode(', ', $unknown).'.', 'invalidProperties', array_values(array_map('strval', $unknown)));
        }

        $current = $this->store->forUser($username);
        $enabled = $current->enabled;
        if (array_key_exists('enabled', $payload)) {
            if (! is_bool($payload['enabled'])) {
                throw new ApiHttpException(400, 'enabled must be a boolean.', 'invalidProperties', ['enabled']);
            }
            $enabled = $payload['enabled'];
        }

        $timeZone = $current->timeZone;
        if (array_key_exists('timeZone', $payload)) {
            $timeZone = $this->parseTimeZone($payload['timeZone']);
        }

        $days = array_key_exists('days', $payload) ? $this->parseDays($payload['days']) : $current->days;

        if ($enabled && $timeZone === null) {
            throw new ApiHttpException(422, 'Working hours need a timeZone to be on.', 'invalidProperties', ['timeZone']);
        }

        $this->store->save($username, new WorkingHoursSchedule($enabled, $timeZone, $days));

        return $this->show($username);
    }

    /**
     * One stored or sent day, or null when it is not `{day, start, end}` with
     * a weekday 1–7 and `HH:MM` times. Order is not checked here.
     *
     * @return WorkingDay|null
     */
    public static function parseDay(mixed $item): ?array
    {
        if (! is_array($item)
            || array_diff(array_keys($item), ['day', 'start', 'end']) !== []
            || ! is_int($item['day'] ?? null) || $item['day'] < 1 || $item['day'] > 7
            || ! is_string($item['start'] ?? null) || preg_match(self::TIME, $item['start']) !== 1
            || ! is_string($item['end'] ?? null) || preg_match(self::TIME, $item['end']) !== 1
        ) {
            return null;
        }

        return ['day' => $item['day'], 'start' => $item['start'], 'end' => $item['end']];
    }

    private function parseTimeZone(mixed $value): ?string
    {
        if ($value === null) {
            return null;
        }
        if (! is_string($value) || $value === '' || strlen($value) > 64) {
            throw new ApiHttpException(400, 'timeZone must be an IANA time zone id or null.', 'invalidProperties', ['timeZone']);
        }
        if (! in_array($value, DateTimeZone::listIdentifiers(DateTimeZone::ALL_WITH_BC), true)) {
            throw new ApiHttpException(422, 'timeZone is not a known IANA time zone.', 'invalidProperties', ['timeZone']);
        }

        return $value;
    }

    /** @return list<WorkingDay> */
    private function parseDays(mixed $value): array
    {
        if (! is_array($value) || ($value !== [] && ! array_is_list($value)) || count($value) > 7) {
            throw new ApiHttpException(400, 'days must be a list of at most 7 items.', 'invalidProperties', ['days']);
        }
        $days = [];
        foreach ($value as $item) {
            $day = self::parseDay($item);
            if ($day === null) {
                throw new ApiHttpException(400, 'Each day needs a day from 1 (Monday) to 7 (Sunday) and start and end as HH:MM.', 'invalidProperties', ['days']);
            }
            if (isset($days[$day['day']])) {
                throw new ApiHttpException(422, 'Each weekday can be listed once.', 'invalidProperties', ['days']);
            }
            if (strcmp($day['start'], $day['end']) >= 0) {
                throw new ApiHttpException(422, 'A working day must end after it starts.', 'invalidProperties', ['days']);
            }
            $days[$day['day']] = $day;
        }
        ksort($days);

        return array_values($days);
    }
}
