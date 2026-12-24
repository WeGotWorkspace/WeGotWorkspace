<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\CalendarObject;
use App\Models\Notification;
use App\Services\Notify\AlertDueScheduler;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Support\Facades\DB;
use Sabre\CalDAV\Backend\PDO as CalPDO;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AlertDueSchedulerTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->seedInboxTaskListFor('bob');
    }

    public function test_due_calendar_alarm_creates_one_inbox_row_and_is_idempotent(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $start = $now->modify('+15 minutes')->format('Ymd\THis\Z');
        $end = $now->modify('+75 minutes')->format('Ymd\THis\Z');
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:alarm-event-1\r\nSUMMARY:Standup\r\nDTSTART:{$start}\r\nDTEND:{$end}\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'alarm-event-1.ics', $ics);

        $fired = app(AlertDueScheduler::class)->scan($now);
        $this->assertGreaterThanOrEqual(1, $fired);

        $rows = Notification::query()->where('principal', 'bob')->where('action', 'alert_due')->get();
        $this->assertCount(1, $rows);
        $this->assertSame('/calendar', $rows[0]->navigate);
        $this->assertSame('Standup', $rows[0]->title);
        $this->assertSame('Sat 12 Sep · 12:15 – 13:15', $rows[0]->body);
        $this->assertIsArray($rows[0]->data);
        $this->assertSame('Standup', $rows[0]->data['summary'] ?? null);

        $again = app(AlertDueScheduler::class)->scan($now);
        $this->assertGreaterThanOrEqual(1, $again);
        $this->assertSame(1, Notification::query()->where('principal', 'bob')->where('action', 'alert_due')->count());
    }

    public function test_due_task_alarm_creates_inbox_row(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $due = $now->modify('+10 minutes')->format('Ymd\THis\Z');
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:alarm-task-1\r\nSUMMARY:Pay rent\r\nDUE:{$due}\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $this->seedTaskViaPdo('bob', 'alarm-task-1.ics', $ics);

        app(AlertDueScheduler::class)->scan($now);
        $row = Notification::query()->where('principal', 'bob')->where('domain', 'tasks')->where('action', 'alert_due')->first();
        $this->assertNotNull($row);
        $this->assertSame('/tasks', $row->navigate);
        $this->assertSame('Pay rent', $row->title);
        $this->assertSame('Due Sat 12 Sep · 12:10', $row->body);
    }

    public function test_date_only_task_alarm_stores_a_date_and_words_it_without_a_clock(): void
    {
        $now = new DateTimeImmutable('2026-12-07T23:50:00Z', new DateTimeZone('UTC'));
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:alarm-task-date\r\nSUMMARY:File taxes\r\nDUE;VALUE=DATE:20261208\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $this->seedTaskViaPdo('bob', 'alarm-task-date.ics', $ics);

        app(AlertDueScheduler::class)->scan($now);
        $row = Notification::query()->where('principal', 'bob')->where('domain', 'tasks')->where('action', 'alert_due')->first();
        $this->assertNotNull($row);
        $this->assertSame('2026-12-08', $row->data['start'] ?? null);
        $this->assertSame('Due Tue 8 Dec', $row->body);
    }

    public function test_daily_series_starting_in_2010_fires_a_reminder(): void
    {
        $now = new DateTimeImmutable('2026-10-12T12:00:00Z', new DateTimeZone('UTC'));
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:daily-since-2010\r\nSUMMARY:Long daily reminder\r\nDTSTART:20100101T121500Z\r\nDTEND:20100101T131500Z\r\nRRULE:FREQ=DAILY\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'daily-since-2010.ics', $ics);

        $fired = app(AlertDueScheduler::class)->scan($now);

        $this->assertGreaterThanOrEqual(1, $fired);
        $row = Notification::query()->where('principal', 'bob')->where('action', 'alert_due')->first();
        $this->assertNotNull($row);
        $this->assertSame('Long daily reminder', $row->title);
    }

    public function test_a_due_alarm_fires_however_many_objects_have_an_alarm(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $caldav = new CalPDO(DB::connection('wgw')->getPdo());
        $calendar = $this->resolveCalendarBackendId('bob', 'default');
        DB::connection('wgw')->transaction(function () use ($caldav, $calendar): void {
            for ($n = 1; $n <= 520; $n++) {
                $caldav->createCalendarObject($calendar, "later-{$n}.ics", $this->alarmedEvent("later-{$n}", 'Later', '20270101T120000Z', '-PT15M'));
            }
        });
        $this->seedEventViaPdo('bob', 'due-now.ics', $this->alarmedEvent('due-now', 'Due now', '20260912T121500Z', '-PT15M'));

        app(AlertDueScheduler::class)->scan($now);

        $this->assertSame(['Due now'], $this->alertTitles());
    }

    public function test_the_scan_reads_no_object_whose_next_alarm_is_later(): void
    {
        $plannedAt = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'next-week.ics', $this->alarmedEvent('next-week', 'Next week', '20260919T121500Z', '-PT15M'));
        app(AlertDueScheduler::class)->scan($plannedAt);

        // Rewritten behind the etag: only a scan that reads the data again
        // can see that this alarm is now due.
        CalendarObject::query()->where('uri', 'next-week.ics')->update([
            'calendardata' => $this->alarmedEvent('next-week', 'Next week', '20260912T131500Z', '-PT15M'),
        ]);
        app(AlertDueScheduler::class)->scan($plannedAt->modify('+1 hour'));

        $this->assertSame([], $this->alertTitles());
    }

    public function test_an_edited_object_is_read_again_by_the_next_scan(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'moved.ics', $this->alarmedEvent('moved', 'Moved', '20260919T121500Z', '-PT15M'));
        app(AlertDueScheduler::class)->scan($now);

        $caldav = new CalPDO(DB::connection('wgw')->getPdo());
        $caldav->updateCalendarObject($this->resolveCalendarBackendId('bob', 'default'), 'moved.ics', $this->alarmedEvent('moved', 'Moved', '20260912T121600Z', '-PT15M'));
        app(AlertDueScheduler::class)->scan($now->modify('+1 minute'));

        $this->assertSame(['Moved'], $this->alertTitles());
    }

    public function test_a_daily_alarm_fires_once_for_each_occurrence(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:daily-standup\r\nSUMMARY:Standup\r\nDTSTART:20260912T091500Z\r\nDTEND:20260912T093000Z\r\nRRULE:FREQ=DAILY\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'daily-standup.ics', $ics);
        $scheduler = app(AlertDueScheduler::class);

        // Every minute from 08:58 to 09:03 on two days, and the hours between.
        foreach (['2026-09-12', '2026-09-13'] as $day) {
            for ($minute = 58; $minute <= 63; $minute++) {
                $scheduler->scan((new DateTimeImmutable("{$day}T08:00:00Z"))->modify("+{$minute} minutes"));
            }
            $scheduler->scan(new DateTimeImmutable("{$day}T15:00:00Z"));
        }

        $this->assertSame(['Standup', 'Standup'], $this->alertTitles());
        $keys = Notification::query()->where('principal', 'bob')->where('action', 'alert_due')->orderBy('dedupe_key')
            ->pluck('dedupe_key')->map(static fn ($key): string => (string) $key)->all();
        $this->assertSame([
            'bob:calendar.alert_due:daily-standup:20260912T091500Z:1',
            'bob:calendar.alert_due:daily-standup:20260913T091500Z:1',
        ], $keys);
    }

    public function test_an_alarm_two_weeks_before_a_weekly_occurrence_fires(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:weekly-review\r\nSUMMARY:Weekly review\r\nDTSTART:20260901T100000Z\r\nDTEND:20260901T110000Z\r\nRRULE:FREQ=WEEKLY\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-P14D\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'weekly-review.ics', $ics);

        app(AlertDueScheduler::class)->scan(new DateTimeImmutable('2026-09-15T10:00:00Z'));

        $this->assertSame(['Weekly review'], $this->alertTitles());
    }

    private function alarmedEvent(string $uid, string $summary, string $start, string $trigger): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:{$uid}\r\nSUMMARY:{$summary}\r\nDTSTART:{$start}\r\nDURATION:PT1H\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:{$trigger}\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    }

    /**
     * @return list<string>
     */
    private function alertTitles(): array
    {
        return array_values(Notification::query()->where('principal', 'bob')->where('action', 'alert_due')
            ->orderBy('id')->pluck('title')->map(static fn ($title): string => (string) $title)->all());
    }
}
