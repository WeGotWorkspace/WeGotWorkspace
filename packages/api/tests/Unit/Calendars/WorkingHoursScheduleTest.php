<?php

declare(strict_types=1);

namespace Tests\Unit\Calendars;

use App\Services\Calendars\WorkingHours\WorkingHoursSchedule;
use DateTimeImmutable;
use PHPUnit\Framework\TestCase;

/**
 * #2933: time outside working hours, read per local day in the owner's zone.
 */
final class WorkingHoursScheduleTest extends TestCase
{
    public function test_off_or_without_a_zone_nothing_is_unavailable(): void
    {
        $from = self::t('2030-01-07T00:00:00Z');
        $this->assertSame([], WorkingHoursSchedule::default()->unavailableIntervals($from, $from + 86400));
        $this->assertNull(WorkingHoursSchedule::default()->forTeammates());
        $unknownZone = new WorkingHoursSchedule(true, 'Mars/Olympus', WorkingHoursSchedule::default()->days);
        $this->assertSame([], $unknownZone->unavailableIntervals($from, $from + 86400));
        $this->assertNull($unknownZone->forTeammates());
    }

    public function test_a_weekday_in_amsterdam_winter_time(): void
    {
        $schedule = new WorkingHoursSchedule(true, 'Europe/Amsterdam', WorkingHoursSchedule::default()->days);
        // Monday 2030-01-07, 00:00Z to 24:00Z. Amsterdam is UTC+1: work is 08:00Z–16:00Z.
        $from = self::t('2030-01-07T00:00:00Z');

        $this->assertSame([
            [$from, self::t('2030-01-07T08:00:00Z')],
            [self::t('2030-01-07T16:00:00Z'), $from + 86400],
        ], $schedule->unavailableIntervals($from, $from + 86400));
        $this->assertSame(['timeZone' => 'Europe/Amsterdam', 'days' => $schedule->days], $schedule->forTeammates());
    }

    public function test_the_weekend_is_unavailable_as_one_block(): void
    {
        $schedule = new WorkingHoursSchedule(true, 'UTC', WorkingHoursSchedule::default()->days);
        // Friday 2030-01-11 17:00Z to Monday 2030-01-14 09:00Z, asked from Friday noon to Monday noon.
        $this->assertSame([
            [self::t('2030-01-11T17:00:00Z'), self::t('2030-01-14T09:00:00Z')],
        ], $schedule->unavailableIntervals(self::t('2030-01-11T12:00:00Z'), self::t('2030-01-14T12:00:00Z')));
    }

    public function test_local_hours_hold_across_the_dst_change(): void
    {
        $schedule = new WorkingHoursSchedule(true, 'Europe/Amsterdam', WorkingHoursSchedule::default()->days);
        // Friday 2030-03-29 is UTC+1, Monday 2030-04-01 is UTC+2 (the change is Sunday 2030-03-31).
        $friday = $schedule->unavailableIntervals(self::t('2030-03-29T00:00:00Z'), self::t('2030-03-29T12:00:00Z'));
        $monday = $schedule->unavailableIntervals(self::t('2030-04-01T00:00:00Z'), self::t('2030-04-01T12:00:00Z'));

        $this->assertSame([[self::t('2030-03-29T00:00:00Z'), self::t('2030-03-29T08:00:00Z')]], $friday);
        $this->assertSame([[self::t('2030-04-01T00:00:00Z'), self::t('2030-04-01T07:00:00Z')]], $monday);
    }

    public function test_a_day_ending_at_midnight_meets_the_next_day(): void
    {
        $days = [
            ['day' => 1, 'start' => '18:00', 'end' => '24:00'],
            ['day' => 2, 'start' => '00:00', 'end' => '02:00'],
        ];
        $schedule = new WorkingHoursSchedule(true, 'UTC', $days);

        $this->assertSame([
            [self::t('2030-01-07T12:00:00Z'), self::t('2030-01-07T18:00:00Z')],
            [self::t('2030-01-08T02:00:00Z'), self::t('2030-01-08T06:00:00Z')],
        ], $schedule->unavailableIntervals(self::t('2030-01-07T12:00:00Z'), self::t('2030-01-08T06:00:00Z')));
    }

    public function test_no_working_days_makes_everything_unavailable(): void
    {
        $schedule = new WorkingHoursSchedule(true, 'UTC', []);
        $from = self::t('2030-01-07T00:00:00Z');

        $this->assertSame([[$from, $from + 3600]], $schedule->unavailableIntervals($from, $from + 3600));
    }

    private static function t(string $iso): int
    {
        return (new DateTimeImmutable($iso))->getTimestamp();
    }
}
