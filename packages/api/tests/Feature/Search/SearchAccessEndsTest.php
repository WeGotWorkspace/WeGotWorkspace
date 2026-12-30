<?php

declare(strict_types=1);

namespace Tests\Feature\Search;

use App\Models\GroupMember;
use App\Models\Principal;
use App\Models\SearchDocument;
use App\Models\User;
use App\Services\Auth\JwtTokenService;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Jmap\FileNodes\FileNodeReindexer;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Search\SearchDocumentCollectionBackfill;
use App\Services\Search\SearchIndexerService;
use App\Storage\WgwStorage;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\ConfiguresAppSettings;
use Tests\Support\Projects\ProjectsJmapClient;
use Tests\Support\Tasks\TasksJmapClient;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwTestDisks;

/**
 * Search shows an item only while the caller can still open it. When access
 * ends (share revoked, group left, Project archived) its title and snippet
 * leave the results at once, before any reindex. Calendar objects are not in
 * search at all (#3035).
 */
final class SearchAccessEndsTest extends WgwDatabaseTestCase
{
    use ConfiguresAppSettings;
    use TasksOverJmap;
    use ThreadsOverJmap;

    private const OWNER = 'carol';

    private const SHAREE = 'member';

    private const GROUP = 'crew';

    private string $dataDir = '';

    /** @var array<string, string> */
    private array $tokens = [];

    protected function setUp(): void
    {
        parent::setUp();

        $this->dataDir = storage_path('framework/testing/wgw-search-access-'.uniqid('', true));
        foreach (['users/'.self::OWNER, 'users/'.self::SHAREE, 'groups/'.self::GROUP] as $home) {
            File::ensureDirectoryExists($this->dataDir.'/files/'.$home);
        }
        WgwTestDisks::refresh($this->dataDir);
        $this->configureWgwJwtKeys();

        $this->seedWgwUser(self::OWNER, displayName: 'Carol');
        $this->seedWgwUser(self::SHAREE, displayName: 'Member');
        $member = Principal::forUsername(self::SHAREE);
        $this->assertNotNull($member);
        $this->addPrincipalToGroup($this->seedWgwGroup('principals/groups/'.self::GROUP, 'Crew'), $member);
        $this->setAppSettings([
            WgwSettings::FILES_ENABLED => true,
            WgwSettings::CALENDAR_ENABLED => true,
            WgwSettings::CONTACTS_ENABLED => true,
            WgwSettings::TASKS_ENABLED => true,
            WgwSettings::NOTES_ENABLED => true,
        ]);
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        if ($this->dataDir !== '' && File::isDirectory($this->dataDir)) {
            File::deleteDirectory($this->dataDir);
        }

        parent::tearDown();
    }

    #[DataProvider('projectSources')]
    public function test_an_archived_projects_items_leave_results_and_content(string $source): void
    {
        $marker = 'zqarchive'.$source;
        $this->seedSharedTeam(self::GROUP, self::OWNER);
        $this->appointTeamAdmin(self::GROUP, self::OWNER);
        $project = (array) $this->projectsAs(self::OWNER)->create(['teamSlug' => self::GROUP, 'name' => $marker])->assertCreated()->json();
        $resources = (array) $project['resources'];
        match ($source) {
            'note' => $this->as(self::OWNER, 'POST', '/notes/items', ['notebookId' => (string) $resources['notebookId'], 'title' => $marker.' note', 'body' => $marker.' note body'])->assertCreated(),
            'task' => $this->tasks(self::OWNER)->create(['taskListIds' => [(string) $resources['taskListId'] => true], 'title' => $marker.' task'])->assertSucceeded(),
            default => $this->jmap(self::OWNER, JmapCapabilities::CALENDARS, [
                ['CalendarEvent/set', ['accountId' => self::OWNER, 'create' => ['e' => [
                    'calendarIds' => [(string) $resources['calendarId'] => true],
                    'title' => $marker.' event',
                    'start' => gmdate('Y-m-d\TH:i:s\Z', strtotime('+2 days 14:00 UTC')),
                    'end' => gmdate('Y-m-d\TH:i:s\Z', strtotime('+2 days 15:00 UTC')),
                ]]], 'c0'],
            ]),
        };
        $this->reindex();
        $before = $this->hits(self::SHAREE, $marker);
        $this->assertNotSame([], $before, 'A member finds the Project item while it is live.');

        $this->projectsAs(self::OWNER)->archive((string) $project['id'])->assertOk();

        $this->assertSame([], $this->hits(self::SHAREE, $marker));
        $this->assertSame([], $this->hits(self::OWNER, $marker));
    }

    /**
     * @return iterable<string, array{0: string}>
     */
    public static function projectSources(): iterable
    {
        foreach (['note', 'task', 'event'] as $source) {
            yield $source => [$source];
        }
    }

