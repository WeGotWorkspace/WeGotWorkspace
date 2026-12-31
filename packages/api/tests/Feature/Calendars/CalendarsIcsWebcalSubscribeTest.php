<?php

declare(strict_types=1);

namespace Tests\Feature\Calendars;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\CalendarSubscription;
use App\Models\Principal;
use App\Services\Calendars\HostIpResolver;
use App\Services\Jmap\JmapCapabilities;
use App\Services\VObject\VObjectPayloadGuard;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\Support\Calendars\CalendarExtrasJmapClient;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\FakeHostIpResolver;
use Tests\Support\WgwDatabaseTestCase;

final class CalendarsIcsWebcalSubscribeTest extends WgwDatabaseTestCase
{
    use CalendarExtrasOverJmap;
    use CalendarsTestFixtures;

    private const FEED_URL = 'https://feeds.example.test/holidays.ics';

    private FakeHostIpResolver $dns;

    protected function calendarFixtureUsersShareATeam(): bool
    {
        return false;
    }

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->dns = (new FakeHostIpResolver)->map('feeds.example.test', ['93.184.216.34']);
        $this->app->instance(HostIpResolver::class, $this->dns);
        Http::preventStrayRequests();
    }

    public function test_subscribe_normalizes_webcal_fetches_and_exposes_subscription_id_on_calendar_get(): void
    {
        $uid = 'event-one@example.test';
        Http::fake([
            self::FEED_URL => Http::response($this->sampleIcs('Holiday', $uid), 200, [
                'Content-Type' => 'text/calendar',
            ]),
        ]);

        $created = $this->subscriptionsAs('bob')->subscribe([
            'url' => 'webcal://feeds.example.test/holidays.ics',
            'name' => 'Holidays',
            'color' => '#22c55e',
        ])->assertSucceeded()->json();

        $this->assertSame(self::FEED_URL, $created['url']);
        $this->assertSame('Holidays', $created['name']);
        $this->assertSame('#22c55e', $created['color']);
        $this->assertNotSame('', $created['id']);
        $this->assertNotSame('', $created['calendarId']);
        $this->assertNotNull($created['lastFetchedAt']);

        $this->subscriptionsAs('bob')->subscriptions()
            ->assertSucceeded()
            ->assertJsonPath('list.0.id', $created['id'])
            ->assertJsonPath('list.0.calendarId', $created['calendarId']);

        $this->subscriptionsAs('bob')->subscription($created['id'])
            ->assertSucceeded()
            ->assertJsonPath('id', $created['id']);

        $calendar = $this->jmapCalendar($created['calendarId']);
        $this->assertSame($created['id'], $calendar['subscriptionId']);
        $this->assertTrue($calendar['isSubscribed']);
        $this->assertFalse($calendar['myRights']['mayWriteAll']);
        $this->assertTrue($calendar['myRights']['mayDelete']);

        $events = $this->jmapEvents($created['calendarId']);
        $this->assertCount(1, $events);
        $this->assertSame('Holiday', $events[0]['title']);
        $this->assertSame($uid, $events[0]['uid']);

        $this->assertSame(
            1,
            CalendarObject::query()->where('uid', $uid)->count(),
        );
    }

    public function test_invalid_ics_is_refused_and_does_not_create_a_calendar(): void
    {
        Http::fake([
            self::FEED_URL => Http::response('not a calendar', 200),
        ]);

        $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
        ])->assertSetError('invalidProperties');

        $this->assertSame(0, CalendarSubscription::query()->count());
        $calendars = $this->jmap([
            ['Calendar/get', ['accountId' => 'bob', 'ids' => null], 'c0'],
        ])->assertOk()->json('methodResponses.0.1.list');
        $this->assertCount(1, $calendars);
        $this->assertSame('default', $calendars[0]['id']);
    }

    public function test_rejects_non_http_schemes_and_private_targets(): void
    {
        $this->subscriptionsAs('bob')->subscribe([
            'url' => 'ftp://feeds.example.test/holidays.ics',
        ])->assertSetError('invalidProperties');

        $this->subscriptionsAs('bob')->subscribe([
            'url' => 'http://127.0.0.1/secret.ics',
        ])->assertSetError('invalidProperties');

        $this->subscriptionsAs('bob')->subscribe([
            'url' => 'http://169.254.169.254/latest/meta-data',
        ])->assertSetError('invalidProperties');

        $this->subscriptionsAs('bob')->subscribe([
            'url' => 'http://10.1.2.3/cal.ics',
        ])->assertSetError('invalidProperties');

        $this->assertSame(0, CalendarSubscription::query()->count());
    }

    public function test_rejects_redirect_to_a_private_ip(): void
    {
        Http::fake([
            'https://feeds.example.test/redirect.ics' => Http::response('', 302, [
                'Location' => 'http://127.0.0.1/secret.ics',
            ]),
        ]);

        $this->subscriptionsAs('bob')->subscribe([
            'url' => 'https://feeds.example.test/redirect.ics',
        ])->assertSetError('invalidProperties');

        $this->assertSame(0, CalendarSubscription::query()->count());
    }

    public function test_oversized_ics_is_rejected(): void
    {
        Http::fake([
            self::FEED_URL => Http::response(str_repeat('A', VObjectPayloadGuard::MAX_ICS_BYTES + 1), 200),
        ]);

        // REST 413 is the SetError tooLarge (RFC 8620 5.3), with the REST code.
        $refused = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
        ])->assertSetError('tooLarge');
        $this->assertSame('payload_too_large', $refused->error()['wgw:code'] ?? null);
    }

    public function test_chunked_ics_without_content_length_stops_at_the_cap(): void
    {
        $body = str_repeat('A', VObjectPayloadGuard::MAX_ICS_BYTES + 1);
        $psr = Http::psr7Response($body, 200);
        $this->assertFalse($psr->hasHeader('Content-Length'));

        Http::fake([
            self::FEED_URL => Http::response($body, 200),
        ]);

        $refused = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
        ])->assertSetError('tooLarge');
        $this->assertSame('payload_too_large', $refused->error()['wgw:code'] ?? null);

        $this->assertSame(0, CalendarSubscription::query()->count());
    }

    public function test_rejects_ipv4_mapped_loopback_from_the_resolver(): void
    {
        $this->dns->map('mapped.example.test', ['::ffff:127.0.0.1']);
        Http::fake([
            'https://mapped.example.test/*' => Http::response($this->sampleIcs('Secret', 'mapped-secret@example.test'), 200, [
                'Content-Type' => 'text/calendar',
            ]),
        ]);

        $refused = $this->subscriptionsAs('bob')->subscribe([
            'url' => 'https://mapped.example.test/secret.ics',
        ])->assertSetError('invalidProperties', 'This URL is not allowed.');
        $this->assertSame('bad_request', $refused->error()['wgw:code'] ?? null);

        $this->assertSame(0, CalendarSubscription::query()->count());
        Http::assertNothingSent();
    }

    public function test_refresh_upserts_and_deletes_by_uid(): void
    {
        $keep = 'keep@example.test';
        $gone = 'gone@example.test';
        Http::fake([
            self::FEED_URL => Http::sequence()
                ->push($this->twoEventIcs($keep, $gone), 200)
                ->push($this->sampleIcs('Updated keep', $keep), 200),
        ]);

        $created = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
            'name' => 'Feed',
        ])->assertSucceeded()->json();

        $this->assertCount(2, $this->jmapEvents($created['calendarId']));

        $this->subscriptionsAs('bob')->refreshSubscription($created['id'])
            ->assertSucceeded()
            ->assertJsonPath('id', $created['id']);

        $events = $this->jmapEvents($created['calendarId']);
        $this->assertCount(1, $events);
        $this->assertSame('Updated keep', $events[0]['title']);
        $this->assertSame($keep, $events[0]['uid']);
        $this->assertSame(0, CalendarObject::query()->where('uid', $gone)->count());
    }

    public function test_event_writes_to_subscription_calendars_are_forbidden(): void
    {
        Http::fake([
            self::FEED_URL => Http::response($this->sampleIcs(), 200),
        ]);
        $created = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
        ])->assertSucceeded()->json();

        $response = $this->jmap([
            ['CalendarEvent/set', [
                'accountId' => 'bob',
                'create' => [
                    'x' => [
                        'calendarIds' => [$created['calendarId'] => true],
                        'title' => 'Nope',
                        'start' => gmdate('Y-m-d\TH:i:s\Z', strtotime('+3 days 10:00 UTC')),
                    ],
                ],
            ], 'c0'],
        ])->assertOk();

        $this->assertArrayHasKey('x', $response->json('methodResponses.0.1.notCreated'));
    }

    public function test_delete_removes_the_subscription_calendar_and_events(): void
    {
        Http::fake([
            self::FEED_URL => Http::response($this->sampleIcs('Holiday', 'gone-with-unsub@example.test'), 200),
        ]);
        $created = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
        ])->assertSucceeded()->json();

        $this->subscriptionsAs('bob')->unsubscribe($created['id'])
            ->assertSucceeded();

        $this->subscriptionsAs('bob')->subscription($created['id'])
            ->assertSetError('notFound');
        $this->assertSame(0, CalendarSubscription::query()->count());
        $this->assertSame(0, CalendarObject::query()->where('uid', 'gone-with-unsub@example.test')->count());

        $ids = array_column($this->jmap([
            ['Calendar/get', ['accountId' => 'bob', 'ids' => null], 'c0'],
        ])->json('methodResponses.0.1.list'), 'id');
        $this->assertNotContains($created['calendarId'], $ids);
    }

    public function test_subscribe_to_a_team_directory_exposes_the_calendar_to_group_members(): void
    {
        $team = $this->seedWgwGroup('principals/groups/team', 'Team');
        $this->appointTeamAdmin('team', 'bob');
        $bob = Principal::forUsername('bob');
        $carol = Principal::forUsername('carol');
        $this->assertNotNull($bob);
        $this->assertNotNull($carol);
        $this->addPrincipalToGroup($team, $bob);
        $this->addPrincipalToGroup($team, $carol);

        Http::fake([
            self::FEED_URL => Http::response(
                "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:ICS Holidays\r\n"
                .$this->vevent('Holiday', 'team-hol@example.test')
                ."END:VCALENDAR\r\n",
                200,
                ['Content-Type' => 'text/calendar'],
            ),
        ]);

        $created = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
            'groupSlug' => 'team',
        ])->assertSucceeded()->json();

        $this->assertSame('ICS Holidays', $created['name']);

        $bobCalendar = $this->jmapCalendar($created['calendarId']);
        $this->assertSame($created['id'], $bobCalendar['subscriptionId']);
        $this->assertSame('group', $bobCalendar['scope']);
        $this->assertSame('team', $bobCalendar['groupSlug']);
        $this->assertFalse($bobCalendar['myRights']['mayWriteAll']);
        $this->assertTrue($bobCalendar['myRights']['mayDelete']);

        $carolCalendar = $this->withBearer($this->issueBearerTokenFor('carol'))
            ->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
                'methodCalls' => [
                    ['Calendar/get', ['accountId' => 'carol', 'ids' => [$created['calendarId']]], 'c0'],
                ],
            ])
            ->assertOk()
            ->json('methodResponses.0.1.list.0');
        $this->assertSame($created['id'], $carolCalendar['subscriptionId']);
        $this->assertSame('team', $carolCalendar['groupSlug']);
        $this->assertTrue($carolCalendar['myRights']['mayDelete']);
    }

    public function test_member_can_unsubscribe_a_group_feed(): void
    {
        $this->seedTeamWithBob();
        Http::fake([
            self::FEED_URL => Http::response($this->sampleIcs('Holiday', 'team-unsub@example.test'), 200, [
                'Content-Type' => 'text/calendar',
            ]),
        ]);

        $created = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
            'name' => 'Team holidays',
            'groupSlug' => 'team',
        ])->assertSucceeded()->json();

        $this->assertTrue($this->jmapCalendar($created['calendarId'])['myRights']['mayDelete']);

        $this->subscriptionsAs('bob')->unsubscribe($created['id'])
            ->assertSucceeded();

        $this->subscriptionsAs('bob')->subscription($created['id'])
            ->assertSetError('notFound');
        $this->assertSame(0, CalendarSubscription::query()->count());
        $this->assertNull(CalendarInstance::query()->where('uri', $created['calendarId'])->first());
        $this->assertSame(0, CalendarObject::query()->where('uid', 'team-unsub@example.test')->count());
    }

    public function test_member_group_subscription_rollback_reports_the_feed_error(): void
    {
        $this->seedTeamWithBob();
        Http::fake([
            self::FEED_URL => Http::response($this->minutelyIcs(), 200, [
                'Content-Type' => 'text/calendar',
            ]),
        ]);

        $refused = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
            'groupSlug' => 'team',
        ])->assertSetError('invalidProperties', 'The calendar feed contains no events.');
        $this->assertSame('bad_request', $refused->error()['wgw:code'] ?? null);

        $this->assertSame(0, CalendarSubscription::query()->count());
        $this->assertNull(
            CalendarInstance::query()
                ->where('principaluri', 'principals/groups/team')
                ->where('displayname', 'holidays')
                ->first(),
        );
    }

    public function test_group_subscription_save_failure_reports_the_original_error(): void
    {
        $this->seedTeamWithBob();
        Http::fake([
            self::FEED_URL => Http::response($this->sampleIcs('Holiday', 'save-fail@example.test'), 200, [
                'Content-Type' => 'text/calendar',
            ]),
        ]);
        $failSave = true;
        CalendarSubscription::creating(static function () use (&$failSave): void {
            if ($failSave) {
                throw new \RuntimeException('name too long');
            }
        });

        try {
            $refused = $this->subscriptionsAs('bob')->subscribe([
                'url' => self::FEED_URL,
                'name' => 'Too Long Feed',
                'groupSlug' => 'team',
            ])->assertSetError('serverFail', 'The subscription could not be saved.');
            $this->assertSame('server_error', $refused->error()['wgw:code'] ?? null);
        } finally {
            $failSave = false;
        }

        $this->assertSame(0, CalendarSubscription::query()->count());
        // Only a team admin can add a Team subscription (#2278), and a team admin may also
        // delete the calendar, so the clean-up no longer leaves a Team calendar behind.
        $this->assertNull(
            CalendarInstance::query()
                ->where('principaluri', 'principals/groups/team')
                ->where('displayname', 'Too Long Feed')
                ->first(),
        );
    }

    public function test_subscription_id_is_scoped_to_the_calendar_owner(): void
    {
        $this->seedNamedCalendarFor('bob', 'work', 'Work');
        $this->seedNamedCalendarFor('carol', 'work', 'Work');
        $subscription = CalendarSubscription::query()->create([
            'id' => (string) Str::uuid(),
            'username' => 'bob',
            'calendar_uri' => 'work',
            'url' => self::FEED_URL,
            'name' => 'Work',
            'last_fetched_at' => now(),
        ]);

        $bobCalendar = $this->jmapCalendar('work');
        $this->assertSame((string) $subscription->id, $bobCalendar['subscriptionId']);
        $this->assertFalse($bobCalendar['myRights']['mayWriteAll']);

        $carolCalendar = $this->withBearer($this->issueBearerTokenFor('carol'))
            ->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
                'methodCalls' => [
                    ['Calendar/get', ['accountId' => 'carol', 'ids' => ['work']], 'c0'],
                ],
            ])
            ->assertOk()
            ->json('methodResponses.0.1.list.0');
        $this->assertSame('work', $carolCalendar['id']);
        $this->assertNull($carolCalendar['subscriptionId']);
        $this->assertTrue($carolCalendar['myRights']['mayWriteAll']);
    }

    public function test_deleting_a_personal_calendar_does_not_remove_another_users_subscription(): void
    {
        $this->seedNamedCalendarFor('bob', 'work', 'Work');
        $this->seedNamedCalendarFor('carol', 'work', 'Work');
        $subscription = CalendarSubscription::query()->create([
            'id' => (string) Str::uuid(),
            'username' => 'bob',
            'calendar_uri' => 'work',
            'url' => self::FEED_URL,
            'name' => 'Work',
            'last_fetched_at' => now(),
        ]);

        $this->withBearer($this->issueBearerTokenFor('carol'))
            ->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
                'methodCalls' => [
                    ['Calendar/set', ['accountId' => 'carol', 'destroy' => ['work']], 'c1'],
                ],
            ])
            ->assertOk();

        $this->assertTrue(CalendarSubscription::query()->whereKey($subscription->id)->exists());
        $this->assertSame((string) $subscription->id, $this->jmapCalendar('work')['subscriptionId']);
    }

    public function test_subscribe_persists_remote_vtimezone_on_stored_objects(): void
    {
        $uid = 'apple-tz@example.test';
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:Europe/Amsterdam\r\nBEGIN:STANDARD\r\nDTSTART:19701025T030000\r\nTZOFFSETFROM:+0200\r\nTZOFFSETTO:+0100\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nEND:STANDARD\r\nBEGIN:DAYLIGHT\r\nDTSTART:19700329T020000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0200\r\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU\r\nEND:DAYLIGHT\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:{$uid}\r\nSUMMARY:Apple meeting\r\nDTSTART;TZID=Europe/Amsterdam:20260615T100000\r\nDTEND;TZID=Europe/Amsterdam:20260615T110000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        Http::fake([
            self::FEED_URL => Http::response($ics, 200, ['Content-Type' => 'text/calendar']),
        ]);

        $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
        ])->assertSucceeded();

        $stored = CalendarObject::query()->where('uid', $uid)->first();
        $this->assertNotNull($stored);
        $raw = is_string($stored->calendardata) ? $stored->calendardata : (string) $stored->calendardata;
        $this->assertStringContainsString('BEGIN:VTIMEZONE', $raw);
        $this->assertStringContainsString('TZID:Europe/Amsterdam', $raw);
        $this->assertStringContainsString('DTSTART;TZID=Europe/Amsterdam:20260615T100000', $raw);
    }

    public function test_other_users_cannot_read_or_delete_a_subscription(): void
    {
        Http::fake([
            self::FEED_URL => Http::response($this->sampleIcs(), 200),
        ]);
        $created = $this->subscriptionsAs('bob')->subscribe([
            'url' => self::FEED_URL,
        ])->assertSucceeded()->json();

        $this->subscriptionsAs('carol')->subscription($created['id'])
            ->assertSetError('notFound');
        $this->subscriptionsAs('carol')->unsubscribe($created['id'])
            ->assertSetError('notFound');
        $this->assertSame(1, CalendarSubscription::query()->count());
    }

    private function seedTeamWithBob(): void
    {
        $team = $this->seedWgwGroup('principals/groups/team', 'Team');
        $this->appointTeamAdmin('team', 'bob');
        $bob = Principal::forUsername('bob');
        $this->assertNotNull($bob);
        $this->addPrincipalToGroup($team, $bob);
    }

    private function minutelyIcs(): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:minutely@example.test\r\nSUMMARY:Too fast\r\nDTSTART:20261015T100000Z\r\nDTEND:20261015T110000Z\r\nRRULE:FREQ=MINUTELY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    }

    private function subscriptionsAs(string $username): CalendarExtrasJmapClient
    {
        return $this->calendarExtrasAs($username, $username === 'bob' ? $this->userBearerToken() : null);
    }

    private function asBob(): self
    {
        return $this->withBearer($this->userBearerToken());
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    private function jmap(array $methodCalls): TestResponse
    {
        return $this->asBob()->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
            'methodCalls' => $methodCalls,
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function jmapCalendar(string $calendarId): array
    {
        $list = $this->jmap([
            ['Calendar/get', ['accountId' => 'bob', 'ids' => [$calendarId]], 'c0'],
        ])->assertOk()->json('methodResponses.0.1.list');

        $this->assertNotEmpty($list);

        return $list[0];
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function jmapEvents(string $calendarId): array
    {
        return $this->jmap([
            ['CalendarEvent/query', [
                'accountId' => 'bob',
                'filter' => ['inCalendars' => [$calendarId]],
            ], 'q0'],
            ['CalendarEvent/get', [
                'accountId' => 'bob',
                '#ids' => ['resultOf' => 'q0', 'name' => 'CalendarEvent/query', 'path' => '/ids'],
            ], 'g0'],
        ])->assertOk()->json('methodResponses.1.1.list');
    }

    private function twoEventIcs(string $keepUid, string $goneUid): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            .$this->vevent('Keep', $keepUid)
            .$this->vevent('Gone', $goneUid)
            ."END:VCALENDAR\r\n";
    }

    private function vevent(string $summary, string $uid): string
    {
        $start = gmdate('Ymd\THis\Z', strtotime('+1 day 10:00 UTC'));
        $end = gmdate('Ymd\THis\Z', strtotime('+1 day 11:00 UTC'));

        return "BEGIN:VEVENT\r\nUID:{$uid}\r\nSUMMARY:{$summary}\r\nDTSTART:{$start}\r\nDTEND:{$end}\r\nEND:VEVENT\r\n";
    }
}
