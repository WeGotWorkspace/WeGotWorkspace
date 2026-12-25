<?php

declare(strict_types=1);

namespace Tests\Feature\Notify;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\Notification;
use App\Models\Principal;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Notify\VapidPushService;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * meet.started keeps references, not text (#3034, chunk B1): the row stores
 * the room, its channel, the reservation event's uid and the starter's
 * username; the bell and Web Push word it from the channel and the account as
 * they are now, as the reader may see them.
 */
final class MeetNotificationReferencesTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;

    private const ORIGIN = 'https://workspace.test';

    private const ROOM = 'abcd-efgh-jklm';

    private const SENTINEL = 'Sentinel-9d2e';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        config(['app.url' => self::ORIGIN]);
        $this->seedSharedTeamForEveryone();
    }

    /**
     * The channel's name is checked by key, not by the sentinel: the channel
     * id is a slug of its name, and that id is the reference.
     */
    public function test_a_meet_row_holds_no_text_from_the_channel_or_the_starter(): void
    {
        Principal::query()->where('uri', 'principals/alice')->update(['displayname' => 'Alice '.self::SENTINEL]);
        $channelId = $this->meetingChannel('Standup');
        $this->start('alice', $channelId);

        $rows = Notification::query()->where('action', 'started')->get();
        $this->assertCount(2, $rows);
        foreach ($rows as $row) {
            $this->assertStringNotContainsString(
                strtolower(self::SENTINEL),
                strtolower(json_encode(DB::table('notifications')->where('id', $row->id)->first(), JSON_THROW_ON_ERROR)),
                'row for '.$row->principal,
            );
            $this->assertSame('A meeting started', $row->title);
            $this->assertNull($row->body);
            $this->assertIsArray($row->data);
            $this->assertArrayNotHasKey('actor', $row->data);
            $this->assertArrayNotHasKey('roomName', $row->data);
            $this->assertSame('alice', $row->data['actorUsername'] ?? null);
            $this->assertSame($channelId, $row->data['room'] ?? null);
            $this->assertSame($channelId, $row->data['channelUri'] ?? null);
        }
    }

    public function test_the_bell_and_push_show_the_same_text_as_before(): void
    {
        $channelId = $this->meetingChannel('Standup');
        $this->start('alice', $channelId);

        $item = $this->inbox('bob')[0];
        $this->assertSame('Alice started a meeting', $item['title']);
        $this->assertSame('Standup', $item['body']);
        $this->assertSame('Alice', $item['data']['actor']);
        $this->assertSame('Standup', $item['data']['roomName']);

        $push = app(VapidPushService::class)->pushPayload($this->row('bob'));
        $this->assertSame('Alice started a meeting', $push['title']);
        $this->assertSame('Standup', $push['body']);
    }

    /** Each member names a shared channel for themselves; the bell uses the reader's name. */
    public function test_the_room_is_named_as_the_reader_names_the_channel_now(): void
    {
        $channelId = $this->meetingChannel('Standup');
        $this->start('alice', $channelId);
        $this->asUser('carol')->patchJson('/api/v1/chat/channels/'.$channelId, ['name' => 'Daily'])->assertOk();

        $this->assertSame('Daily', $this->inbox('carol')[0]['body']);
        $this->assertSame('Standup', $this->inbox('bob')[0]['body']);
    }

    public function test_a_reader_removed_from_the_channel_sees_the_neutral_line(): void
    {
        $channelId = $this->meetingChannel('Standup');
        $this->start('alice', $channelId);
        $this->asUser('alice')->patchJson('/api/v1/chat/channels/'.$channelId, [
            'shareWith' => ['carol' => null],
        ])->assertOk();

        $item = $this->inbox('carol')[0];
        $this->assertSame('A meeting started', $item['title']);
        $this->assertNull($item['body']);
        $this->assertNull($item['data']);
        $this->assertSame('Standup', $this->inbox('bob')[0]['body']);
    }

    public function test_a_calendar_attendee_off_the_roster_reads_as_before(): void
    {
        $uid = $this->calendarMeeting();
        $this->start('bob', self::ROOM);

        $row = $this->row('carol');
        $this->assertSame([$uid], $row->data['uids'] ?? null);
        $this->assertNull($row->data['channelUri'] ?? null);

        $item = $this->inbox('carol')[0];
        $this->assertSame('Bob started a meeting', $item['title']);
        // A room in no channel has no name, as before.
        $this->assertNull($item['body']);
        $this->assertSame('Bob', $item['data']['actor']);
    }

    public function test_attendees_of_two_events_that_link_the_room_both_read_as_before(): void
    {
        $this->seedDefaultCalendarFor('alice');
        $standup = $this->calendarMeeting('Standup', 'carol');
        $retro = $this->calendarMeeting('Retro', 'alice');
        $this->assertNotSame($standup, $retro);
        $this->start('bob', self::ROOM);

        $uids = $this->row('carol')->data['uids'] ?? [];
        sort($uids);
        $expected = [$standup, $retro];
        sort($expected);
        $this->assertSame($expected, $uids);
        $this->assertSame('Bob started a meeting', $this->inbox('carol')[0]['title']);
        $this->assertSame('Bob started a meeting', $this->inbox('alice')[0]['title']);
    }

    public function test_an_attendee_without_the_event_sees_the_neutral_line(): void
    {
        $uid = $this->calendarMeeting();
        $this->start('bob', self::ROOM);
        $carolCalendars = CalendarInstance::query()->where('principaluri', 'principals/carol')->pluck('calendarid');
        CalendarObject::query()->where('uid', $uid)->whereIn('calendarid', $carolCalendars)->delete();

        $item = $this->inbox('carol')[0];
        $this->assertSame('A meeting started', $item['title']);
        $this->assertNull($item['data']);
    }

    public function test_a_row_written_before_references_still_shows_its_stored_text(): void
    {
        $channelId = $this->meetingChannel('Standup');
        $this->start('alice', $channelId);
        Notification::query()->where('principal', 'bob')->update(['data' => json_encode([
            'actor' => 'Alice', 'room' => $channelId, 'channelUri' => $channelId, 'kind' => 'channel',
            'roomName' => 'Name back then',
        ], JSON_THROW_ON_ERROR)]);

        $item = $this->inbox('bob')[0];
        $this->assertSame('Alice started a meeting', $item['title']);
        $this->assertSame('Name back then', $item['body']);
    }

    private function meetingChannel(string $name): string
    {
        $channelId = (string) $this->asUser('alice')->postJson('/api/v1/chat/channels', [
            'name' => $name,
            'kind' => 'meeting',
        ])->assertCreated()->json('id');
        $this->asUser('alice')->patchJson('/api/v1/chat/channels/'.$channelId, [
            'shareWith' => [
                'bob' => ['mayWriteAll' => true],
                'carol' => ['mayWriteAll' => true],
            ],
        ])->assertOk();

        return $channelId;
    }

    /** Bob's calendar event with this room as its link, the attendee invited; returns its uid. */
    private function calendarMeeting(string $title = 'Meet link call', string $attendee = 'carol'): string
    {
        $this->jmapAs('bob', [
            ['CalendarEvent/set', ['accountId' => 'bob', 'create' => ['m' => [
                'calendarIds' => ['default' => true],
                'title' => $title,
                'start' => '2030-03-01T10:00:00Z',
                'end' => '2030-03-01T10:30:00Z',
                'links' => ['conf' => [
                    '@type' => 'Link',
                    'href' => self::ORIGIN.'/meet/meetings/'.self::ROOM,
                    'rel' => 'describedby',
                ]],
                'participants' => [
                    'org' => ['@type' => 'Participant', 'email' => 'bob@example.test', 'roles' => ['owner']],
                    'att1' => [
                        '@type' => 'Participant',
                        'email' => $attendee.'@example.test',
                        'roles' => ['attendee'],
                        'participationStatus' => 'accepted',
                    ],
                ],
            ]]], 'c0'],
        ])->assertOk();
        $bobCalendars = CalendarInstance::query()->where('principaluri', 'principals/bob')->pluck('calendarid');
        $uid = CalendarObject::query()->whereIn('calendarid', $bobCalendars)->where('componenttype', 'VEVENT')
            ->orderByDesc('id')->value('uid');
        $this->assertIsString($uid);

        return $uid;
    }

    private function start(string $username, string $room): void
    {
        $this->asUser($username)->postJson('/api/v1/meetings/rooms', [
            'room' => $room,
            'ownerPrincipal' => 'u:'.$username,
        ])->assertCreated();
        Notification::query()->delete();
        $this->asUser($username)->postJson('/api/v1/rooms/'.$room.'/participants', [
            'peerId' => $username.'-peer',
            'name' => ucfirst($username),
        ])->assertOk();
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function inbox(string $username): array
    {
        $this->app->forgetScopedInstances();

        return $this->asUser($username)->getJson('/api/v1/notifications')->assertOk()->json('list');
    }

    private function row(string $principal): Notification
    {
        $this->app->forgetScopedInstances();
        $row = Notification::query()->where('principal', $principal)->where('action', 'started')->first();
        $this->assertNotNull($row);

        return $row;
    }

    private function asUser(string $username)
    {
        $token = $username === 'bob'
            ? $this->userBearerToken()
            : $this->issueBearerTokenFor($username);

        return $this->withBearer($token);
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