    public function test_leaving_a_group_drops_every_group_source_from_results(): void
    {
        $marker = 'zqformergroup';
        foreach (['note', 'task', 'event', 'chat'] as $source) {
            $this->createCollection($source, $marker, self::GROUP, self::SHAREE);
        }
        $this->createGroupContact($marker);
        app(WgwStorage::class)->files()->put('groups/'.self::GROUP.'/'.$marker.'-file.md', '# '.$marker." file\n");
        $docPath = '/groups/'.self::GROUP.'/'.$marker.'-doc.md';
        app(WgwStorage::class)->files()->put(ltrim($docPath, '/'), "# Doc\n\nBody\n");
        $this->reindex();
        $this->threadsAs(self::SHAREE, $this->token(self::SHAREE))->createDocThread($docPath, [
            'id' => (string) Str::ulid(), 'kind' => 'comment', 'body' => $marker.' thread comment', 'anchorText' => 'Doc',
        ])->assertSucceeded();
        $this->reindex();
        $types = array_unique(array_column($this->hits(self::SHAREE, $marker), 'sourceType'));
        sort($types);
        // Notes, tasks, events, chat and comments are not in search (#3035).
        $this->assertSame(['carddav', 'file'], $types, 'the member finds every searchable group source');

        GroupMember::query()
            ->where('principal_id', Principal::query()->where('uri', 'principals/groups/'.self::GROUP)->value('id'))
            ->where('member_id', Principal::forUsername(self::SHAREE)?->id)
            ->delete();

        $this->assertSame([], $this->hits(self::SHAREE, $marker));
    }

    public function test_a_revoked_drive_or_address_book_share_never_surfaces_the_owners_items(): void
    {
        $marker = 'zqdriveshare';
        $docPath = '/users/'.self::OWNER.'/'.$marker.'-doc.md';
        app(WgwStorage::class)->files()->put(ltrim($docPath, '/'), '# '.$marker." doc\n\nBody\n");
        $this->reindex();
        $shareId = (string) $this->as(self::OWNER, 'POST', '/files/shares', [
            'path' => $docPath, 'kind' => 'member', 'defaultAccess' => 'view',
            'shareWith' => [self::SHAREE => ['access' => 'edit']],
        ])->assertCreated()->json('data.id');
        $this->threadsAs(self::OWNER, $this->token(self::OWNER))->createDocThread($docPath, [
            'id' => (string) Str::ulid(), 'kind' => 'comment', 'body' => $marker.' thread comment', 'anchorText' => 'Doc',
        ])->assertSucceeded();
        app(AddressBookProvisioner::class)->ensureForPrincipal('principals/'.self::OWNER, 'Carol');
        $this->jmap(self::OWNER, JmapCapabilities::CONTACTS, [
            ['ContactCard/set', ['accountId' => self::OWNER, 'create' => ['k' => [
                'addressBookIds' => ['default' => true], 'name' => ['full' => $marker.' contact'],
            ]]], 'c0'],
        ]);
        $this->jmap(self::OWNER, JmapCapabilities::CONTACTS, [
            ['AddressBook/set', ['accountId' => self::OWNER, 'update' => ['default' => ['shareWith' => [self::SHAREE => ['mayRead' => true]]]]], 'c0'],
        ]);
        $this->reindex();

        $this->as(self::OWNER, 'DELETE', '/files/shares/'.$shareId)->assertOk();
        $this->jmap(self::OWNER, JmapCapabilities::CONTACTS, [
            ['AddressBook/set', ['accountId' => self::OWNER, 'update' => ['default' => ['shareWith' => null]]], 'c0'],
        ]);

        $this->assertSame([], $this->hits(self::SHAREE, $marker));
        $this->assertCount(2, $this->hits(self::OWNER, $marker), 'doc and contact stay findable for the owner');
    }

    public function test_the_backfill_links_existing_contact_rows(): void
    {
        $marker = 'zqbackfill';
        $this->createGroupContact($marker);
        $this->reindex();
        // Rows as indexed before collection ids existed.
        SearchDocument::query()->where('source_type', 'carddav')->update(['collection_id' => null, 'object_id' => null]);
        $this->assertSame([], $this->hits(self::SHAREE, $marker), 'unlinked rows stay hidden');

        app(SearchDocumentCollectionBackfill::class)->run();

        $this->assertSame(['carddav'], array_column($this->hits(self::SHAREE, $marker), 'sourceType'), 'the member finds the group contact again');
    }

