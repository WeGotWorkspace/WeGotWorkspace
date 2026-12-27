<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Models\Principal;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\VapidPushService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Sabre\VObject\Reader;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * calendar.invite and calendar.rsvp keep references, not text (#3034, chunk
 * B3): a row stores the event's uid, usernames or the guest's email, the
 * reply and the dates; the bell and Web Push word it from the event as it is
 * now, as the reader may see it.
 */
final class CalendarSchedulingReferencesTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;

    private const SENTINEL = 'Sentinel-4b1a';

    private const START = '2030-01-15T10:00:00Z';

    private const END = '2030-01-15T10:30:00Z';

    private const START_FACT = '2030-01-15T10:00:00+00:00';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        Mail::fake();
        $this->seedDefaultCalendarFor('alice');
        // Users here invite each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    public function test_invite_and_rsvp_rows_hold_no_event_text_or_names(): void
    {
        Principal::query()->where('uri', 'principals/bob')->update(['displayname' => 'Bob '.self::SENTINEL]);
        Principal::query()->where('uri', 'principals/carol')->update(['displayname' => 'Carol '.self::SENTINEL]);
        $uid = $this->uidOf('bob', $this->invite('bob', 'default', 'Standup '.self::SENTINEL, ['carol'], 'Room '.self::SENTINEL));
        $this->reply('carol', $uid, 'accepted');

        $invite = $this->row('carol', 'invite');
        $rsvp = $this->row('bob', 'rsvp');
        foreach ([$invite, $rsvp] as $row) {
            $this->assertStringNotContainsString(
                strtolower(self::SENTINEL),
                strtolower(json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR)),
                $row->action.' row',
            );
            $this->assertNull($row->body);
            $this->assertIsArray($row->data);
            foreach (['actor', 'summary', 'location'] as $key) {
                $this->assertArrayNotHasKey($key, $row->data);
            }
            $this->assertSame($uid, $row->data['uid'] ?? null);
        }
        $this->assertSame('bob', $invite->data['organizerUsername'] ?? null);
        $this->assertSame('carol', $rsvp->data['attendee'] ?? null);
        $this->assertSame('accepted', $rsvp->data['participationStatus'] ?? null);
    }

    public function test_the_bell_and_push_show_the_same_text_as_before(): void
    {
        $uid = $this->uidOf('bob', $this->invite('bob', 'default', 'Standup', ['carol'], 'Room 4'));
        $this->reply('carol', $uid, 'accepted');

        $invite = $this->inbox('carol')[0];
        $this->assertSame('Bob invited you to Standup', $invite['title']);
        $this->assertStringContainsString('15 Jan', (string) $invite['body']);
        $this->assertStringContainsString('10:00', (string) $invite['body']);
        $this->assertStringEndsWith(' · Room 4', (string) $invite['body']);
        $this->assertSame('Bob', $invite['data']['actor']);
        $this->assertSame('Standup', $invite['data']['summary']);

        $rsvp = $this->inbox('bob')[0];
        $this->assertSame('Carol accepted Standup', $rsvp['title']);
        $this->assertStringContainsString('15 Jan', (string) $rsvp['body']);

        $push = app(VapidPushService::class)->pushPayload($this->row('carol', 'invite'));
        $this->assertSame('Bob invited you to Standup', $push['title']);
        $this->assertSame($invite['body'], $push['body']);
    }

    public function test_a_renamed_event_shows_its_current_title(): void
    {
        $eventId = $this->invite('bob', 'default', 'Standup', ['carol']);
        $uid = $this->uidOf('bob', $eventId);
        $this->reply('carol', $uid, 'accepted');
        $this->jmapAs('bob', [['CalendarEvent/set', ['accountId' => 'bob', 'update' => [
            $eventId => ['title' => 'Retro'],
        ]], 'c0']])->assertOk();

        $this->assertSame('Carol accepted Retro', $this->inbox('bob')[0]['title']);
    }

    public function test_a_local_attendee_is_named_by_their_account_not_the_event(): void
    {
        $uid = $this->uidOf('bob', $this->invite('bob', 'default', 'Standup', ['carol']));
        $this->reply('carol', $uid, 'declined');
        Principal::query()->where('uri', 'principals/carol')->update(['displayname' => 'Caroline']);

        $this->assertSame('Caroline declined Standup', $this->inbox('bob')[0]['title']);
    }

    public function test_a_deleted_event_shows_the_neutral_line(): void
    {
        $uid = $this->uidOf('bob', $this->invite('bob', 'default', 'Standup', ['carol']));
        $this->reply('carol', $uid, 'accepted');
        CalendarObject::query()->where('uid', $uid)->delete();

        $rsvp = $this->inbox('bob')[0];
        $this->assertSame('Calendar RSVP update', $rsvp['title']);
        $this->assertNull($rsvp['data']);
        $invite = $this->inbox('carol')[0];
        $this->assertSame('Calendar invitation', $invite['title']);
        $this->assertNull($invite['data']);
    }

    public function test_an_rsvp_on_a_team_calendar_reads_as_before(): void
    {
        $team = $this->seedWgwGroup('principals/groups/team', 'Team');
        foreach (['bob', 'alice'] as $username) {
            $principal = Principal::forUsername($username);
            $this->assertNotNull($principal);
            $this->addPrincipalToGroup($team, $principal);
        }
        $calendarId = CalendarCollectionUris::groupCalendarApiId('team');
        $this->jmapAs('bob', [['Calendar/get', ['accountId' => 'bob', 'ids' => [$calendarId]], 'c0']])->assertOk();
        $uid = $this->uidOf('bob', $this->invite('bob', $calendarId, 'Team planning', ['alice']));
        $this->reply('alice', $uid, 'accepted');

        $this->assertSame('Alice accepted Team planning', $this->inbox('bob')[0]['title']);
    }

    public function test_an_rsvp_on_a_calendar_shared_with_write_access_reads_as_before(): void
    {
        $this->jmapAs('carol', [['Calendar/set', ['accountId' => 'carol', 'create' => ['c' => [
            'id' => 'carol-team', 'name' => 'carol-team', 'shareWith' => ['bob' => ['mayWriteAll' => true]],
        ]]], 'c0']])->assertOk();
        $calendarId = (int) CalendarInstance::query()->where('principaluri', 'principals/carol')
            ->where('uri', 'carol-team')->value('calendarid');
        $shared = (string) CalendarInstance::query()->where('principaluri', 'principals/bob')
            ->where('calendarid', $calendarId)->value('uri');
        $uid = $this->uidOf('bob', $this->invite('bob', $shared, 'Shared planning', ['alice']));
        $this->reply('alice', $uid, 'tentative');

        $this->assertSame('Alice tentatively accepted Shared planning', $this->inbox('bob')[0]['title']);
    }

    /** The share ends: the organizer's event is out of the reader's reach, so the neutral line. */
    public function test_an_rsvp_whose_write_share_ended_shows_the_neutral_line(): void
    {
        $this->jmapAs('carol', [['Calendar/set', ['accountId' => 'carol', 'create' => ['c' => [
            'id' => 'carol-team', 'name' => 'carol-team', 'shareWith' => ['bob' => ['mayWriteAll' => true]],
        ]]], 'c0']])->assertOk();
        $calendarId = (int) CalendarInstance::query()->where('principaluri', 'principals/carol')
            ->where('uri', 'carol-team')->value('calendarid');
        $shared = (string) CalendarInstance::query()->where('principaluri', 'principals/bob')
            ->where('calendarid', $calendarId)->value('uri');
        $uid = $this->uidOf('bob', $this->invite('bob', $shared, 'Shared planning', ['alice']));
        $this->reply('alice', $uid, 'tentative');
        $this->assertSame('Alice tentatively accepted Shared planning', $this->inbox('bob')[0]['title']);

        CalendarInstance::query()->where('principaluri', 'principals/bob')->where('calendarid', $calendarId)->delete();

        $item = $this->inbox('bob')[0];
        $this->assertSame('Calendar RSVP update', $item['title']);
        $this->assertNull($item['data']);
    }

    public function test_an_invite_the_invitee_moved_to_a_team_calendar_still_reads_as_before(): void
    {
        $team = $this->seedWgwGroup('principals/groups/team', 'Team');
        $carol = Principal::forUsername('carol');
        $this->assertNotNull($carol);
        $this->addPrincipalToGroup($team, $carol);
        $calendarId = CalendarCollectionUris::groupCalendarApiId('team');
        $this->jmapAs('carol', [['Calendar/get', ['accountId' => 'carol', 'ids' => [$calendarId]], 'c0']])->assertOk();
        $uid = $this->uidOf('bob', $this->invite('bob', 'default', 'Standup', ['carol']));

        $teamCalendar = (int) CalendarInstance::query()->where('principaluri', 'principals/groups/team')
            ->where('uri', 'team')->value('calendarid');
        $carolCalendars = CalendarInstance::query()->where('principaluri', 'principals/carol')->pluck('calendarid');
        CalendarObject::query()->where('uid', $uid)->whereIn('calendarid', $carolCalendars)
            ->update(['calendarid' => $teamCalendar]);

        $this->assertSame('Bob invited you to Standup', $this->inbox('carol')[0]['title']);
    }

    public function test_a_reply_to_a_renamed_occurrence_shows_the_occurrence_title(): void
    {
        $eventId = $this->invite('bob', 'default', 'Series', ['carol']);
        $uid = $this->uidOf('bob', $eventId);
        $object = CalendarObject::query()->where('uid', $uid)->whereIn(
            'calendarid',
            CalendarInstance::query()->where('principaluri', 'principals/bob')->pluck('calendarid'),
        )->firstOrFail();
        $calendar = Reader::read((string) $object->calendardata);
        $master = $calendar->VEVENT;
        $override = clone $master;
        $override->{'RECURRENCE-ID'} = '20300116T100000Z';
        $override->DTSTART = '20300116T100000Z';
        $override->DTEND = '20300116T103000Z';
        $override->SUMMARY = 'Renamed occurrence';
        unset($override->RRULE);
        $calendar->add($override);
        $object->update(['calendardata' => $calendar->serialize()]);
        $this->externalRsvpRow($uid, 'carol', '2030-01-16T10:00:00+00:00');
        $this->externalRsvpRow($uid, 'dave', self::START_FACT);
        // The same instant written with another offset finds the same occurrence.
        $this->externalRsvpRow($uid, 'erin', '2030-01-16T11:00:00+01:00');
        // Another instant on the same day does not.
        $this->externalRsvpRow($uid, 'frank', '2030-01-16T10:00:00+01:00');

        $titles = array_column($this->inbox('bob'), 'title');
        $this->assertContains('Carol accepted Renamed occurrence', $titles);
        $this->assertContains('dave accepted Series', $titles);
        $this->assertContains('erin accepted Renamed occurrence', $titles);
        $this->assertNotContains('frank accepted Renamed occurrence', $titles);
    }

    public function test_an_external_guest_is_named_by_the_events_cn_else_the_email(): void
    {
        $uid = $this->uidOf('bob', $this->invite('bob', 'default', 'Guest sync', [
            'guest@elsewhere.test' => 'Gerda Guest',
            'other@elsewhere.test' => null,
        ]));
        foreach (['guest@elsewhere.test', 'other@elsewhere.test'] as $email) {
            $this->externalRsvpRow($uid, $email);
        }

        $titles = array_column($this->inbox('bob'), 'title');
        $this->assertContains('Gerda Guest accepted Guest sync', $titles);
        $this->assertContains('other@elsewhere.test accepted Guest sync', $titles);
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $uid = $this->uidOf('bob', $this->invite('bob', 'default', 'Standup', ['carol']));
        $this->row('carol', 'invite')->update(['data' => [
            'actor' => 'Bob', 'summary' => 'Title back then', 'start' => null, 'end' => null, 'location' => null,
        ]]);

        $this->assertSame('Bob invited you to Title back then', $this->inbox('carol')[0]['title']);
        $this->assertNotSame('', $uid);
    }

    /**
     * @param  array<int|string, string|null>  $attendees  usernames, or email => CN
     */
    private function invite(string $organizer, string $calendarId, string $title, array $attendees, ?string $location = null): string
    {
        $participants = ['org' => ['@type' => 'Participant', 'email' => $organizer.'@example.test', 'roles' => ['owner']]];
        foreach ($attendees as $key => $value) {
            $email = is_string($key) ? $key : $value.'@example.test';
            $participants['a'.count($participants)] = [
                '@type' => 'Participant',
                'email' => $email,
                ...(is_string($key) && $value !== null ? ['name' => $value] : []),
                'roles' => ['attendee'],
                'expectReply' => true,
                'participationStatus' => 'needs-action',
            ];
        }
        $event = [
            'calendarIds' => [$calendarId => true],
            'title' => $title,
            'start' => self::START,
            'end' => self::END,
            'participants' => $participants,
        ];
        if ($location !== null) {
            $event['locations'] = ['l' => ['@type' => 'Location', 'name' => $location]];
        }
        $id = (string) $this->jmapAs($organizer, [['CalendarEvent/set', ['accountId' => $organizer, 'create' => ['e' => $event]], 'c0']])
            ->assertOk()->json('methodResponses.0.1.created.e.id');
        $this->assertNotSame('', $id);

        return $id;
    }

    private function reply(string $attendee, string $uid, string $status): void
    {
        $calendars = CalendarInstance::query()->where('principaluri', 'principals/'.$attendee)->pluck('calendarid');
        $copy = CalendarObject::query()->where('uid', $uid)->whereIn('calendarid', $calendars)->first();
        $this->assertNotNull($copy);
        $this->jmapAs($attendee, [['CalendarEvent/set', ['accountId' => $attendee, 'update' => [
            pathinfo((string) $copy->uri, PATHINFO_FILENAME) => ['participants' => [
                'org' => ['@type' => 'Participant', 'email' => 'bob@example.test', 'roles' => ['owner']],
                'att' => [
                    '@type' => 'Participant',
                    'email' => $attendee.'@example.test',
                    'roles' => ['attendee'],
                    'participationStatus' => $status,
                ],
            ]],
        ]], 'c0']])->assertOk();
    }

    private function externalRsvpRow(string $uid, string $email, string $start = self::START): void
    {
        Notification::query()->create([
            'id' => (string) Str::ulid(),
            'principal' => 'bob',
            'event_id' => (string) Str::ulid(),
            'domain' => 'calendar',
            'action' => 'rsvp',
            'data' => [
                'attendee' => $email, 'uid' => $uid, 'participationStatus' => 'accepted',
                'start' => $start, 'end' => self::END,
            ],
            'title' => 'Calendar RSVP update',
            'body' => null,
            'navigate' => '/calendar',
            'tag' => 'calendar.rsvp:'.$uid.':'.$email,
            'dedupe_key' => 'bob:calendar.rsvp:'.$uid.':'.$email,
            'created_at' => Carbon::now(),
        ]);
    }

    private function uidOf(string $username, string $eventId): string
    {
        $uid = (string) $this->jmapAs($username, [['CalendarEvent/get', ['accountId' => $username, 'ids' => [$eventId]], 'c0']])
            ->assertOk()->json('methodResponses.0.1.list.0.uid');
        $this->assertNotSame('', $uid);

        return $uid;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(string $username): array
    {
        $this->app->forgetScopedInstances();

        return $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list');
    }

    private function row(string $principal, string $action): Notification
    {
        $this->app->forgetScopedInstances();
        $row = Notification::query()->where('principal', $principal)->where('action', $action)->orderByDesc('id')->first();
        $this->assertNotNull($row);

        return $row;
    }

    private function asUser(string $username)
    {
        return $this->withBearer($username === 'bob' ? $this->userBearerToken() : $this->issueBearerTokenFor($username));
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
}
