<?php

declare(strict_types=1);

namespace Tests\Feature\Dav;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Dav\Storage\DavPayloadCodec;
use App\Models\Addressbook;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Contacts\CardKindIndex;
use App\Services\Contacts\ContactCardKindFilter;
use App\Services\Notify\AlertDueScheduler;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Support\Facades\Artisan;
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

    public function test_a_room_on_another_origin_is_indexed_and_left_to_the_reader(): void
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

    public function test_alarm_meet_and_task_lookups_survive_an_unreadable_blob(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $start = $now->modify('+15 minutes')->format('Ymd\THis\Z');
        $href = self::ORIGIN.'/meet/meetings/'.self::ROOM;
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            ."BEGIN:VEVENT\r\nUID:sealed-event\r\nDTSTART:{$start}\r\nDURATION:PT1H\r\nSUMMARY:Call\r\nCONFERENCE;VALUE=URI:{$href}\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\n"
            ."BEGIN:VTODO\r\nUID:sealed-second-uid\r\nSUMMARY:Follow up\r\nEND:VTODO\r\n"
            ."END:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'sealed.ics', $ics);
        $facts = app(CalendarObjectFacts::class);
        $facts->refresh();
        $id = (int) CalendarObject::query()->where('uri', 'sealed.ics')->value('id');

        // As encryption at rest would: the blob is unreadable, the etag stays.
        $this->makeUnreadable('calendarobjects', 'calendardata', $id);
        $this->assertSame(0, $facts->refresh());

        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::ALARM));
        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::MEET_ROOM, self::ROOM));
        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::UID, 'sealed-second-uid'));
    }

    public function test_the_contact_kind_filter_survives_an_unreadable_blob(): void
    {
        $bookId = (int) Addressbook::query()->where('principaluri', 'principals/bob')->firstOrFail()->id;
        $this->seedCardViaPdo('bob', 'team.vcf', "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:urn:uuid:team\r\nKIND:group\r\nFN:Team\r\nEND:VCARD\r\n");
        $filter = app(ContactCardKindFilter::class);
        $this->assertSame(['team'], $filter->keep($bookId, ['team'], 'group'));

        $this->makeUnreadable('cards', 'carddata', $this->cardId('team.vcf'));
        $this->assertSame(['team'], $filter->keep($bookId, ['team'], 'group'));
    }

    public function test_the_group_member_backfill_skips_an_unreadable_card_and_repairs_the_rest(): void
    {
        $janeUid = 'c4cf6038-5da0-41be-9c2d-d8cb9b4af90f';
        $this->seedCardViaPdo('bob', 'sealed.vcf', "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sealed\r\nUID:sealed\r\nEND:VCARD\r\n");
        $this->seedCardViaPdo('bob', 'friends-group.vcf', "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Friends\r\n"
            ."X-ADDRESSBOOKSERVER-KIND:group\r\nX-ADDRESSBOOKSERVER-MEMBER:urn:uuid:\"urn:uuid:{$janeUid}\"\r\nUID:friends-group\r\nEND:VCARD\r\n");
        $sealedId = $this->cardId('sealed.vcf');
        $groupId = $this->cardId('friends-group.vcf');
        $sealed = $this->makeUnreadable('cards', 'carddata', $sealedId);
        $db = DB::connection('wgw');
        $sealedEtag = (string) $db->table('cards')->where('id', $sealedId)->value('etag');

        $this->assertSame(0, Artisan::call('wgw:contacts:sanitize-group-member-uris'));

        $this->assertSame($sealed, $db->table('cards')->where('id', $sealedId)->value('carddata'));
        $this->assertSame($sealedEtag, (string) $db->table('cards')->where('id', $sealedId)->value('etag'));
        $group = (string) $db->table('cards')->where('id', $groupId)->value('carddata');
        $this->assertStringContainsString('X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:'.$janeUid, $group);
        $this->assertStringNotContainsString('"urn:uuid:', $group);
    }

    public function test_a_refresh_reads_every_stale_object_however_many(): void
    {
        $calendarId = (int) $this->resolveCalendarBackendId('bob', 'default')[0];
        $rows = [];
        for ($n = 1; $n <= 2101; $n++) {
            $data = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:bulk-{$n}\r\nSUMMARY:Bulk\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
            $rows[] = [
                'calendarid' => $calendarId, 'uri' => "bulk-{$n}.ics", 'uid' => "bulk-{$n}", 'componenttype' => 'VTODO',
                'calendardata' => $data, 'etag' => md5($data), 'size' => strlen($data), 'lastmodified' => 1,
            ];
        }
        $db = DB::connection('wgw');
        $db->transaction(static function () use ($db, $rows): void {
            foreach ($rows as $row) {
                $db->table('calendarobjects')->insert($row);
            }
        });
        $facts = app(CalendarObjectFacts::class);

        $this->assertSame(2101, $facts->refresh($calendarId));
        $last = (int) CalendarObject::query()->where('uri', 'bulk-2101.ics')->value('id');
        $this->assertSame([$last], $this->ids($facts, CalendarObjectFacts::UID, 'bulk-2101'));
    }

    public function test_a_kind_refresh_reads_every_stale_card_however_many(): void
    {
        $bookId = (int) Addressbook::query()->where('principaluri', 'principals/bob')->firstOrFail()->id;
        $db = DB::connection('wgw');
        $db->transaction(static function () use ($db, $bookId): void {
            for ($n = 1; $n <= 401; $n++) {
                $kind = $n === 401 ? "KIND:group\r\n" : '';
                $data = "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:bulk-{$n}\r\n{$kind}FN:Bulk {$n}\r\nEND:VCARD\r\n";
                $db->table('cards')->insert([
                    'addressbookid' => $bookId, 'uri' => "bulk-{$n}.vcf", 'carddata' => $data,
                    'etag' => md5($data), 'size' => strlen($data), 'lastmodified' => 1,
                ]);
            }
        });

        $this->assertSame(401, app(CardKindIndex::class)->refresh($bookId));
        $this->assertSame(['bulk-401'], app(ContactCardKindFilter::class)->keep($bookId, ['bulk-400', 'bulk-401'], 'group'));
    }

    public function test_a_uid_repeated_by_a_recurrence_override_is_one_fact(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            ."BEGIN:VEVENT\r\nUID:weekly\r\nDTSTART:20300301T100000Z\r\nDURATION:PT1H\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:Weekly\r\nEND:VEVENT\r\n"
            ."BEGIN:VEVENT\r\nUID:weekly\r\nRECURRENCE-ID:20300308T100000Z\r\nDTSTART:20300308T110000Z\r\nDURATION:PT1H\r\nSUMMARY:Moved\r\nEND:VEVENT\r\n"
            ."END:VCALENDAR\r\n";
        $this->seedEventViaPdo('bob', 'weekly.ics', $ics);
        $facts = app(CalendarObjectFacts::class);
        $facts->refresh();

        $id = (int) CalendarObject::query()->where('uri', 'weekly.ics')->value('id');
        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::UID, 'weekly'));
    }

    public function test_a_long_x_name_kind_is_stored(): void
    {
        $bookId = (int) Addressbook::query()->where('principaluri', 'principals/bob')->firstOrFail()->id;
        $kind = 'x-'.str_repeat('k', 40);
        $this->seedCardViaPdo('bob', 'odd.vcf', "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:urn:uuid:odd\r\nKIND:{$kind}\r\nFN:Odd\r\nEND:VCARD\r\n");

        $this->assertSame(1, app(CardKindIndex::class)->refresh($bookId));
        $this->assertSame($kind, DB::connection('wgw')->table('card_kinds')->value('kind'));
        $this->assertSame([], app(ContactCardKindFilter::class)->keep($bookId, ['odd'], 'group'));
    }

    public function test_an_object_written_during_a_refresh_gets_the_facts_of_its_new_data(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'racing.ics', $this->eventIcs($now, alarm: false));
        $written = false;
        // Another writer saves the object right after this refresh read it.
        DB::connection('wgw')->listen(function ($query) use (&$written, $now): void {
            if (! $written && str_contains($query->sql, 'calendardata') && str_starts_with(strtolower($query->sql), 'select')) {
                $written = true;
                $this->updateEventViaPdo('bob', 'racing.ics', $this->eventIcs($now, alarm: true));
            }
        });
        $facts = app(CalendarObjectFacts::class);
        $facts->refresh();

        $this->assertTrue($written);
        $id = (int) CalendarObject::query()->where('uri', 'racing.ics')->value('id');
        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::ALARM));
        $this->assertSame(
            (string) CalendarObject::query()->whereKey($id)->value('etag'),
            (string) DB::connection('wgw')->table('calendarobject_fact_state')->where('calendarobject_id', $id)->value('etag'),
        );
    }

    public function test_an_object_with_a_null_etag_is_indexed_once(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'no-etag.ics', $this->eventIcs($now, alarm: true));
        $db = DB::connection('wgw');
        if ($db->getDriverName() === 'sqlite') {
            // Sabre's SQLite bundle marks etag NOT NULL; MySQL leaves it nullable.
            $sql = (string) $db->selectOne("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'calendarobjects'")->sql;
            $this->assertStringContainsString('etag text NOT NULL', $sql);
            $db->statement('PRAGMA foreign_keys = OFF');
            $db->statement('ALTER TABLE calendarobjects RENAME TO calendarobjects_notnull');
            $db->statement(str_replace('etag text NOT NULL', 'etag text', $sql));
            $db->statement('INSERT INTO calendarobjects SELECT * FROM calendarobjects_notnull');
            $db->statement('DROP TABLE calendarobjects_notnull');
            $db->statement('PRAGMA foreign_keys = ON');
        }
        $db->table('calendarobjects')->where('uri', 'no-etag.ics')->update(['etag' => null]);
        $facts = app(CalendarObjectFacts::class);

        $this->assertSame(1, $facts->refresh());
        $this->assertSame(0, $facts->refresh());
        $id = (int) CalendarObject::query()->where('uri', 'no-etag.ics')->value('id');
        $this->assertSame([$id], $this->ids($facts, CalendarObjectFacts::ALARM));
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

    public function test_the_previous_releases_updater_process_can_run_the_backfills(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $this->seedEventViaPdo('bob', 'before.ics', $this->eventIcs($now, alarm: true));
        $this->seedCardViaPdo('bob', 'team.vcf', "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:urn:uuid:team\r\nKIND:group\r\nFN:Team\r\nEND:VCARD\r\n");
        $db = DB::connection('wgw');
        foreach (['calendarobject_facts', 'calendarobject_fact_state', 'card_kinds', 'calendarobject_alarm_checks', 'card_search_text'] as $table) {
            $db->table($table)->delete();
        }

        // The old updater migrates in its own process, which booted 0.1.138's
        // providers: the payload codec is not bound there (#3189). Each
        // migration is run with the codec unbound, so each guards itself.
        foreach (['2026_12_23_001100_wgw_create_dav_object_facts', '2026_12_24_001100_wgw_create_calendarobject_alarm_checks', '2026_12_25_001100_wgw_create_card_search_text'] as $name) {
            unset($this->app[DavPayloadCodec::class]);
            $this->assertFalse($this->app->bound(DavPayloadCodec::class));
            $migration = require base_path('database/migrations/wgw/'.$name.'.php');
            $migration->up();
        }

        $id = (int) CalendarObject::query()->where('uri', 'before.ics')->value('id');
        $this->assertSame([$id], $this->ids(app(CalendarObjectFacts::class), CalendarObjectFacts::ALARM));
        $this->assertSame('group', $db->table('card_kinds')->value('kind'));
        $this->assertSame(1, $db->table('card_search_text')->count());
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

    private function cardId(string $uri): int
    {
        return (int) DB::connection('wgw')->table('cards')->where('uri', $uri)->value('id');
    }

    private function makeUnreadable(string $table, string $column, int $id): string
    {
        $sealed = 'ENC:'.base64_encode(random_bytes(64));
        DB::connection('wgw')->table($table)->where('id', $id)->update([$column => $sealed]);

        return $sealed;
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
