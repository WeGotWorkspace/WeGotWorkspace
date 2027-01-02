<?php

declare(strict_types=1);

namespace Tests\Feature\Calendars;

use App\Dav\SabreServerFactory;
use App\Models\CalendarObject;
use App\Models\Principal;
use App\Services\Calendars\Availability\AvailabilityCalculator;
use App\Services\Calendars\Availability\AvailabilitySettings;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Calendars\CalendarInviteShowAs;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Sabre\DAV\Exception as SabreDavException;
use Sabre\HTTP\Request as SabreRequest;
use Sabre\HTTP\Response as SabreResponse;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Reader;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #1907 revision 2026-12-12: accepting an invite sets your own copy to
 * "Show as: Busy"; the organizer's event and a Team copy keep their own
 * "Show as", and a later organizer update does not flip your copy back.
 */
final class CalendarInviteShowAsTest extends WgwDatabaseTestCase
{
    use CalendarExtrasOverJmap;
    use CalendarsTestFixtures;

    private const START = '2030-01-15T10:00:00Z';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        Mail::fake();
    }

    public function test_accepting_sets_own_copy_busy_and_leaves_the_organizer_event_free(): void
    {
        $eventId = $this->bobInvitesCarol('default');
        $carolEventId = $this->carolEventId();
        $this->assertSame('free', $this->showAs('carol', $carolEventId), 'the copy arrives as the organizer sent it');

        $this->respondAsCarol('accepted');

        $this->assertSame('busy', $this->showAs('carol', $carolEventId));
        $this->assertSame('free', $this->showAs('bob', $eventId));
    }

    public function test_declining_or_tentative_keeps_show_as(): void
    {
        $this->bobInvitesCarol('default');
        $carolEventId = $this->carolEventId();

        $this->respondAsCarol('tentative');
        $this->assertSame('free', $this->showAs('carol', $carolEventId));
        $this->respondAsCarol('declined');
        $this->assertSame('free', $this->showAs('carol', $carolEventId));
    }

    public function test_the_invitee_may_set_an_accepted_copy_back_to_free(): void
    {
        $this->bobInvitesCarol('default');
        $carolEventId = $this->carolEventId();
        $this->respondAsCarol('accepted');

        $updated = $this->jmapAs('carol', [
            ['CalendarEvent/set', ['accountId' => 'carol', 'update' => [$carolEventId => ['freeBusyStatus' => 'free']]], 'c0'],
        ])->assertOk()->json('methodResponses.0.1.updated');
        $this->assertIsArray($updated);
        $this->assertArrayHasKey($carolEventId, $updated);

        $this->assertSame('free', $this->showAs('carol', $carolEventId));
    }

    public function test_an_organizer_update_does_not_flip_an_accepted_copy_back_to_free(): void
    {
        $eventId = $this->bobInvitesCarol('default');
        $carolEventId = $this->carolEventId();
        $this->respondAsCarol('accepted');

        // A significant change (new time) is delivered to Carol's copy.
        $this->jmapAs('bob', [
            ['CalendarEvent/set', ['accountId' => 'bob', 'update' => [$eventId => ['start' => '2030-01-15T11:00:00Z']]], 'c0'],
        ])->assertOk();

        $carol = $this->event('carol', $carolEventId);
        $this->assertStringStartsWith('2030-01-15T11:00:00', (string) $carol['start']);
        $this->assertSame('busy', $carol['freeBusyStatus'] ?? 'busy');
        $this->assertSame('free', $this->showAs('bob', $eventId));
    }

    public function test_an_unanswered_copy_follows_the_organizer(): void
    {
        $eventId = $this->bobInvitesCarol('default');
        $carolEventId = $this->carolEventId();

        $this->jmapAs('bob', [
            ['CalendarEvent/set', ['accountId' => 'bob', 'update' => [$eventId => [
                'start' => '2030-01-15T11:00:00Z',
                'freeBusyStatus' => 'busy',
            ]]], 'c0'],
        ])->assertOk();

        $this->assertSame('busy', $this->showAs('carol', $carolEventId));
    }

    public function test_team_event_stays_free_and_only_the_accepting_member_is_busy(): void
    {
        $team = $this->seedWgwGroup('principals/groups/studio', 'Studio');
        foreach (['bob', 'carol'] as $username) {
            $member = Principal::forUsername($username);
            $this->assertNotNull($member);
            $this->addPrincipalToGroup($team, $member);
        }
        app(UserCalendarCollectionsProvisioner::class)->ensureForGroupPrincipal('principals/groups/studio', 'Studio');
        config(['cache.stores.availability.path' => sys_get_temp_dir().'/wgw-availability-'.uniqid('', true)]);
        Cache::purge('availability');
        app(AvailabilitySettings::class)->setEnabled('bob', true);
        app(AvailabilitySettings::class)->setEnabled('carol', true);
        $teamCalendarId = CalendarCollectionUris::groupCalendarApiId('studio');
        $eventId = $this->bobInvitesCarol($teamCalendarId);
        $carolEventId = $this->carolEventId();
        $this->assertNotSame($eventId, $carolEventId);

        $this->respondAsCarol('accepted');

        $this->assertSame('busy', $this->showAs('carol', $carolEventId));
        $this->assertSame('free', $this->showAs('bob', $eventId), 'the Team copy keeps Show as: Free');
        $teamCopy = $this->teamObject();
        $this->assertStringContainsString('TRANSP:TRANSPARENT', $teamCopy);

        $week = (new \DateTimeImmutable('2030-01-14T00:00:00Z'))->getTimestamp();
        $carolBusy = app(AvailabilityCalculator::class)->busyPeriods('carol', [$week]);
        $bobBusy = app(AvailabilityCalculator::class)->busyPeriods('bob', [$week]);
        $this->assertNotNull($carolBusy);
        $this->assertNotNull($bobBusy);
        $this->assertSame(['2030-01-15T10:00:00Z'], array_column($carolBusy->periods(), 'start'));
        $this->assertSame([], $bobBusy->periods(), 'a Free Team event does not make the Team busy');
    }

    public function test_accepting_over_caldav_sets_own_copy_busy(): void
    {
        $eventId = $this->bobInvitesCarol('default');
        $copy = $this->carolCopy();
        $calendar = Reader::read((string) $copy->calendardata);
        $this->assertInstanceOf(VCalendar::class, $calendar);
        $this->assertSame('TRANSPARENT', (string) $calendar->VEVENT->TRANSP);
        foreach ($calendar->VEVENT->select('ATTENDEE') as $attendee) {
            if (stripos((string) $attendee->getValue(), 'carol') !== false) {
                $attendee['PARTSTAT'] = 'ACCEPTED';
            }
        }
        $accepted = $calendar->serialize();

        $status = $this->sabrePut('carol', '/calendars/carol/default/'.$copy->uri, $accepted);

        $this->assertContains($status, [201, 204]);
        $stored = (string) $this->carolCopy()->calendardata;
        $this->assertStringContainsString('TRANSP:OPAQUE', $stored);
        $this->assertStringNotContainsString('TRANSP:TRANSPARENT', $stored);
        $this->assertSame('free', $this->showAs('bob', $eventId));
    }

    public function test_accepting_an_invite_without_transp_is_left_alone(): void
    {
        $before = $this->inviteIcs('NEEDS-ACTION', null);
        $after = $this->inviteIcs('ACCEPTED', null);

        $this->assertNull(app(CalendarInviteShowAs::class)->stampAccepted('carol', $before, $after));
    }

    public function test_a_put_that_creates_an_accepted_invite_copy_is_set_busy(): void
    {
        $status = $this->sabrePut('carol', '/calendars/carol/default/new-accepted.ics', $this->inviteIcs('ACCEPTED', 'TRANSPARENT'));

        $this->assertContains($status, [201, 204]);
        $stored = (string) CalendarObject::query()->where('uri', 'new-accepted.ics')->firstOrFail()->calendardata;
        $this->assertStringContainsString('TRANSP:OPAQUE', $stored);
        $this->assertStringNotContainsString('TRANSP:TRANSPARENT', $stored);
    }

    private function inviteIcs(string $partstat, ?string $transp): string
    {
        $lines = [
            'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VEVENT',
            'UID:invite-copy-1@example.test', 'DTSTAMP:20300101T000000Z',
            'DTSTART:20300115T100000Z', 'DTEND:20300115T103000Z', 'SUMMARY:Office closed',
            'ORGANIZER;CN=Bob:mailto:bob@example.test',
            'ATTENDEE;CN=Carol;PARTSTAT='.$partstat.':mailto:carol@example.test',
        ];
        if ($transp !== null) {
            $lines[] = 'TRANSP:'.$transp;
        }
        array_push($lines, 'END:VEVENT', 'END:VCALENDAR');

        return implode("\r\n", $lines)."\r\n";
    }

    private function bobInvitesCarol(string $calendarId): string
    {
        $created = $this->jmapAs('bob', [
            ['CalendarEvent/set', ['accountId' => 'bob', 'create' => ['inv' => [
                'calendarIds' => [$calendarId => true],
                'title' => 'Office closed',
                'start' => self::START,
                'end' => '2030-01-15T10:30:00Z',
                'freeBusyStatus' => 'free',
                'participants' => [
                    'org' => ['@type' => 'Participant', 'email' => 'bob@example.test', 'name' => 'Bob', 'roles' => ['owner']],
                    'att1' => [
                        '@type' => 'Participant',
                        'email' => 'carol@example.test',
                        'name' => 'Carol',
                        'roles' => ['attendee'],
                        'expectReply' => true,
                        'participationStatus' => 'needs-action',
                    ],
                ],
            ]]], 'c0'],
        ])->assertOk();

        $eventId = (string) $created->json('methodResponses.0.1.created.inv.id');
        $this->assertNotSame('', $eventId);

        return $eventId;
    }

    private function respondAsCarol(string $status): void
    {
        $id = (string) $this->calendarExtrasAs('carol')->schedulingNotifications()
            ->assertSucceeded()
            ->json('list.0.id');
        $this->assertNotSame('', $id);
        $this->calendarExtrasAs('carol')->respond($id, ['participationStatus' => $status])
            ->assertSucceeded()
            ->assertJsonPath('participationStatus', $status);
    }

    private function carolEventId(): string
    {
        $id = (string) $this->calendarExtrasAs('carol')->schedulingNotifications()
            ->assertSucceeded()
            ->json('list.0.eventId');
        $this->assertNotSame('', $id);

        return $id;
    }

    private function carolCopy(): CalendarObject
    {
        $copy = CalendarObject::query()
            ->whereHas('calendar.instances', function ($query): void {
                $query->where('principaluri', 'principals/carol')->where('uri', 'default');
            })
            ->where('calendardata', 'like', '%Office closed%')
            ->first();
        $this->assertNotNull($copy);

        return $copy;
    }

    private function teamObject(): string
    {
        $object = CalendarObject::query()
            ->whereHas('calendar.instances', function ($query): void {
                $query->where('principaluri', 'principals/groups/studio');
            })
            ->first();
        $this->assertNotNull($object);

        return (string) $object->calendardata;
    }

    private function showAs(string $username, string $eventId): string
    {
        return (string) ($this->event($username, $eventId)['freeBusyStatus'] ?? 'busy');
    }

    /**
     * @return array<string, mixed>
     */
    private function event(string $username, string $eventId): array
    {
        $event = $this->jmapAs($username, [
            ['CalendarEvent/get', ['accountId' => $username, 'ids' => [$eventId]], 'c0'],
        ])->assertOk()->json('methodResponses.0.1.list.0');
        $this->assertIsArray($event);

        return $event;
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    private function jmapAs(string $username, array $methodCalls): TestResponse
    {
        return $this->asUser($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
            'methodCalls' => $methodCalls,
        ]);
    }

    private function asUser(string $username): self
    {
        return $this->withBearer($username === 'bob' ? $this->userBearerToken() : $this->issueBearerTokenFor($username));
    }

    private function sabrePut(string $username, string $path, string $body): int
    {
        $dataDir = sys_get_temp_dir().'/wgw-sabre-showas-'.uniqid('', true);
        mkdir($dataDir, 0775, true);
        config(['wgw.data_dir' => $dataDir]);
        $auth = 'Basic '.base64_encode($username.':secret');
        $_SERVER['HTTP_AUTHORIZATION'] = $auth;

        $server = app(SabreServerFactory::class)->create();
        $request = new SabreRequest('PUT', $path, ['Authorization' => $auth, 'Content-Type' => 'text/calendar'], $body);
        $request->setBaseUrl('/');
        $response = new SabreResponse;
        $server->httpRequest = $request;
        $server->httpResponse = $response;
        try {
            $server->invokeMethod($request, $response, false);
        } catch (SabreDavException $e) {
            return $e->getHTTPCode();
        }
        $status = $response->getStatus();

        return is_int($status) ? $status : 500;
    }
}
