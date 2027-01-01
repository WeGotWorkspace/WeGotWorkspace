<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Dav\Server\WgwCardBackend;
use App\Events\EventDispatch;
use App\Events\WorkspaceEvent;
use App\Models\CalendarSubscription;
use App\Models\FileVersion;
use App\Models\MailAccount;
use App\Models\SchedulingObject;
use App\Services\Auth\RefreshTokenRepository;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\JmapPushStateResolver;
use App\Services\Jmap\Push\PushSourceRegistry;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Native\NativeDeviceSessions;
use App\Services\Versions\WriteKind;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\ConfiguresMcp;
use Tests\Support\DriveTestFixtures;
use Tests\Support\Projects\ProjectsOverJmap;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * One test for the contract of every push source (Epic #2525, chunk `live-conformance`).
 *
 * It loops {@see PushSourceRegistry}, so a new source is held to the contract without anyone
 * remembering to add a test:
 *
 * - the source is listed in this file, either with a write that must move it, or as covered by
 *   a dedicated state test (the sources whose world needs its own fixtures);
 * - its types are in the golden file, so the id hash cannot drift unseen;
 * - the empty state is stable (asking twice gives the same bytes);
 * - a write the user can read moves the id hash (what decides a ring) of the users who can read it, and never the state
 *   of a user who cannot (the outsider, `carol`, shares no Team and no folder with the actor);
 * - the state is opaque: no user name, path or address in it.
 *
 * Nothing here waits on a clock or a timing bound, so it does not depend on machine load.
 * The scaffold `pnpm run live:new` adds a row to {@see self::WRITES} or {@see self::DEDICATED}.
 */
final class PushSourceConformanceTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use ConfiguresMcp;
    use DriveTestFixtures;
    use ProjectsOverJmap;
    use TasksOverJmap;

    /**
     * Sources whose state is proved with fixtures of their own: source name => the test class.
     *
     * @var array<string, class-string>
     */
    private const DEDICATED = [
        'docthreads' => JmapPushDocThreadStateTest::class,
        'threads' => JmapPushThreadEntryStateTest::class,
        'rtcrooms' => JmapPushRtcRoomStateTest::class,
        'meetcalls' => JmapPushMeetCallStateTest::class,
        'teamavailability' => JmapPushTeamAvailabilityStateTest::class,
        'adminusers' => JmapAdminDirectoryTest::class,
        'adminteams' => JmapAdminDirectoryTest::class,
        // Admin only (#3232): written to through the admin's own fixtures.
        'federationprovider' => JmapPushAdminFederationStateTest::class,
        'federationpartners' => JmapPushAdminFederationStateTest::class,
        'federationidentities' => JmapPushAdminFederationStateTest::class,
        'federationinvitations' => JmapPushAdminFederationStateTest::class,
        'federationclients' => JmapPushAdminFederationStateTest::class,
        'adminsettings' => JmapPushAdminStateTest::class,
        'adminsecuritypolicy' => JmapPushAdminStateTest::class,
        'adminjobs' => JmapPushAdminStateTest::class,
        'adminbackups' => JmapPushAdminStateTest::class,
    ];

    /** Sources written to through the generic world; keys of the `writes()` table. */
    private const WRITES = [
        'calendars', 'notes', 'tasks', 'contacts', 'chat', 'files', 'inbox', 'projects', 'mail', 'versions',
        'fileshares', 'settings', 'calendarinbox', 'calendarsubscriptions', 'calendarsettings', 'apppasswords',
        'devices', 'mcpgrants', 'teams',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->setUpCalendarsFixtures();
        $this->seedDefaultCalendarFor('bob');
        $this->seedDefaultCalendarFor('carol');
        $this->seedSharedTeam('team', 'bob', 'alice');
        $this->appointTeamAdmin('team', 'alice');
        Cache::flush();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_every_registered_source_is_covered_and_no_row_is_stale(): void
    {
        $names = array_map(static fn ($source) => $source->name(), app(PushSourceRegistry::class)->sources());
        $listed = [...self::WRITES, ...array_keys(self::DEDICATED)];

        $this->assertSame([], array_values(array_diff($names, $listed)), 'Add the new source to PushSourceConformanceTest (a write row, or a dedicated test).');
        $this->assertSame([], array_values(array_diff($listed, $names)), 'A row names a source that is not registered any more.');
        $this->assertSame(array_keys($this->writes()), self::WRITES);
        foreach (self::DEDICATED as $source => $class) {
            $this->assertTrue(class_exists($class), $source);
        }
    }

    public function test_every_type_is_in_the_golden_file(): void
    {
        $golden = json_decode((string) file_get_contents(__DIR__.'/fixtures/jmap-push-state-golden.json'), true, 512, JSON_THROW_ON_ERROR);
        $recorded = [];
        foreach ($golden as $step) {
            foreach ($step as $types) {
                $recorded = [...$recorded, ...array_keys($types)];
            }
        }
        // TeamAvailability was added after the golden timeline, and the admin types (#3231) are
        // left out of it; their own state tests pin their states.
        $missing = array_diff(app(PushSourceRegistry::class)->types(), array_unique($recorded), [
            'TeamAvailability', ...JmapPushStateGoldenTest::ADMIN_TYPES,
        ]);

        $this->assertSame([], array_values($missing), 'Record the new type in the golden timeline (JmapPushStateGoldenTest).');
    }

    public function test_the_empty_state_is_stable_and_never_blank(): void
    {
        $first = $this->states('carol');
        $second = $this->states('carol');

        $this->assertSame($first, $second);
        foreach ($first as $type => $state) {
            $this->assertNotSame('', $state, $type.' has a blank state');
        }
    }

    public function test_a_write_moves_who_can_read_it_and_never_an_outsider(): void
    {
        $registry = app(PushSourceRegistry::class);
        foreach ($this->writes() as $name => [$write, $movers]) {
            $types = $this->typesOf($registry, $name);
            $before = ['carol' => $this->states('carol', 'hash'), ...array_combine($movers, array_map(fn ($u) => $this->states($u, 'hash'), $movers))];

            $write();

            foreach ($movers as $user) {
                $this->assertNotSame($this->only($before[$user], $types), $this->only($this->states($user, 'hash'), $types), "$name: $user should see the write");
            }
            $this->assertSame($this->only($before['carol'], $types), $this->only($this->states('carol', 'hash'), $types), "$name: an outsider must not see the write");
        }
    }

    public function test_no_state_carries_a_name_a_path_or_an_address(): void
    {
        foreach ($this->writes() as [$write]) {
            $write();
        }

        foreach (['bob', 'alice', 'carol'] as $user) {
            foreach ($this->states($user) as $type => $state) {
                $this->assertDoesNotMatchRegularExpression('/bob|alice|carol|\/users|\/groups|@/i', $state, "$type leaks an identity or a path for $user");
            }
        }
    }

    /**
     * @return array<string, array{0: \Closure(): void, 1: list<string>}> source => [the write, who must see it]
     */
    private function writes(): array
    {
        $bob = fn () => $this->issueBearerTokenFor('bob');
        $alice = fn () => $this->issueBearerTokenFor('alice');

        return [
            'calendars' => [fn () => $this->seedEventViaPdo('bob', 'conf.ics', $this->sampleIcs('Conf', 'conformance-uid', '20300101T100000Z', '20300101T110000Z')), ['bob']],
            'notes' => [fn () => $this->withBearer($bob())->postJson('/api/v1/notes/notebooks', ['name' => 'Ideas'])->assertCreated(), ['bob']],
            'tasks' => [fn () => $this->tasksAs('bob', $bob())->createTaskList(['name' => 'Chores'])->assertSucceeded(), ['bob']],
            'contacts' => [fn () => $this->addCardFor('bob'), ['bob']],
            'chat' => [fn () => app(ChatChannelRepository::class)->openDm('bob', 'alice'), ['bob', 'alice']],
            'files' => [fn () => $this->createDriveFile($bob(), '/users/bob', 'a.md'), ['bob']],
            'inbox' => [fn () => app(EventDispatch::class)->fire(WorkspaceEvent::make(
                actor: 'alice',
                domain: 'docs',
                action: 'shared',
                target: '/users/alice/doc.md',
                data: ['recipients' => ['bob'], 'title' => 'First', 'navigate' => '/docs', 'dedupe_key' => 'conf-1'],
            )), ['bob']],
            'projects' => [function () use ($alice) {
                $response = $this->withBearer($alice())->projects()->create(['teamSlug' => 'team', 'name' => 'Launch']);
                $this->assertContains($response->getStatusCode(), [200, 201]);
            }, ['alice', 'bob']],
            // A fetch that found mail in the Team's mail account: both members' mail state moves.
            'mail' => [function (): void {
                $account = MailAccount::query()->create([
                    'jmap_id' => 'mail-conform001', 'owner_type' => MailAccount::OWNER_TEAM, 'owner_id' => 'team',
                    'display_name' => 'Team', 'email' => 'team@example.test',
                    'imap_host' => 'imap.example.test', 'imap_port' => 993, 'imap_security' => 'ssl', 'imap_login' => 'team',
                    'imap_password_enc' => 'sealed', 'smtp_host' => 'smtp.example.test', 'smtp_port' => 465, 'smtp_security' => 'ssl',
                    'created_at' => time(), 'updated_at' => time(),
                ]);
                app(MailChangeLog::class)->record($account, MailChangeLog::EMAIL, 1, MailChangeLog::CREATED);
            }, ['alice', 'bob']],
            'versions' => [fn () => $this->recordVersionOf('bob', 'history.md'), ['bob']],
            'fileshares' => [function () use ($bob) {
                $this->createDriveFile($bob(), '/users/bob', 'shared.md');
                $this->shareJmap('POST', '/api/v1/files/shares', [
                    'path' => '/users/bob/shared.md',
                    'kind' => 'member',
                    'defaultAccess' => 'view',
                    'shareWith' => ['alice' => ['access' => 'view']],
                ], ['Authorization' => 'Bearer '.$bob()])->assertCreated();
            }, ['bob', 'alice']],
            // Only the user reads their own settings: a Team mate's state stays put.
            'settings' => [function () use ($alice) {
                $this->withBearer($alice())->postJson('/api/v1/jmap', [
                    'using' => [JmapCapabilities::CORE, JmapCapabilities::SETTINGS],
                    'methodCalls' => [['UserSettings/set', ['accountId' => 'alice', 'update' => ['singleton' => ['displayName' => 'Alice Writer']]], 'c1']],
                ])->assertOk()->assertJsonPath('methodResponses.0.1.updated.singleton', null);
            }, ['alice']],
            'calendarinbox' => [fn () => SchedulingObject::query()->create([
                'principaluri' => 'principals/bob',
                'calendardata' => $this->sampleIcs('Invite', 'conformance-invite', '20300102T100000Z', '20300102T110000Z'),
                'uri' => 'conformance-invite.ics',
                'lastmodified' => time(),
                'etag' => md5('conformance-invite'),
                'size' => 10,
            ]), ['bob']],
            'calendarsubscriptions' => [fn () => CalendarSubscription::query()->create([
                'id' => '00000000-0000-4000-8000-00000000c0f0',
                'username' => 'bob',
                'principal_uri' => 'principals/bob',
                'calendar_uri' => 'conformance-feed',
                'url' => 'https://example.org/feed.ics',
                'name' => 'Feed',
                'last_fetched_at' => now(),
            ]), ['bob']],
            'calendarsettings' => [fn () => $this->withBearer($bob())->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDAR_SETTINGS],
                'methodCalls' => [['WorkingHours/set', ['accountId' => 'bob', 'update' => ['singleton' => ['enabled' => true, 'timeZone' => 'Europe/Amsterdam']]], 'w']],
            ])->assertJsonPath('methodResponses.0.1.updated.singleton.enabled', true), ['bob']],
            'apppasswords' => [function () use ($bob): void {
                $set = $this->withBearer($bob())->postJson('/api/v1/jmap', [
                    'using' => [JmapCapabilities::CORE, JmapCapabilities::ACCOUNT_SECURITY],
                    'methodCalls' => [['AppPassword/set', ['accountId' => 'bob', 'create' => ['n' => ['name' => 'Phone', 'currentPassword' => 'secret']]], 's']],
                ])->assertOk();
                $this->assertNotNull($set->json('methodResponses.0.1.created.n.id'));
            }, ['bob']],
            'devices' => [function (): void {
                $id = (string) Str::ulid();
                app(NativeDeviceSessions::class)->register($id, 'bob', 'wegotdrive', 'Mac');
                app(RefreshTokenRepository::class)->issue('bob', 'user', $id);
            }, ['bob']],
            'mcpgrants' => [fn () => $this->issueMcpGrant($this->mcpUser('bob'), $this->mcpClient()), ['bob']],
            // The team admin appoints bob over JMAP (#3227): both members read the role.
            'teams' => [fn () => $this->withBearer($alice())->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::TEAMS],
                'methodCalls' => [['Team/set', ['accountId' => 'alice', 'update' => ['team' => ['members/bob/isTeamAdmin' => true]]], 'c0']],
            ])->assertOk()->assertJsonPath('methodResponses.0.1.updated', ['team' => null]), ['alice', 'bob']],
        ];
    }

    /** A version row of a file in bob's Drive: the observer bumps the file's version markers (#3225). */
    private function recordVersionOf(string $username, string $name): void
    {
        $key = ltrim($this->seedPrivateFile($username, $name, "one\n"), '/');
        $index = app(FileNodeIndexService::class);
        $node = $index->liveByKey($key) ?? $index->recordCreate($key, null, null, WriteKind::Discovered);
        $this->assertNotNull($node);
        FileVersion::query()->create([
            'version_id' => strtoupper((string) Str::ulid()),
            'document_id' => (string) $node->node_id,
            'kind' => FileVersion::KIND_OPEN,
            'content_sha256' => hash('sha256', "one\n"),
            'size_bytes' => 4,
            'opened_at' => now(),
            'last_write_at' => now(),
        ]);
    }

    private function addCardFor(string $username): void
    {
        app(AddressBookProvisioner::class)->ensureForPrincipal('principals/'.$username, ucfirst($username));
        $carddav = WgwCardBackend::fromConnection();
        foreach ($carddav->getAddressBooksForUser('principals/'.$username) as $book) {
            if (($book['uri'] ?? '') === 'default') {
                $carddav->createCard((int) $book['id'], 'conf.vcf', "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Jane Doe\r\nUID:conformance-card\r\nEND:VCARD\r\n");

                return;
            }
        }
        $this->fail("No default address book for $username");
    }

    /**
     * @return list<string>
     */
    private function typesOf(PushSourceRegistry $registry, string $name): array
    {
        foreach ($registry->sources() as $source) {
            if ($source->name() === $name) {
                return $source->types();
            }
        }
        $this->fail("No source called $name");
    }

    /**
     * @param  array<string, string>  $states
     * @param  list<string>  $types
     * @return array<string, string>
     */
    private function only(array $states, array $types): array
    {
        return array_intersect_key($states, array_flip($types));
    }

    /**
     * Every enabled type's `state` (or its id `hash`) for a user, cold (a fresh resolver).
     *
     * @return array<string, string>
     */
    private function states(string $user, string $field = 'state'): array
    {
        $resolver = app()->make(JmapPushStateResolver::class);
        $resolved = $resolver->resolve($user, $resolver->enabledTypes(null, $user))['states'];

        return array_map(static fn (array $row) => $row[$field], $resolved);
    }
}
