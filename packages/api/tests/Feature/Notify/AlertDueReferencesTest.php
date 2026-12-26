<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Services\Notify\AlertDueNotify;
use App\Services\Notify\AlertDueScheduler;
use App\Services\Notify\VapidPushService;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Support\Facades\DB;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Reader;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Reminders keep references, not text (#3034, chunk B3): a row stores the
 * event's or task's uid and the occurrence's dates; the bell and Web Push
 * word it from the event or task as it is now.
 */
final class AlertDueReferencesTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use TasksTestFixtures;

    private const SENTINEL = 'Sentinel-c81f';

    /** A uid with colons, as new events and tasks get. */
    private const EVENT_UID = 'urn:uuid:5b0e2d6c-0a8e-4c55-9a0c-3f1d2e4b6a71';

    private const TASK_UID = 'urn:uuid:9d4c1b2a-6e3f-4a7b-8c9d-0e1f2a3b4c5d';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->seedInboxTaskListFor('bob');
    }

    public function test_a_reminder_row_holds_no_title_from_the_event_or_task(): void
    {
        $this->remindEvent('Standup '.self::SENTINEL);
        $this->remindTask('Pay rent '.self::SENTINEL);

        $rows = Notification::query()->where('principal', 'bob')->where('action', 'alert_due')->get();
        $this->assertCount(2, $rows);
        foreach ($rows as $row) {
            $this->assertStringNotContainsString(
                strtolower(self::SENTINEL),
                strtolower(json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR)),
                $row->domain.' reminder',
            );
            $this->assertIsArray($row->data);
            $this->assertArrayNotHasKey('summary', $row->data);
            $this->assertNull($row->body);
        }
        $event = $rows->firstWhere('domain', 'calendar');
        $task = $rows->firstWhere('domain', 'tasks');
        $this->assertSame(self::EVENT_UID, $event?->data['uid'] ?? null);
        $this->assertSame('Calendar reminder', $event?->title);
        $this->assertSame(self::TASK_UID, $task?->data['uid'] ?? null);
        $this->assertSame('Task reminder', $task?->title);
    }

    public function test_the_bell_and_push_show_the_same_text_as_before(): void
    {
        $this->remindEvent('Standup');
        $this->remindTask('Pay rent');

        $items = collect($this->inbox());
        $event = $items->firstWhere('domain', 'calendar');
        $this->assertSame('Standup', $event['title']);
        $this->assertSame('Sat 12 Sep · 12:15 – 13:15', $event['body']);
        $this->assertSame('Standup', $event['data']['summary']);
        $task = $items->firstWhere('domain', 'tasks');
        $this->assertSame('Pay rent', $task['title']);
        $this->assertSame('Due Sat 12 Sep · 12:10', $task['body']);

        $this->app->forgetScopedInstances();
        $row = Notification::query()->where('principal', 'bob')->where('domain', 'calendar')->firstOrFail();
        $push = app(VapidPushService::class)->pushPayload($row);
        $this->assertSame('Standup', $push['title']);
        $this->assertSame('Sat 12 Sep · 12:15 – 13:15', $push['body']);
    }

    public function test_a_renamed_event_shows_its_current_title(): void
    {
        $this->remindEvent('Standup');
        $object = CalendarObject::query()->where('uid', self::EVENT_UID)->firstOrFail();
        $object->calendardata = str_replace('SUMMARY:Standup', 'SUMMARY:Retro', (string) $object->calendardata);
        $object->save();

        $this->assertSame('Retro', collect($this->inbox())->firstWhere('domain', 'calendar')['title']);
    }

    public function test_a_deleted_event_shows_the_neutral_line(): void
    {
        $this->remindEvent('Standup');
        CalendarObject::query()->where('uid', self::EVENT_UID)->delete();

        $item = $this->inbox()[0];
        $this->assertSame('Calendar reminder', $item['title']);
        $this->assertNull($item['body']);
        $this->assertNull($item['data']);
    }

    public function test_each_occurrence_of_a_series_shows_its_own_title(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nSUMMARY:Standup\r\n"
            ."DTSTART:20260912T121500Z\r\nDTEND:20260912T131500Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nRECURRENCE-ID:20260913T121500Z\r\nSUMMARY:Standup (special)\r\n"
            ."DTSTART:20260913T121500Z\r\nDTEND:20260913T131500Z\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'series.ics', $ics);
        $scheduler = app(AlertDueScheduler::class);
        $scheduler->scan(new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC')));
        $scheduler->scan(new DateTimeImmutable('2026-09-13T12:00:00Z', new DateTimeZone('UTC')));

        $titles = collect($this->inbox())->mapWithKeys(
            static fn (array $item): array => [substr((string) ($item['data']['start'] ?? ''), 0, 10) => $item['title']],
        );
        $this->assertSame('Standup', $titles['2026-09-12'] ?? null);
        $this->assertSame('Standup (special)', $titles['2026-09-13'] ?? null);
    }

    public function test_a_moved_occurrence_shows_its_own_title(): void
    {
        // The 13th's occurrence moves from 12:15 to 14:15.
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nSUMMARY:Standup\r\n"
            ."DTSTART:20260912T121500Z\r\nDTEND:20260912T131500Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nRECURRENCE-ID:20260913T121500Z\r\nSUMMARY:Standup (moved)\r\n"
            ."DTSTART:20260913T141500Z\r\nDTEND:20260913T151500Z\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'moved.ics', $ics);
        $scheduler = app(AlertDueScheduler::class);
        $scheduler->scan(new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC')));
        $scheduler->scan(new DateTimeImmutable('2026-09-13T14:00:00Z', new DateTimeZone('UTC')));

        $titles = $this->titlesByStart();
        $this->assertSame('Standup', $titles['2026-09-12T12:15'] ?? null);
        $this->assertSame('Standup (moved)', $titles['2026-09-13T14:15'] ?? null);
    }

    public function test_a_moved_task_occurrence_due_without_a_start_shows_its_own_title(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:".self::TASK_UID."\r\nSUMMARY:Pay rent\r\n"
            ."DUE:20260912T121000Z\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VTODO\r\n"
            ."BEGIN:VTODO\r\nUID:".self::TASK_UID."\r\nRECURRENCE-ID:20260919T121000Z\r\nSUMMARY:Pay rent (late)\r\n"
            ."DUE:20260920T121000Z\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $this->seedTaskViaPdo('bob', 'moved-task.ics', $ics);
        $scheduler = app(AlertDueScheduler::class);
        $scheduler->scan(new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC')));
        $scheduler->scan(new DateTimeImmutable('2026-09-20T12:00:00Z', new DateTimeZone('UTC')));

        $titles = $this->titlesByStart();
        $this->assertSame('Pay rent', $titles['2026-09-12T12:10'] ?? null);
        $this->assertSame('Pay rent (late)', $titles['2026-09-20T12:10'] ?? null);
    }

    public function test_a_moved_all_day_occurrence_with_its_own_title_shows_that_title(): void
    {
        // The 14th moves to the 16th, with its own title.
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nSUMMARY:Office day\r\n"
            ."DTSTART;VALUE=DATE:20260913\r\nDTEND;VALUE=DATE:20260914\r\nRRULE:FREQ=DAILY;COUNT=2\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT12H\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nRECURRENCE-ID;VALUE=DATE:20260914\r\nSUMMARY:Offsite\r\n"
            ."DTSTART;VALUE=DATE:20260916\r\nDTEND;VALUE=DATE:20260917\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT12H\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'all-day.ics', $ics);
        $scheduler = app(AlertDueScheduler::class);
        $scheduler->scan(new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC')));
        $scheduler->scan(new DateTimeImmutable('2026-09-15T12:00:00Z', new DateTimeZone('UTC')));

        $titles = collect($this->inbox())->mapWithKeys(
            static fn (array $item): array => [(string) ($item['data']['start'] ?? '') => $item['title']],
        )->all();
        $this->assertSame('Office day', $titles['2026-09-13'] ?? null);
        $this->assertSame('Offsite', $titles['2026-09-16'] ?? null);
    }

    public function test_an_untitled_override_shows_the_series_title_not_one_moved_onto_it(): void
    {
        // The 13th's override has no title; the 14th's is moved onto the 13th's time.
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nSUMMARY:Standup\r\n"
            ."DTSTART:20260912T121500Z\r\nDTEND:20260912T131500Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nRECURRENCE-ID:20260914T121500Z\r\nSUMMARY:Retro\r\n"
            ."DTSTART:20260913T121500Z\r\nDTEND:20260913T131500Z\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nRECURRENCE-ID:20260913T121500Z\r\n"
            ."DTSTART:20260913T121500Z\r\nDTEND:20260913T131500Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $calendar = Reader::read($ics);
        $this->assertInstanceOf(VCalendar::class, $calendar);

        $this->assertSame('Standup', AlertDueNotify::summaryForOccurrence(
            $calendar, new DateTimeImmutable('2026-09-13T12:15:00Z'), false,
        ));
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $this->remindEvent('Standup');
        Notification::query()->where('principal', 'bob')->update(['data' => json_encode([
            'summary' => 'Title back then', 'start' => '2026-09-12T12:15:00+00:00', 'end' => null,
        ], JSON_THROW_ON_ERROR)]);

        $this->assertSame('Title back then', $this->inbox()[0]['title']);
    }

    public function test_an_event_in_a_calendar_the_reader_no_longer_owns_shows_the_neutral_line(): void
    {
        $this->remindEvent('Standup');
        $calendarId = CalendarObject::query()->where('uid', self::EVENT_UID)->value('calendarid');
        CalendarInstance::query()->where('calendarid', $calendarId)->where('principaluri', 'principals/bob')
            ->update(['access' => SharingPlugin::ACCESS_READ]);

        $item = $this->inbox()[0];
        $this->assertSame('Calendar reminder', $item['title']);
        $this->assertNull($item['data']);
    }

    private function remindEvent(string $summary): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:".self::EVENT_UID."\r\nSUMMARY:{$summary}\r\n"
            ."DTSTART:20260912T121500Z\r\nDTEND:20260912T131500Z\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\n"
            ."TRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'reminded-event.ics', $ics);
        app(AlertDueScheduler::class)->scan($now);
    }

    private function remindTask(string $summary): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:".self::TASK_UID."\r\nSUMMARY:{$summary}\r\n"
            ."DUE:20260912T121000Z\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\n"
            ."DESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $this->seedTaskViaPdo('bob', 'reminded-task.ics', $ics);
        app(AlertDueScheduler::class)->scan($now);
    }

    /**
     * Each reminder's title under its occurrence's start, to the minute, in UTC.
     *
     * @return array<string, mixed>
     */
    private function titlesByStart(): array
    {
        $out = [];
        foreach ($this->inbox() as $item) {
            $start = new DateTimeImmutable((string) ($item['data']['start'] ?? ''));
            $out[$start->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\\TH:i')] = $item['title'];
        }

        return $out;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(): array
    {
        $this->app->forgetScopedInstances();

        return $this->withBearer($this->userBearerToken())->getJson('/api/v1/notifications')->assertOk()->json('list');
    }
}
