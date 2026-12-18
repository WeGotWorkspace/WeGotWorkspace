<?php

declare(strict_types=1);

namespace App\Services\Calendars\WorkingHours;

use App\Models\CalendarWorkingHours;
use App\Services\Calendars\Availability\AvailabilitySettings;
use Illuminate\Support\Carbon;

/**
 * Reads and writes working hours (#2933). No row means
 * {@see WorkingHoursSchedule::default()}. A stored `days` value that does not
 * parse reads as no working days, never as an error.
 *
 * @phpstan-import-type WorkingDay from WorkingHoursSchedule
 */
final class WorkingHoursStore
{
    public function forUser(string $username): WorkingHoursSchedule
    {
        $row = CalendarWorkingHours::query()->find(AvailabilitySettings::principalUri($username));

        return $row instanceof CalendarWorkingHours ? self::fromRow($row) : WorkingHoursSchedule::default();
    }

    /**
     * Schedules of several people in one read; people without a row are absent.
     *
     * @param  list<string>  $usernames
     * @return array<string, WorkingHoursSchedule>
     */
    public function forUsers(array $usernames): array
    {
        if ($usernames === []) {
            return [];
        }
        $schedules = [];
        $uris = array_map(AvailabilitySettings::principalUri(...), $usernames);
        foreach (CalendarWorkingHours::query()->whereIn('principal_uri', $uris)->get() as $row) {
            $schedules[substr($row->principal_uri, strlen('principals/'))] = self::fromRow($row);
        }

        return $schedules;
    }

    public function save(string $username, WorkingHoursSchedule $schedule): void
    {
        CalendarWorkingHours::query()->updateOrInsert(
            ['principal_uri' => AvailabilitySettings::principalUri($username)],
            [
                'enabled' => $schedule->enabled,
                'time_zone' => $schedule->timeZone,
                'days' => json_encode($schedule->days, JSON_THROW_ON_ERROR),
                'updated_at' => Carbon::now('UTC')->format('Y-m-d H:i:s.u'),
            ],
        );
    }

    private static function fromRow(CalendarWorkingHours $row): WorkingHoursSchedule
    {
        $decoded = json_decode($row->days, true);
        $days = [];
        if (is_array($decoded)) {
            foreach ($decoded as $item) {
                $day = WorkingHoursPayload::parseDay($item);
                if ($day !== null) {
                    $days[$day['day']] = $day;
                }
            }
        }
        ksort($days);

        return new WorkingHoursSchedule($row->enabled, $row->time_zone, array_values($days));
    }
}