    /**
     * Creates a collection holding one item titled "<marker> <source>" and
     * returns the collection id.
     */
    private function createCollection(string $source, string $marker, ?string $group = null, ?string $creator = null): string
    {
        $creator ??= self::OWNER;
        $groupPayload = $group === null ? [] : ['groupSlug' => $group];
        if ($group !== null) {
            // Adding a collection to a Team is for its team admins (#2278).
            $this->appointTeamAdmin($group, $creator);
        }

        switch ($source) {
            case 'note':
                $id = (string) $this->as($creator, 'POST', '/notes/notebooks', ['name' => $marker.' notebook'] + $groupPayload)->assertCreated()->json('id');
                $this->as($creator, 'POST', '/notes/items', ['notebookId' => $id, 'title' => $marker.' note', 'body' => $marker.' note body'])->assertCreated();

                return $id;
            case 'task':
                $id = (string) $this->tasks($creator)->createTaskList(['name' => $marker.' list'] + $groupPayload)->assertSucceeded()->json('id');
                $this->tasks($creator)->create(['taskListIds' => [$id => true], 'title' => $marker.' task'])->assertSucceeded();

                return $id;
            case 'chat':
                $id = (string) $this->as($creator, 'POST', '/chat/channels', ['name' => $marker.' channel', 'kind' => 'channel'] + $groupPayload)->assertCreated()->json('id');
                $this->as($creator, 'POST', '/chat/channels/'.$id.'/messages', ['id' => (string) Str::ulid(), 'body' => $marker.' chat message'])->assertCreated();

                return $id;
            default:
                $id = (string) $this->jmap($creator, JmapCapabilities::CALENDARS, [
                    ['Calendar/set', ['accountId' => $creator, 'create' => ['c' => ['name' => $marker.' calendar'] + $groupPayload]], 'c0'],
                ])->json('methodResponses.0.1.created.c.id');
                $this->jmap($creator, JmapCapabilities::CALENDARS, [
                    ['CalendarEvent/set', ['accountId' => $creator, 'create' => ['e' => [
                        'calendarIds' => [$id => true],
                        'title' => $marker.' event',
                        'start' => gmdate('Y-m-d\TH:i:s\Z', strtotime('+2 days 14:00 UTC')),
                        'end' => gmdate('Y-m-d\TH:i:s\Z', strtotime('+2 days 15:00 UTC')),
                    ]]], 'c0'],
                ])->assertJsonStructure(['methodResponses' => [['1' => ['created' => ['e' => ['id']]]]]]);

                return $id;
        }
    }

    private function createGroupContact(string $marker): void
    {
        app(AddressBookProvisioner::class)->ensureForGroupPrincipal('principals/groups/'.self::GROUP, 'Crew');
        $this->jmap(self::SHAREE, JmapCapabilities::CONTACTS, [
            ['ContactCard/set', ['accountId' => self::SHAREE, 'create' => ['k' => [
                'addressBookIds' => ['group-'.self::GROUP => true],
                'name' => ['full' => $marker.' contact'],
            ]]], 'c0'],
        ])->assertJsonStructure(['methodResponses' => [['1' => ['created' => ['k' => ['id']]]]]]);
    }

    /**
     * The id of the first object in a JSON tree whose `$field` equals `$value`.
     */
    private function findId(mixed $tree, string $value, string $field = 'name'): ?string
    {
        if (! is_array($tree)) {
            return null;
        }
        if (($tree[$field] ?? null) === $value && isset($tree['id'])) {
            return (string) $tree['id'];
        }
        foreach ($tree as $child) {
            $found = $this->findId($child, $value, $field);
            if ($found !== null) {
                return $found;
            }
        }

        return null;
    }

    /** The full reindex an admin search job runs. */
    private function reindex(): void
    {
        app(FileNodeReindexer::class)->reindexAll();
        app(SearchIndexerService::class)->reindexAllFromFileNodes();
    }

    /**
     * Results whose title or snippet carries the marker.
     *
     * @return list<array<string, mixed>>
     */
    private function hits(string $username, string $marker): array
    {
        $results = (array) $this->as($username, 'GET', '/search/results?'.http_build_query(['q' => $marker, 'limit' => 100]))
            ->assertOk()
            ->json('data.results');

        return array_values(array_filter($results, static fn (array $row): bool => str_contains(
            strtolower(((string) ($row['title'] ?? '')).' '.((string) ($row['snippet'] ?? ''))),
            $marker,
        )));
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    private function jmap(string $username, string $capability, array $methodCalls): TestResponse
    {
        return $this->as($username, 'POST', '/jmap', [
            'using' => [JmapCapabilities::CORE, $capability],
            'methodCalls' => $methodCalls,
        ])->assertOk();
    }

    /**
     * @param  array<string, mixed>  $data
     * @param  array<string, string>  $headers
     */
    private function tasks(string $username): TasksJmapClient
    {
        return $this->tasksAs($username, $this->token($username));
    }

    private function token(string $username): string
    {
        return $this->tokens[$username] ??= app(JwtTokenService::class)->issue([
            'sub' => $username,
            'role' => 'user',
            'exp' => time() + 3600,
            'uid' => (int) User::query()->where('username', $username)->value('id'),
        ]);
    }

    /** Projects over JMAP (#3226) as `$username`. */
    private function projectsAs(string $username): ProjectsJmapClient
    {
        $this->token($username);
        $headers = ['Authorization' => 'Bearer '.$this->tokens[$username]];

        return new ProjectsJmapClient(
            fn (string $uri, ?array $body) => $body === null ? $this->getJson($uri, $headers) : $this->postJson($uri, $body, $headers),
        );
    }

    private function as(string $username, string $method, string $uri, array $data = [], array $headers = []): TestResponse
    {
        $this->token($username);
        $headers = ['Authorization' => 'Bearer '.$this->tokens[$username]] + $headers;
        if (self::isRemovedShareRoute($uri)) {
            return $this->shareJmap($method, '/api/v1'.$uri, $data, $headers);
        }

        return $this->json($method, '/api/v1'.$uri, $data, $headers);
    }
}
