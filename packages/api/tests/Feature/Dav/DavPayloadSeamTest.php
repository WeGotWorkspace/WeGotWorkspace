<?php

declare(strict_types=1);

namespace Tests\Feature\Dav;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Dav\Storage\DavPayloadCodec;
use App\Models\Addressbook;
use App\Models\CalendarObject;
use App\Models\Card;
use App\Models\Notification;
use App\Services\Contacts\ContactCardKindFilter;
use App\Services\Notify\AlertDueScheduler;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Support\Facades\DB;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\CollectionMetadataStateAssertions;
use Tests\Support\ContactsTestFixtures;
use Tests\Support\Dav\MarkedDavPayloadCodec;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Calendar, card and scheduling data goes in and out of storage through one
 * seam (#3037). With a codec that marks what it stores, every path below
 * must write the marked form and read the plain one: a path around the seam
 * either stores plain text or fails to parse what it reads.
 */
final class DavPayloadSeamTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use CollectionMetadataStateAssertions;
    use ContactsTestFixtures;
    use TasksTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->setUpContactsFixtures();
        $this->seedDefaultAddressBookFor('bob');
        $this->seedInboxTaskListFor('bob');
        $this->setUpDavServer();
        $this->app->instance(DavPayloadCodec::class, new MarkedDavPayloadCodec);
    }

    public function test_caldav_put_get_multiget_and_query_go_through_the_seam(): void
    {
        $ics = $this->eventIcs('seam-event', 'Seam planning');
        $this->assertContains($this->davRequest('bob', 'PUT', '/calendars/bob/default/seam-event.ics', $ics, ['Content-Type' => 'text/calendar'])['status'], [201, 204]);
        $this->assertSealed('calendarobjects', 'calendardata', 'seam-event.ics');

        $get = $this->davRequest('bob', 'GET', '/calendars/bob/default/seam-event.ics');
        $this->assertSame(200, $get['status']);
        $this->assertStringContainsString('SUMMARY:Seam planning', $get['body']);

        $multiget = $this->davRequest('bob', 'REPORT', '/calendars/bob/default/', <<<'XML'
<?xml version="1.0" encoding="utf-8"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-data/></d:prop>
  <d:href>/calendars/bob/default/seam-event.ics</d:href>
</c:calendar-multiget>
XML, ['Depth' => '1', 'Content-Type' => 'application/xml']);
        $this->assertSame(207, $multiget['status']);
        $this->assertStringContainsString('SUMMARY:Seam planning', $multiget['body']);

        $query = $this->davRequest('bob', 'REPORT', '/calendars/bob/default/', <<<'XML'
<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/></d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:prop-filter name="SUMMARY"><c:text-match>planning</c:text-match></c:prop-filter>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>
XML, ['Depth' => '1', 'Content-Type' => 'application/xml']);
        $this->assertSame(207, $query['status']);
        $this->assertStringContainsString('seam-event.ics', $query['body']);

        $object = CalendarObject::query()->where('uri', 'seam-event.ics')->firstOrFail();
        $this->assertStringContainsString('SUMMARY:Seam planning', (string) $object->calendardata);
    }

    public function test_a_rest_task_create_and_update_go_through_the_seam(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $listId = (string) $this->withBearer($token)->getJson('/api/v1/tasks/tasklists')->assertOk()->json('list.0.id');
        $created = $this->withBearer($token)->postJson('/api/v1/tasks/items', [
            'taskListIds' => [$listId => true],
            'title' => 'Sealed task',
        ])->assertCreated();
        $id = (string) $created->json('id');
        $uri = (string) CalendarObject::query()->where('componenttype', 'VTODO')->latest('id')->value('uri');
        $this->assertSealed('calendarobjects', 'calendardata', $uri);

        $this->withBearer($token)->getJson('/api/v1/tasks/items/'.$id)->assertOk()->assertJsonPath('title', 'Sealed task');
        $etag = (string) $this->withBearer($token)->getJson('/api/v1/tasks/items/'.$id)->headers->get('ETag');
        $this->withBearer($token)->patchJson('/api/v1/tasks/items/'.$id, ['title' => 'Renamed task'], ['If-Match' => $etag])->assertOk();
        $this->assertSealed('calendarobjects', 'calendardata', $uri);
        $this->withBearer($token)->getJson('/api/v1/tasks/items/'.$id)->assertOk()->assertJsonPath('title', 'Renamed task');
    }

    public function test_the_alarm_index_reads_through_the_seam(): void
    {
        $now = new DateTimeImmutable('2026-09-12T12:00:00Z', new DateTimeZone('UTC'));
        $start = $now->modify('+15 minutes')->format('Ymd\THis\Z');
        $end = $now->modify('+75 minutes')->format('Ymd\THis\Z');
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:sealed-alarm\r\nSUMMARY:Standup\r\nDTSTART:{$start}\r\nDTEND:{$end}\r\n"
            ."BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->davRequest('bob', 'PUT', '/calendars/bob/default/sealed-alarm.ics', $ics, ['Content-Type' => 'text/calendar']);

        app(AlertDueScheduler::class)->scan($now);

        $this->assertSame(1, Notification::query()->where('principal', 'bob')->where('action', 'alert_due')->count());
    }

    public function test_carddav_put_get_and_the_kind_index_go_through_the_seam(): void
    {
        $vcard = "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:urn:uuid:sealed-group\r\nKIND:group\r\nFN:Sealed friends\r\nEND:VCARD\r\n";
        $this->assertContains($this->davRequest('bob', 'PUT', '/addressbooks/bob/default/sealed-group.vcf', $vcard, ['Content-Type' => 'text/vcard'])['status'], [201, 204]);
        $this->assertSealed('cards', 'carddata', 'sealed-group.vcf');

        $get = $this->davRequest('bob', 'GET', '/addressbooks/bob/default/sealed-group.vcf');
        $this->assertSame(200, $get['status']);
        $this->assertStringContainsString('FN:Sealed friends', $get['body']);

        $card = Card::query()->where('uri', 'sealed-group.vcf')->firstOrFail();
        $this->assertStringContainsString('FN:Sealed friends', (string) $card->carddata);

        $bookId = (int) Addressbook::query()->where('principaluri', 'principals/bob')->firstOrFail()->id;
        $this->assertSame(['sealed-group'], app(ContactCardKindFilter::class)->keep($bookId, ['sealed-group'], 'group'));
    }

    public function test_scheduling_objects_go_through_the_seam(): void
    {
        $backend = app(WgwCalendarBackendFactory::class)->calBackend();
        $ics = $this->eventIcs('sealed-invite', 'Sealed invite');
        $backend->createSchedulingObject('principals/bob', 'sealed-invite.ics', $ics);
        $this->assertSealed('schedulingobjects', 'calendardata', 'sealed-invite.ics');

        $one = $backend->getSchedulingObject('principals/bob', 'sealed-invite.ics');
        $this->assertIsArray($one);
        $this->assertSame($ics, $one['calendardata']);
        $all = $backend->getSchedulingObjects('principals/bob');
        $this->assertSame([$ics], array_column($all, 'calendardata'));
    }

    private function assertSealed(string $table, string $column, string $uri): void
    {
        $raw = DB::connection('wgw')->table($table)->where('uri', $uri)->value($column);
        $this->assertIsString($raw, "{$table} {$uri} has no row");
        $this->assertStringStartsWith(MarkedDavPayloadCodec::MARK, $raw, "{$table} {$uri} was stored around the seam");
    }

    private function eventIcs(string $uid, string $summary): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//WGW//Seam test//EN\r\nBEGIN:VEVENT\r\nUID:{$uid}\r\nDTSTAMP:20300101T000000Z\r\nSUMMARY:{$summary}\r\nDTSTART:20300301T100000Z\r\nDTEND:20300301T110000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    }
}
