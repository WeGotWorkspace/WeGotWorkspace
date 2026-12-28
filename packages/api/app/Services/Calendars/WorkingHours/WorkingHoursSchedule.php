<?php

declare(strict_types=1);

namespace App\Services\Calendars\WorkingHours;

use DateTimeImmutable;
use DateTimeZone;
use Exception;

/**
 * One person's working hours (#2933): a switch, an IANA zone and at most one
 * `HH:MM`–`HH:MM` range per ISO weekday (1 = Monday). `end` may be `24:00`.
 * Days not listed are not working days. Times are local wall time in the zone,
 * so a working day keeps its hours across a DST change.
 *
 * @phpstan-type WorkingDay array{day: int, start: string, end: string}
 */
final readonly class WorkingHoursSchedule
{
    public const DEFAULT_START = '09:00';

    public const DEFAULT_END = '17:00';

    /**
     * @param  list<WorkingDay>  $days  sorted by day, one per day
     */
    public function __construct(
        public bool $enabled,
        public ?string $timeZone,
        public array $days,
    ) {}

    /** Off, no zone, Monday to Friday 09:00–17:00. */
    public static function default(): self
    {
        $days = [];
        foreach (range(1, 5) as $day) {
            $days[] = ['day' => $day, 'start' => self::DEFAULT_START, 'end' => self::DEFAULT_END];
        }

        return new self(false, null, $days);
    }

    /** @return array{enabled: bool, timeZone: string|null, days: list<WorkingDay>} */
    public function toArray(): array
    {
        return ['enabled' => $this->enabled, 'timeZone' => $this->timeZone, 'days' => $this->days];
    }

    /**
     * What teammates see on `TeamMember/get`: null while off or when the
     * stored zone is no longer known.
     *
     * @return array{timeZone: string, days: list<WorkingDay>}|null
     */
    public function forTeammates(): ?array
    {
        if ($this->zone() === null || $this->timeZone === null) {
            return null;
        }

        return ['timeZone' => $this->timeZone, 'days' => $this->days];
    }

    /**
     * Unix-second intervals inside [from, until) that fall outside working
     * hours, merged and sorted. Empty while off (nothing is unavailable).
     *
     * @return list<array{0: int, 1: int}>
     */
    public function unavailableIntervals(int $from, int $until): array
    {
        $zone = $this->zone();
        if ($zone === null || $until <= $from) {
            return [];
        }

        $unavailable = [];
        $cursor = $from;
        foreach ($this->workingIntervals($zone, $from, $until) as [$start, $end]) {
            if ($end <= $cursor) {
                continue;
            }
            if ($start > $cursor) {
                $unavailable[] = [$cursor, min($start, $until)];
            }
            $cursor = max($cursor, $end);
            if ($cursor >= $until) {
                break;
            }
        }
        if ($cursor < $until) {
            $unavailable[] = [$cursor, $until];
        }

        return $unavailable;
    }

    /**
     * Working windows of every local day that can touch [from, until),
     * merged where one ends as the next starts (`24:00` then `00:00`).
     *
     * @return list<array{0: int, 1: int}>
     */
    private function workingIntervals(DateTimeZone $zone, int $from, int $until): array
    {
        $byDay = [];
        foreach ($this->days as $day) {
            $byDay[$day['day']] = $day;
        }

        $date = (new DateTimeImmutable('@'.$from))->setTimezone($zone)->setTime(0, 0)->modify('-1 day');
        $last = (new DateTimeImmutable('@'.$until))->setTimezone($zone)->setTime(0, 0)->modify('+1 day');
        $windows = [];
        while ($date <= $last) {
            $range = $byDay[(int) $date->format('N')] ?? null;
            if ($range !== null) {
                $start = self::at($date, $range['start'])->getTimestamp();
                $end = self::at($date, $range['end'])->getTimestamp();
                if ($end > $start) {
                    $windows[] = [$start, $end];
                }
            }
            $date = $date->modify('+1 day');
        }

        $merged = [];
        foreach ($windows as [$start, $end]) {
            $lastIndex = count($merged) - 1;
            if ($lastIndex >= 0 && $start <= $merged[$lastIndex][1]) {
                $merged[$lastIndex][1] = max($merged[$lastIndex][1], $end);
            } else {
                $merged[] = [$start, $end];
            }
        }

        return $merged;
    }

    /** Local wall time on that date; `24:00` is midnight of the next day. */
    private static function at(DateTimeImmutable $date, string $time): DateTimeImmutable
    {
        [$hour, $minute] = array_map('intval', explode(':', $time, 2));
        if ($hour === 24) {
            return $date->modify('+1 day')->setTime(0, 0);
        }

        return $date->setTime($hour, $minute);
    }

    private function zone(): ?DateTimeZone
    {
        if (! $this->enabled || $this->timeZone === null) {
            return null;
        }
        try {
            return new DateTimeZone($this->timeZone);
        } catch (Exception) {
            return null;
        }
    }
}
