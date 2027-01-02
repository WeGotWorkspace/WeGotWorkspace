<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Models\CalendarReplyMailbox;
use App\Models\CalendarSubscription;
use App\Models\SchedulingObject;
use App\Services\Calendars\CalendarRepository;
use App\Services\Calendars\CalendarSchedulingInbox;
use App\Services\Calendars\CalendarSettingsObjects;
use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Calendar extras over JMAP (#3228): the scheduling inbox
 * (`CalendarSchedulingNotification`) and the calendar settings
 * (`CalendarSubscription`, the settings singletons, `CalendarInvitee`).
 * The REST behaviour behind each method has its own tests through
 * `CalendarExtrasJmapClient`; this class pins the JMAP contract: states,
 * `/changes`, paging, who may see what, and the capability gates.
 */
final class JmapCalendarExtrasTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use GuestTestFixtures;

    private const INBOX = [JmapCapabilities::CORE, JmapCapabilities::CALENDAR_INBOX];

    private const SETTINGS = [JmapCapabilities::CORE, JmapCapabilities::CALENDAR_SETTINGS];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpCalendarsFixtures();
        $this->seedDefaultCalendarFor('carol');
        Mail::fake();
    }

    public function test_session_advertises_both_capabilities_with_their_push_types(): void
    {
        $session = $this->withBearer($this->issueBearerTokenFor('carol'))->getJson('/api/v1/jmap/session')->assertOk();

        $this->assertSame(['pushTypes' => ['CalendarSchedulingNotification']], $this->accountCapability($session, JmapCapabilities::CALENDAR_INBOX));
        $this->assertSame('singleton', $this->accountCapability($session, JmapCapabilities::CALENDAR_SETTINGS)['singletonId']);
    }

    public function test_inbox_pages_through_query_and_changes_report_new_and_dismissed_invitations(): void
    {
        $this->invite('carol', 'first.ics', 'uid-first');
        $this->invite('carol', 'second.ics', 'uid-second');

        $page = $this->jmap('carol', self::INBOX, [
            ['CalendarSchedulingNotification/query', ['accountId' => 'carol', 'position' => 0, 'limit' => 1], 'q'],
            ['CalendarSchedulingNotification/get', ['accountId' => 'carol', '#ids' => ['resultOf' => 'q', 'name' => 'CalendarSchedulingNotification/query', 'path' => '/ids']], 'g'],
        ]);
        $this->assertSame(2, $page->json('methodResponses.0.1.total'));
        $this->assertSame(['first.ics'], $page->json('methodResponses.0.1.ids'));
        $this->assertSame('uid-first', $page->json('methodResponses.1.1.list.0.uid'));
        $this->assertSame('needs-action', $page->json('methodResponses.1.1.list.0.participationStatus'));
        $state = (string) $page->json('methodResponses.1.1.state');
        $queryState = (string) $page->json('methodResponses.0.1.queryState');

        $second = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/query', ['position' => 1, 'limit' => 1]);
        $this->assertSame(['second.ics'], $second['ids']);

        $this->invite('carol', 'third.ics', 'uid-third');
        $dismissed = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/set', ['ifInState' => null, 'destroy' => ['first.ics']]);
        $this->assertSame(['first.ics'], $dismissed['destroyed']);

        $changes = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/changes', ['sinceState' => $state]);
        $this->assertSame(['third.ics'], $changes['created']);
        $this->assertSame(['first.ics'], $changes['destroyed']);
        $this->assertSame([], $changes['updated']);
        $this->assertNotSame($state, $changes['newState']);

        $queryChanges = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/queryChanges', ['sinceQueryState' => $queryState]);
        $this->assertSame(['first.ics'], $queryChanges['removed']);
        $this->assertSame([['id' => 'third.ics', 'index' => 1]], $queryChanges['added']);
        $this->assertSame(2, $queryChanges['total']);

        $nothing = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/changes', ['sinceState' => $changes['newState']]);
        $this->assertSame([[], [], []], [$nothing['created'], $nothing['updated'], $nothing['destroyed']]);
    }

    public function test_a_read_that_keeps_racing_invitations_stores_no_snapshot_under_the_stale_state(): void
    {
        $this->invite('carol', 'first.ics', 'uid-first');

        // An invitation lands while the list is built: the state taken before the list is stale.
        $landed = 0;
        DB::listen(function (QueryExecuted $query) use (&$landed): void {
            if (str_starts_with($query->sql, 'select * from') && str_contains($query->sql, (new SchedulingObject)->getTable())) {
                $this->invite('carol', 'raced-'.(++$landed).'.ics', 'uid-raced-'.$landed);
            }
        });
        $read = app(CalendarSchedulingInbox::class)->read('carol');
        $this->assertGreaterThan(0, $landed);

        // A client holding that state gets no wrong diff: it must read afresh.
        $this->jmap('carol', self::INBOX, [['CalendarSchedulingNotification/changes', ['accountId' => 'carol', 'sinceState' => $read['state']], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'cannotCalculateChanges');
    }

    public function test_changes_that_gave_up_on_a_racing_state_do_not_store_a_snapshot_either(): void
    {
        $this->invite('carol', 'first.ics', 'uid-first');
        $settled = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/get', ['ids' => null])['state'];

        $racing = true;
        $landed = 0;
        DB::listen(function (QueryExecuted $query) use (&$racing, &$landed): void {
            if ($racing && str_starts_with($query->sql, 'select * from') && str_contains($query->sql, (new SchedulingObject)->getTable())) {
                $this->invite('carol', 'raced-'.(++$landed).'.ics', 'uid-raced-'.$landed);
            }
        });
        $changes = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/changes', ['sinceState' => $settled]);
        $racing = false;
        $this->assertGreaterThan(0, $landed);

        $this->jmap('carol', self::INBOX, [['CalendarSchedulingNotification/changes', ['accountId' => 'carol', 'sinceState' => $changes['newState']], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'cannotCalculateChanges');
    }

    public function test_an_unknown_state_cannot_calculate_changes(): void
    {
        $this->jmap('carol', self::INBOX, [['CalendarSchedulingNotification/changes', ['accountId' => 'carol', 'sinceState' => 'i-never-given'], 'c']])
            ->assertJsonPath('methodResponses.0.0', 'error')
            ->assertJsonPath('methodResponses.0.1.type', 'cannotCalculateChanges');
    }

    public function test_respond_answers_the_invitation_and_moves_the_state(): void
    {
        $this->invite('carol', 'answer.ics', 'uid-answer');
        $before = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/get', ['ids' => null]);

        $answered = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/respond', ['id' => 'answer.ics', 'participationStatus' => 'accepted']);

        $this->assertSame('accepted', $answered['notification']['participationStatus']);
        $this->assertNotSame($before['state'], $answered['newState']);
        $changes = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/changes', ['sinceState' => $before['state']]);
        $this->assertSame(['answer.ics'], $changes['updated']);
        $this->assertSame($answered['newState'], $changes['newState']);
    }

    public function test_respond_checks_its_arguments_and_unknown_ids(): void
    {
        $this->jmap('carol', self::INBOX, [['CalendarSchedulingNotification/respond', ['accountId' => 'carol', 'id' => 'x.ics', 'participationStatus' => 'maybe'], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'invalidArguments');
        $this->jmap('carol', self::INBOX, [['CalendarSchedulingNotification/respond', ['accountId' => 'carol', 'id' => 'x.ics', 'participationStatus' => 'accepted'], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'notFound');
    }

    public function test_someone_else_cannot_see_dismiss_or_answer_an_invitation(): void
    {
        $this->invite('carol', 'private.ics', 'uid-private');

        $got = $this->jmapCall('bob', self::INBOX, 'CalendarSchedulingNotification/get', ['ids' => ['private.ics']]);
        $this->assertSame([], $got['list']);
        $this->assertSame(['private.ics'], $got['notFound']);

        $set = $this->jmapCall('bob', self::INBOX, 'CalendarSchedulingNotification/set', ['destroy' => ['private.ics']]);
        $this->assertSame('notFound', $set['notDestroyed']['private.ics']['type']);
        $this->jmap('bob', self::INBOX, [['CalendarSchedulingNotification/respond', ['accountId' => 'bob', 'id' => 'private.ics', 'participationStatus' => 'declined'], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'notFound');
        $this->jmap('bob', self::INBOX, [['CalendarSchedulingNotification/get', ['accountId' => 'carol', 'ids' => null], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'accountNotFound');

        $this->assertSame(1, SchedulingObject::query()->where('principaluri', 'principals/carol')->count());
    }

    public function test_notifications_are_created_by_the_server_only(): void
    {
        $set = $this->jmapCall('carol', self::INBOX, 'CalendarSchedulingNotification/set', [
            'create' => ['n' => ['title' => 'Fake']],
            'update' => ['x.ics' => ['participationStatus' => 'accepted']],
        ]);

        $this->assertSame('forbidden', $set['notCreated']['n']['type']);
        $this->assertSame('forbidden', $set['notUpdated']['x.ics']['type']);
    }

    public function test_subscriptions_are_per_user_and_changes_follow_them(): void
    {
        $before = $this->jmapCall('carol', self::SETTINGS, 'CalendarSubscription/get', ['ids' => null]);
        $this->assertSame([], $before['list']);
        $this->subscription('carol', '00000000-0000-4000-8000-000000000001');

        $changes = $this->jmapCall('carol', self::SETTINGS, 'CalendarSubscription/changes', ['sinceState' => $before['state']]);
        $this->assertSame(['00000000-0000-4000-8000-000000000001'], $changes['created']);

        $bob = $this->jmapCall('bob', self::SETTINGS, 'CalendarSubscription/get', ['ids' => ['00000000-0000-4000-8000-000000000001']]);
        $this->assertSame(['00000000-0000-4000-8000-000000000001'], $bob['notFound']);
        $bobSet = $this->jmapCall('bob', self::SETTINGS, 'CalendarSubscription/set', ['destroy' => ['00000000-0000-4000-8000-000000000001']]);
        $this->assertSame('notFound', $bobSet['notDestroyed']['00000000-0000-4000-8000-000000000001']['type']);
        $bobRefresh = $this->jmapCall('bob', self::SETTINGS, 'CalendarSubscription/refresh', ['ids' => ['00000000-0000-4000-8000-000000000001']]);
        $this->assertSame('notFound', $bobRefresh['notRefreshed']['00000000-0000-4000-8000-000000000001']['type']);
        $this->assertSame(1, CalendarSubscription::query()->count());
    }

    public function test_a_spent_api_budget_refuses_the_writes_after_the_first_in_a_request(): void
    {
        Http::fake();
        $this->invite('carol', 'one.ics', 'uid-one');
        $this->invite('carol', 'two.ics', 'uid-two');
        $key = md5(WgwApiRateLimiters::API.'user:carol');
        for ($i = 0; $i < WgwApiRateLimiters::API_REQUESTS_PER_MINUTE - 1; $i++) {
            RateLimiter::hit($key, 60);
        }

        $response = $this->jmap('carol', [JmapCapabilities::CORE, JmapCapabilities::CALENDAR_INBOX, JmapCapabilities::CALENDAR_SETTINGS], [
            ['CalendarSchedulingNotification/respond', ['accountId' => 'carol', 'id' => 'one.ics', 'participationStatus' => 'accepted'], 'a'],
            ['CalendarSchedulingNotification/respond', ['accountId' => 'carol', 'id' => 'two.ics', 'participationStatus' => 'accepted'], 'b'],
            ['CalendarSchedulingNotification/set', ['accountId' => 'carol', 'destroy' => ['two.ics']], 'c'],
            ['CalendarSubscription/set', ['accountId' => 'carol', 'create' => ['n' => ['url' => 'https://example.org/feed.ics']], 'destroy' => ['gone']], 'd'],
            ['CalendarSubscription/refresh', ['accountId' => 'carol', 'ids' => ['x']], 'e'],
        ]);

        $this->assertSame('accepted', $response->json('methodResponses.0.1.notification.participationStatus'));
        $this->assertSame('error', $response->json('methodResponses.1.0'));
        $this->assertSame('serverUnavailable', $response->json('methodResponses.1.1.type'));
        $this->assertSame(60, $response->json('methodResponses.1.1.retryAfter'));
        // A dot in the id: read the map, not a dotted path.
        $this->assertSame('rateLimit', $response->json('methodResponses.2.1.notDestroyed')['two.ics']['type']);
        $this->assertSame('rateLimit', $response->json('methodResponses.3.1.notCreated.n.type'));
        $this->assertSame('rateLimit', $response->json('methodResponses.3.1.notDestroyed.gone.type'));
        $this->assertSame('rateLimit', $response->json('methodResponses.4.1.notRefreshed.x.type'));
        Http::assertNothingSent();
        $this->assertSame(0, CalendarSubscription::query()->count());
    }

    public function test_an_inbox_read_that_raced_an_invitation_reads_again_until_state_and_list_agree(): void
    {
        $this->invite('carol', 'first.ics', 'uid-first');
        $inbox = app(CalendarSchedulingInbox::class);

        $raced = false;
        DB::listen(function (QueryExecuted $query) use (&$raced): void {
            if (! $raced && str_starts_with($query->sql, 'select * from') && str_contains($query->sql, (new SchedulingObject)->getTable())) {
                $raced = true;
                $this->invite('carol', 'late.ics', 'uid-late');
            }
        });

        $read = $inbox->read('carol');

        $this->assertTrue($raced);
        $this->assertCount(2, $read['list']);
        $this->assertSame($read['state'], $inbox->state('carol', app(CalendarRepository::class)->accessibleVeventInstances('carol')));
    }

    public function test_subscription_create_checks_the_body_before_fetching(): void
    {
        $set = $this->jmapCall('carol', self::SETTINGS, 'CalendarSubscription/set', ['create' => [
            'a' => ['name' => 'No url'],
            'b' => ['url' => 'https://example.org/x.ics', 'colour' => 'red'],
        ]]);

        $this->assertSame(['url'], $set['notCreated']['a']['properties']);
        $this->assertSame(['colour'], $set['notCreated']['b']['properties']);
    }

    public function test_working_hours_singleton_round_trips_and_moves_the_shared_settings_state(): void
    {
        $before = $this->jmapCall('carol', self::SETTINGS, 'WorkingHours/get', ['ids' => null]);
        $this->assertSame('singleton', $before['list'][0]['id']);
        $this->assertFalse($before['list'][0]['enabled']);

        $set = $this->jmapCall('carol', self::SETTINGS, 'WorkingHours/set', ['ifInState' => $before['state'], 'update' => ['singleton' => ['enabled' => true, 'timeZone' => 'UTC']]]);
        $this->assertTrue($set['updated']['singleton']['enabled']);

        foreach (['WorkingHours', 'AvailabilitySettings', 'CalendarReplyMailbox'] as $type) {
            $changes = $this->jmapCall('carol', self::SETTINGS, $type.'/changes', ['sinceState' => $before['state']]);
            $this->assertSame(['singleton'], $changes['updated'], $type);
            $this->assertSame($set['newState'], $changes['newState'], $type);
        }
        $bob = $this->jmapCall('bob', self::SETTINGS, 'WorkingHours/get', ['ids' => null]);
        $this->assertFalse($bob['list'][0]['enabled']);
    }

    public function test_settings_singletons_refuse_create_destroy_other_ids_and_bad_values(): void
    {
        $set = $this->jmapCall('carol', self::SETTINGS, 'WorkingHours/set', [
            'create' => ['n' => []],
            'update' => ['other' => ['enabled' => true], 'singleton' => ['enabled' => true]],
            'destroy' => ['singleton'],
        ]);

        $this->assertSame('singleton', $set['notCreated']['n']['type']);
        $this->assertSame('notFound', $set['notUpdated']['other']['type']);
        $this->assertSame('invalidProperties', $set['notUpdated']['singleton']['type']);
        $this->assertSame(['timeZone'], $set['notUpdated']['singleton']['properties']);
        $this->assertSame('singleton', $set['notDestroyed']['singleton']['type']);

        $this->jmap('carol', self::SETTINGS, [['WorkingHours/set', ['accountId' => 'carol', 'ifInState' => 'stale', 'update' => ['singleton' => ['enabled' => false]]], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'stateMismatch');
    }

    public function test_reply_mailbox_without_a_mailbox_is_null_and_test_is_not_found(): void
    {
        $got = $this->jmapCall('carol', self::SETTINGS, 'CalendarReplyMailbox/get', ['ids' => ['singleton']]);
        $this->assertNull($got['list'][0]['mailbox']);

        $this->jmap('carol', self::SETTINGS, [['CalendarReplyMailbox/test', ['accountId' => 'carol'], 'c']])
            ->assertJsonPath('methodResponses.0.1.type', 'notFound');
        $set = $this->jmapCall('carol', self::SETTINGS, 'CalendarReplyMailbox/set', ['update' => ['singleton' => ['host' => 'imap.example.org']]]);
        $this->assertSame(['mailbox'], $set['notUpdated']['singleton']['properties']);
    }

    public function test_a_mailbox_poll_does_not_move_the_settings_state(): void
    {
        CalendarReplyMailbox::query()->create([
            'username' => 'carol', 'host' => 'imap.example.org', 'port' => 993, 'security' => 'ssl',
            'login' => 'carol', 'password_enc' => 'sealed', 'folder' => 'INBOX', 'enabled' => true,
            'last_polled_at' => 1_000, 'updated_at' => 1_000,
        ]);
        $objects = app(CalendarSettingsObjects::class);
        $before = $objects->state('carol');

        CalendarReplyMailbox::query()->whereKey('carol')->update(['last_polled_at' => 2_000]);
        $this->assertSame($before, $objects->state('carol'));
        // A good poll moves `lastSuccessAt` too; the state must not follow it.
        CalendarReplyMailbox::query()->whereKey('carol')->update(['last_polled_at' => 3_000, 'last_success_at' => 3_000]);
        $this->assertSame($before, $objects->state('carol'));
        $this->assertNotNull($objects->object(CalendarSettingsObjects::REPLY_MAILBOX, 'carol')['mailbox']['lastSuccessAt']);

        CalendarReplyMailbox::query()->whereKey('carol')->update(['last_error_code' => 'imap_auth_failed']);
        $this->assertNotSame($before, $objects->state('carol'));
    }

    public function test_invitee_directory_lists_people_with_their_username_as_id(): void
    {
        $got = $this->jmapCall('bob', self::SETTINGS, 'CalendarInvitee/get', ['ids' => null]);

        $this->assertIsBool($got['canSubmitEmail']);
        foreach ($got['list'] as $person) {
            $this->assertSame($person['username'], $person['id']);
        }
        $this->assertContains('bob', array_column($got['list'], 'id'));
    }

    public function test_a_guest_has_the_inbox_but_not_the_calendar_settings(): void
    {
        $guest = $this->seedGuest();
        $token = $this->guestBearerToken($guest);

        $session = $this->withBearer($token)->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayHasKey(JmapCapabilities::CALENDAR_INBOX, (array) $session->json('capabilities'));
        $this->assertArrayNotHasKey(JmapCapabilities::CALENDAR_SETTINGS, (array) $session->json('capabilities'));

        $this->withBearer($token)->postJson('/api/v1/jmap', ['using' => self::SETTINGS, 'methodCalls' => [['WorkingHours/get', ['accountId' => $guest->username], 'c']]])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
        $this->withBearer($token)->postJson('/api/v1/jmap', ['using' => self::INBOX, 'methodCalls' => [['CalendarSchedulingNotification/get', ['accountId' => $guest->username, 'ids' => null], 'c']]])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.1.list', []);
    }

    public function test_both_capabilities_follow_the_calendar_switch(): void
    {
        $this->setAppSetting(WgwSettings::CALENDAR_ENABLED, false);

        $session = $this->withBearer($this->issueBearerTokenFor('carol'))->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayNotHasKey(JmapCapabilities::CALENDAR_INBOX, (array) $session->json('capabilities'));
        $this->assertArrayNotHasKey(JmapCapabilities::CALENDAR_SETTINGS, (array) $session->json('capabilities'));
    }

    // ---- helpers ---------------------------------------------------------------

    /**
     * @param  TestResponse<Response>  $session
     * @return array<string, mixed>
     */
    private function accountCapability(TestResponse $session, string $urn): array
    {
        $accounts = (array) $session->json('accounts');

        return (array) ($accounts['carol']['accountCapabilities'][$urn] ?? []);
    }

    private function invite(string $username, string $uri, string $uid): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REQUEST\r\n"
            ."BEGIN:VEVENT\r\nUID:{$uid}\r\nSUMMARY:Invite\r\n"
            ."DTSTART:20300115T100000Z\r\nDTEND:20300115T110000Z\r\n"
            ."ORGANIZER;CN=Ext:mailto:ext@elsewhere.test\r\n"
            ."ATTENDEE;CN=Carol;PARTSTAT=NEEDS-ACTION:mailto:{$username}@example.test\r\n"
            ."END:VEVENT\r\nEND:VCALENDAR\r\n";
        SchedulingObject::query()->create([
            'principaluri' => 'principals/'.$username,
            'uri' => $uri,
            'calendardata' => $ics,
            'lastmodified' => time(),
            'etag' => md5($ics),
            'size' => strlen($ics),
        ]);
    }

    private function subscription(string $username, string $id): void
    {
        CalendarSubscription::query()->create([
            'id' => $id,
            'username' => $username,
            'principal_uri' => 'principals/'.$username,
            'calendar_uri' => 'feed-'.$id,
            'url' => 'https://example.org/feed.ics',
            'name' => 'Feed',
            'last_fetched_at' => now(),
        ]);
    }

    /**
     * @param  list<string>  $using
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    private function jmap(string $username, array $using, array $calls): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor($username))
            ->postJson('/api/v1/jmap', ['using' => $using, 'methodCalls' => $calls])
            ->assertOk();
    }

    /**
     * @param  list<string>  $using
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmapCall(string $username, array $using, string $method, array $args): array
    {
        $response = $this->jmap($username, $using, [[$method, ['accountId' => $username] + $args, 'c']]);
        $this->assertSame($method, $response->json('methodResponses.0.0'), (string) json_encode($response->json('methodResponses.0.1')));

        return (array) $response->json('methodResponses.0.1');
    }
}
