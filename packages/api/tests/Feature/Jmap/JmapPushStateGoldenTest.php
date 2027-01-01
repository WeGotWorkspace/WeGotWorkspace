<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Events\EventDispatch;
use App\Events\WorkspaceEvent;
use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Jmap\FileNodes\FileNodeSyncState;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\Push\JmapPushEventId;
use App\Services\Jmap\Push\JmapPushStateResolver;
use App\Services\Tasks\TaskListRepository;
use App\Services\Teams\TeamObjects;
use App\Support\WgwSettings;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;
use Ramsey\Uuid\Uuid;
use Symfony\Component\Uid\Ulid;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithJmapEventSource;
use Tests\Support\Projects\ProjectsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Golden test of the push states (Epic #2525, chunk `live-server-registry`).
 *
 * One timeline of 21 steps. After each step the resolver is asked for every push
 * type of three users and the `state` and the id `hash` of each are dumped. The
 * dumps are compared with `fixtures/jmap-push-state-golden.json`, byte for byte.
 * The file was recorded on the resolver before it became a registry of one class
 * per source, so a refactor that moves a state or a hash fails here: a wrong
 * change makes every browser think everything changed and pull everything.
 *
 * To record again after a deliberate change (with the diff explained in the PR):
 * `WGW_GOLDEN_UPDATE=1 vendor/bin/phpunit tests/Feature/Jmap/JmapPushStateGoldenTest.php`.
 */
final class JmapPushStateGoldenTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use DriveTestFixtures;
    use InteractsWithJmapEventSource;
    use ProjectsOverJmap;

    private const GOLDEN = __DIR__.'/fixtures/jmap-push-state-golden.json';

    /** @var array<string, array<string, array<string, array{state: string, hash: string}>>> */
    private array $dumps = [];

    /** The admin types (#3231): proved by JmapPushAdminStateTest, not recorded here. */
    public const ADMIN_TYPES = ['AdminSettings', 'AdminSecurityPolicy', 'AdminJob', 'AdminBackup'];

    /** @var list<string> */
    private array $leftOut = ['TeamAvailability', ...self::ADMIN_TYPES];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->setUpCalendarsFixtures();
        // The Drive identity already exists, so the Calendars matrix returned early.
        $this->seedDefaultCalendarFor('bob');
        $this->seedDefaultCalendarFor('carol');
        Cache::flush();
        // The `Project` state names Project ids (#3226): number them, so the dumps stay byte-stable.
        $next = 0;
        Str::createUlidsUsing(static function () use (&$next): Ulid {
            $next++;

            return new Ulid(sprintf('01J%023d', $next));
        });
    }

    protected function tearDown(): void
    {
        Str::createUuidsNormally();
        Str::createUlidsNormally();
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_the_21_state_dumps_are_byte_identical_to_the_recorded_golden_file(): void
    {
        $bob = $this->issueBearerTokenFor('bob');
        $alice = $this->issueBearerTokenFor('alice');
        $this->seedSharedTeam('team', 'bob', 'alice');
        $this->appointTeamAdmin('team', 'alice');

        $this->dump('01 fresh');

        $this->seedEventViaPdo('bob', 'standup.ics', $this->sampleIcs('Standup', 'golden-uid-1', '20300101T100000Z', '20300101T110000Z'));
        $this->dump('02 calendar event');

        $this->seedNamedCalendarFor('bob', 'work', 'Work');
        $this->dump('03 second calendar');

        $this->withBearer($bob)->postJson('/api/v1/notes/notebooks', ['name' => 'Ideas'])->assertCreated();
        $this->dump('04 notebook');

        // Straight to the repository the REST route used: a `/jmap` request would also
        // provision the other apps' default collections and change the golden dumps.
        app(TaskListRepository::class)->create('bob', ['name' => 'Chores']);
        $this->dump('05 task list');

        app(AddressBookProvisioner::class)->ensureForPrincipal('principals/bob', 'Bob');
        $this->dump('06 address book');

        // A named channel gets a random uri, which is part of the state: not reproducible here.
        app(ChatChannelRepository::class)->openDm('bob', 'alice');
        $this->dump('07 direct message');

        $this->withBearer($bob)->postJson('/api/v1/notes/notebooks', ['name' => 'Journal'])->assertCreated();
        $this->dump('08 second notebook');

        $this->notify(['bob', 'alice'], 'doc-1', 'First');
        $this->dump('09 notification');

        $this->notify(['bob'], 'doc-2', 'Second');
        $this->dump('10 second notification');

        $this->createDriveDirectory('/users/bob', 'Plans');
        $this->dump('11 drive folder');

        $this->createDriveFile($bob, '/users/bob/Plans', 'a.md');
        $this->dump('12 drive file');

        $this->createDriveFile($bob, '/users/carol', 'c.md');
        $this->dump('13 write in a root bob cannot read');

        $this->createDriveFile($alice, '/groups/team', 'team.md');
        $this->dump('14 team folder file');

        $this->seedSharedTeam('team', 'carol');
        $this->dump('15 carol joins the team');

        // Share ids are random and part of the grant pairs: pin them. The FileShare state
        // hashes each share's timestamps, so the clock is pinned too.
        Carbon::setTestNow('2030-01-01 12:00:00');
        $n = 0;
        Str::createUuidsUsing(static function () use (&$n) {
            return Uuid::fromString(sprintf('00000000-0000-4000-8000-%012d', ++$n));
        });
        $this->createDriveDirectory('/users/alice', 'Shared');
        $shareId = (string) $this->withBearer($alice)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/alice/Shared',
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['carol' => ['access' => 'view']],
        ])->assertCreated()->json('data.id');
        $this->dump('16 share with carol');

        $this->withBearer($alice)->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId)->assertSuccessful();
        $this->dump('17 share revoked');
        Carbon::setTestNow();

        $project = $this->withBearer($alice)->projects()->create(['teamSlug' => 'team', 'name' => 'Launch']);
        $this->assertContains($project->getStatusCode(), [200, 201]);
        // A Project makes a chat channel with a random uri that is part of the chat state:
        // from here on the two chat types are left out of the dumps.
        $this->leftOut = ['TeamAvailability', ...self::ADMIN_TYPES, 'ChatMessage', 'ChatChannel'];
        $this->dump('18 project');

        $this->setAppSetting(WgwSettings::TASKS_ENABLED, false);
        $this->dump('19 tasks app disabled');

        $this->setAppSetting(WgwSettings::TASKS_ENABLED, true);
        $this->setAppSetting(WgwSettings::CONTACTS_ENABLED, false);
        $this->dump('20 contacts app disabled');

        $this->setAppSetting(WgwSettings::CONTACTS_ENABLED, true);
        $this->seedEventViaPdo('bob', 'review.ics', $this->sampleIcs('Review', 'golden-uid-2', '20300102T100000Z', '20300102T110000Z'), 'work');
        $this->dump('21 event in the second calendar');

        $this->assertCount(21, $this->dumps);
        $json = json_encode($this->dumps, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR)."\n";
        if (getenv('WGW_GOLDEN_UPDATE') === '1') {
            file_put_contents(self::GOLDEN, $json);
        }
        $this->assertFileExists(self::GOLDEN);
        $this->assertSame((string) file_get_contents(self::GOLDEN), $json);
    }

    /**
     * Every enabled push type for bob, alice and carol, cold (a fresh resolver each time).
     */
    private function dump(string $name): void
    {
        $dump = [];
        // The resolver runs outside a request here: drop the principal the last HTTP call left on the
        // app's request, or the admin gate would read its token role instead of `users.is_admin`.
        request()->attributes->remove(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        foreach (['bob', 'alice', 'carol'] as $user) {
            $resolver = app()->make(JmapPushStateResolver::class);
            $types = $resolver->enabledTypes(null, $user);
            $types = array_values(array_diff($types, $this->leftOut));
            $states = $resolver->resolve($user, $types)['states'];
            if (isset($states['FileNode'])) {
                // The token is keyed on the auto-increment user id (not stable on MySQL): dump the
                // sequence it carries, and check its shape apart from the golden file.
                $state = $states['FileNode']['state'];
                $this->assertMatchesRegularExpression('/^[0-9a-f]{32}\.[0-9a-f]{32}$/', $state);
                $seq = app(FileNodeSyncState::class)->seqOf($user, $state);
                $states['FileNode']['state'] = $seq.substr($state, strpos($state, '.'));
            }
            if (isset($states['Team'])) {
                $states['Team'] = $this->teamStateBySlug($states['Team']['state']);
            }
            $dump[$user] = $states;
        }
        $this->dumps[$name] = $dump;
    }

    /**
     * The `Team` state is keyed on the auto-increment group principal id (not stable on MySQL):
     * dump it keyed on the Team slug instead, with the id hash of that form.
     *
     * @return array{state: string, hash: string}
     */
    private function teamStateBySlug(string $state): array
    {
        $tokens = JmapAccountStateCodec::decompose($state);
        $this->assertIsArray($tokens, $state);
        $slugs = app(TeamObjects::class)->slugsOfPrincipalIds(array_map(strval(...), array_keys($tokens)));
        $bySlug = [];
        foreach ($tokens as $id => $token) {
            $this->assertArrayHasKey((int) $id, $slugs, $state);
            $bySlug[$slugs[(int) $id]] = $token;
        }
        $normalized = JmapAccountStateCodec::compose($bySlug);

        return ['state' => $normalized, 'hash' => JmapPushEventId::hash('Team', $normalized)];
    }

    /**
     * @param  list<string>  $recipients
     */
    private function notify(array $recipients, string $key, string $title): void
    {
        app(EventDispatch::class)->fire(WorkspaceEvent::make(
            actor: 'bob',
            domain: 'docs',
            action: 'shared',
            target: '/users/bob/doc.md',
            data: ['recipients' => $recipients, 'title' => $title, 'navigate' => '/docs', 'dedupe_key' => $key],
        ));
    }
}
