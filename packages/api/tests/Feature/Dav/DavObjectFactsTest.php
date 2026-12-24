<?php

declare(strict_types=1);

namespace Tests\Feature\Dav;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Models\Addressbook;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Contacts\CardKindIndex;
use App\Services\Contacts\ContactCardKindFilter;
use App\Services\Notify\AlertDueScheduler;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Support\Facades\DB;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\ContactsTestFixtures;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The lookups that replaced text scans on raw calendar and card data (#3036)
 * follow every write, whichever code path wrote the object: the index is
 * keyed by the object's etag, and readers bring stale rows up to date first.
 */
final class DavObjectFactsTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use ContactsTestFixtures;
    use TasksTestFixtures;

    private const ORIGIN = 'https://workspace.test';

    private const ROOM = 'abcd-efgh-jklm';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->setUpContactsFixtures();
        $this->seedDefaultAddressBookFor('bob');
        $this->seedInboxTaskListFor('bob');
        config(['app.url' => self::ORIGIN]);
    }

    public function test_an_alarm_added_or_removed_by_a_later_write_is_followed(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $plain = $this->eventIcs($now, alarm: false);
        $this->seedEventViaPdo('bob', 'later-alarm.ics', $plain);
        app(AlertDueScheduler::class)->scan($now);
        $this->assertSame(0, $this->alertCount());

        $this->updateEventViaPdo('bob', 'later-alarm.ics', $this->eventIcs($now, alarm: true));
        app(AlertDueScheduler::class)->scan($now);
        $this->assertSame(1, $this->alertCount());

        Notification::query()->delete();
        $this->updateEventViaPdo('bob', 'later-alarm.ics', $plain);
        app(AlertDueScheduler::class)->scan($now);
        $this->assertSame(0, $this->alertCount());
    }

    public function test_a_meet_link_and_a_second_uid_are_found_and_stored_only_as_hashes(): void
    {
        $href = self::ORIGIN.'/meet/meetings/'.self::ROOM;
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            ."BEGIN:VEVENT\r\nUID:meet-event\r\nDTSTART:20300301T100000Z\r\nDTEND:20300301T103000Z\r\nSUMMARY:Call\r\nCONFERENCE;VALUE=URI:{$href}\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:second-uid\r\nDTSTART:20300302T100000Z\r\nDTEND:20300302T103000Z\r\nSUMMARY:Other\r\nEND:VEVENT\r\n"
            ."END:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'meet-event.ics', $ics);
        $facts = app(CalendarObjectFacts::class);
        $facts->refresh();

        $id = (int) CalendarObject::query()->where('uri', 'meet-event.ics')->value('id');
        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::MEET_ROOM, self::ROOM));
        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::UID, 'second-uid'));
        $this->assertSame([], $this->ids($facts, CalendarObjectFacts::UID, 'SECOND-UID'));
        $this->assertSame([], $this->ids($facts, CalendarObjectFacts::ALARM));

        $stored = json_encode(DB::connection('wgw')->table('calendarobject_facts')->get()->all(), JSON_THROW_ON_ERROR);
        $this->assertStringNotContainsString(self::ROOM, $stored);
        $this->assertStringNotContainsString('second-uid', $stored);
    }

    public function test_a_room_on_another_origin_is_not_this_workspaces_room(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:elsewhere\r\nDTSTART:20300301T100000Z\r\nDTEND:20300301T103000Z\r\n"
            .'CONFERENCE;VALUE=URI:https://elsewhere.test/meet/meetings/'.self::ROOM."\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'elsewhere.ics', $ics);
        $facts = app(CalendarObjectFacts::class);
        $facts->refresh();

        // The index keeps the room code without the origin, so a changed
        // app.url needs no rebuild; the reader still checks the origin.
        $this->assertCount(1, $this->ids($facts, CalendarObjectFacts::MEET_ROOM, self::ROOM));
    }

    public function test_a_deleted_object_leaves_no_facts(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'gone.ics', $this->eventIcs($now, alarm: true));
        $facts = app(CalendarObjectFacts::class);
        $facts->refresh();
        $object = CalendarObject::query()->where('uri', 'gone.ics')->firstOrFail();

        (app(WgwCalendarBackendFactory::class)->calBackend())->deleteCalendarObject($this->resolveCalendarBackendId('bob', 'default'), 'gone.ics');
        $facts->prune();

        $this->assertSame(0, DB::connection('wgw')->table('calendarobject_facts')->where('calendarobject_id', $object->id)->count());
        $this->assertSame(0, DB::connection('wgw')->table('calendarobject_fact_state')->where('calendarobject_id', $object->id)->count());
    }

    public function test_a_card_whose_kind_changes_moves_between_kinds(): void
    {
        $bookId = (int) Addressbook::query()->where('principaluri', 'principals/bob')->firstOrFail()->id;
        $this->seedCardViaPdo('bob', 'friends.vcf', "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:urn:uuid:friends\r\nFN:Friends\r\nEND:VCARD\r\n");
        $filter = app(ContactCardKindFilter::class);
        $this->assertSame([], $filter->keep($bookId, ['friends'], 'group'));

        $this->updateCardViaPdo('bob', 'friends.vcf', "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:urn:uuid:friends\r\nKIND:group\r\nFN:Friends\r\nEND:VCARD\r\n");
        $this->assertSame(['friends'], $filter->keep($bookId, ['friends'], 'group'));
        $this->assertSame([], $filter->keep($bookId, ['friends'], 'individual'));
    }

    public function test_the_migration_fills_the_index_for_existing_objects(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'before.ics', $this->eventIcs($now, alarm: true));
        $this->seedCardViaPdo('bob', 'team.vcf', "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:urn:uuid:team\r\nKIND:group\r\nFN:Team\r\nEND:VCARD\r\n");
        $db = DB::connection('wgw');
        foreach (['calendarobject_facts', 'calendarobject_fact_state', 'card_kinds'] as $table) {
            $db->table($table)->delete();
        }

        $migration = require base_path('database/migrations/wgw/2026_12_23_001100_wgw_create_dav_object_facts.php');
        $migration->up();

        $id = (int) CalendarObject::query()->where('uri', 'before.ics')->value('id');
        $this->assertSame([$id], $this->ids(app(CalendarObjectFacts::class), CalendarObjectFacts::ALARM));
        $this->assertSame('group', $db->table('card_kinds')->value('kind'));
        $this->assertSame(0, app(CalendarObjectFacts::class)->refresh());
        $this->assertSame(0, app(CardKindIndex::class)->refresh());
    }

    private function eventIcs(DateTimeImmutable $now, bool $alarm): string
    {
        $start = $now->modify('+15 minutes')->format('Ymd\THis\Z');
        $end = $now->modify('+75 minutes')->format('Ymd\THis\Z');
        $valarm = $alarm ? "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\n" : '';

        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:facts-event\r\nSUMMARY:Standup\r\nDTSTART:{$start}\r\nDTEND:{$end}\r\n{$valarm}END:VEVENT\r\nEND:VCALENDAR\r\n";
    }

    private function updateEventViaPdo(string $username, string $eventUri, string $ics): void
    {
        (app(WgwCalendarBackendFactory::class)->calBackend())->updateCalendarObject(
            $this->resolveCalendarBackendId($username, 'default'),
            $eventUri,
            $ics,
        );
    }

    private function alertCount(): int
    {
        return Notification::query()->where('principal', 'bob')->where('action', 'alert_due')->count();
    }

    /**
     * @return list<int>
     */
    private function ids(CalendarObjectFacts $facts, string $kind, string $value = ''): array
    {
        return array_map('intval', $facts->objectIds($kind, $value)->orderBy('calendarobject_id')->pluck('calendarobject_id')->all());
    }
}
