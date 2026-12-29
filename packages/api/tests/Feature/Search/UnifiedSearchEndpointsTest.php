<?php

declare(strict_types=1);

namespace Tests\Feature\Search;

use App\Exceptions\ApiHttpException;
use App\Models\Principal;
use App\Services\Jmap\FileNodes\FileNodeReindexer;
use App\Services\Search\SearchIndexerService;
use App\Services\Search\UnifiedSearchService;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwTestDisks;

final class UnifiedSearchEndpointsTest extends WgwDatabaseTestCase
{
    private string $dataDir = '';

    protected function setUp(): void
    {
        parent::setUp();

        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';

        $this->dataDir = storage_path('framework/testing/wgw-search-'.uniqid('', true));
        File::ensureDirectoryExists($this->dataDir.'/files/users/alice');
        WgwTestDisks::refresh($this->dataDir);
        $this->configureWgwJwtKeys();

        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
    }

    protected function tearDown(): void
    {
        if ($this->dataDir !== '' && File::isDirectory($this->dataDir)) {
            File::deleteDirectory($this->dataDir);
        }

        parent::tearDown();
    }

    public function test_unified_search_returns_file_and_contact_hits_but_no_calendar_objects(): void
    {
        app(WgwStorage::class)->files()->put('users/alice/project-plan.md', "# Project plan\nAlpha launch notes");

        DB::connection('wgw')->table('calendars')->insert([
            'id' => 1,
            'synctoken' => 1,
            'components' => 'VEVENT,VTODO,VJOURNAL',
        ]);
        DB::connection('wgw')->table('calendarinstances')->insert([
            'id' => 1,
            'calendarid' => 1,
            'principaluri' => 'principals/alice',
            'access' => 1,
            'uri' => 'default',
            'displayname' => 'Default',
        ]);
        DB::connection('wgw')->table('calendarobjects')->insert([
            'calendardata' => "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:test-1\r\nSUMMARY:Alpha Kickoff\r\nDESCRIPTION:Project alpha planning\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
            'uri' => 'alpha-kickoff.ics',
            'calendarid' => 1,
            'lastmodified' => time(),
            'etag' => '"a1"',
            'size' => 120,
            'componenttype' => 'VEVENT',
            'firstoccurence' => time(),
            'lastoccurence' => time(),
            'uid' => 'test-1',
        ]);

        DB::connection('wgw')->table('addressbooks')->insert([
            'id' => 1,
            'principaluri' => 'principals/alice',
            'displayname' => 'Contacts',
            'uri' => 'default',
            'description' => null,
            'synctoken' => 1,
        ]);
        DB::connection('wgw')->table('cards')->insert([
            'addressbookid' => 1,
            'carddata' => "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Alpha Partner\r\nN:Partner;Alpha;;;\r\nADR;TYPE=HOME:;;Main Street 5;Amsterdam;;;Netherlands\r\nNOTE:Strategic collaborator\r\nEND:VCARD\r\n",
            'uri' => 'alpha-partner.vcf',
            'lastmodified' => time(),
            'etag' => '"c1"',
            'size' => 140,
        ]);

        $this->reindexAll();

        $token = $this->issueBearerToken();
        $response = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => 'alpha',
                'limit' => 20,
            ]));

        $response->assertOk()
            ->assertJsonPath('data.query', 'alpha');

        $results = $response->json('data.results');
        $this->assertIsArray($results);
        $sourceTypes = array_map(static fn (array $row): string => (string) ($row['sourceType'] ?? ''), $results);
        $this->assertContains('file', $sourceTypes);
        $this->assertContains('carddav', $sourceTypes);
        // A reindex leaves calendar objects out of search (#3035).
        $this->assertNotContains('caldav', $sourceTypes);
        $this->assertSame(0, DB::connection('wgw')->table('search_documents')->where('source_type', 'caldav')->count());
    }

    public function test_unified_search_browse_lists_markdown_without_query_in_modified_desc_order(): void
    {
        $storage = app(WgwStorage::class);
        $storage->files()->put('users/alice/older.md', '# Older doc');
        $storage->files()->put('users/alice/newer.md', '# Newer doc');
        $storage->files()->put('users/alice/newest.md', '# Newest doc');

        $this->reindexAll();

        $this->setModifiedTs('users/alice/older.md', 1000);
        $this->setModifiedTs('users/alice/newer.md', 2000);
        $this->setModifiedTs('users/alice/newest.md', 3000);

        $token = $this->issueBearerToken();
        $response = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 50,
            ]));

        $response->assertOk()
            ->assertJsonPath('data.query', '')
            ->assertJsonPath('data.offset', 0)
            ->assertJsonPath('data.limit', 50)
            ->assertJsonPath('data.hasMore', false)
            ->assertJsonPath('data.sources.0', 'file');

        $keys = array_column((array) $response->json('data.results'), 'sourceKey');
        $this->assertSame([
            'users/alice/newest.md',
            'users/alice/newer.md',
            'users/alice/older.md',
        ], $keys);
    }

    public function test_unified_search_sends_modified_at_as_iso_and_the_unix_seconds_for_one_release(): void
    {
        app(WgwStorage::class)->files()->put('users/alice/dated.md', '# Dated doc');
        $this->reindexAll();
        $this->setModifiedTs('users/alice/dated.md', 1_791_201_600);

        $result = $this->withBearer($this->issueBearerToken())
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 50,
            ]))
            ->assertOk()
            ->json('data.results.0');

        $this->assertSame('users/alice/dated.md', $result['sourceKey']);
        $this->assertSame(gmdate('Y-m-d\TH:i:s\Z', 1_791_201_600), $result['modifiedAt']);
        $this->assertSame(1_791_201_600, $result['modifiedTime']);
    }

    public function test_unified_search_file_results_carry_the_file_node_id_in_one_query(): void
    {
        $storage = app(WgwStorage::class);
        foreach (['one', 'two', 'three', 'four'] as $name) {
            $storage->files()->put("users/alice/{$name}.md", "# {$name}");
        }
        $this->reindexAll();

        $token = $this->issueBearerToken();
        $connection = DB::connection('wgw');
        $connection->flushQueryLog();
        $connection->enableQueryLog();
        $response = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 50,
            ]));
        $nodeQueries = array_filter(
            $connection->getQueryLog(),
            static fn (array $query): bool => str_contains((string) $query['query'], 'jmap_file_nodes'),
        );
        $connection->disableQueryLog();

        $response->assertOk();
        $results = (array) $response->json('data.results');
        $this->assertCount(4, $results);
        // One batched lookup for the page, not one per row.
        $this->assertCount(1, $nodeQueries);
        foreach ($results as $result) {
            $this->assertMatchesRegularExpression('/^fn-[0-9a-f]{32}$/', (string) $result['nodeId']);
            // The same id `/files/node` answers for the path.
            $this->withBearer($token)
                ->getJson('/api/v1/files/node?path='.rawurlencode('/'.$result['sourceKey']))
                ->assertOk()
                ->assertJsonPath('data.id', $result['nodeId']);
        }
    }

    public function test_unified_search_leaves_node_id_out_for_a_file_the_index_does_not_know(): void
    {
        app(WgwStorage::class)->files()->put('users/alice/indexed.md', '# Indexed');
        $this->reindexAll();
        // The search row stays, but its FileNode is gone (an out-of-band delete before a reindex).
        DB::connection('wgw')->table('jmap_file_nodes')
            ->where('storage_key', 'users/alice/indexed.md')
            ->delete();

        $response = $this->withBearer($this->issueBearerToken())
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 50,
            ]));

        $response->assertOk()->assertJsonPath('data.results.0.sourceKey', 'users/alice/indexed.md');
        $this->assertArrayNotHasKey('nodeId', (array) $response->json('data.results.0'));
    }

    public function test_unified_search_browse_pages_with_cursor_and_next_cursor(): void
    {
        $storage = app(WgwStorage::class);
        foreach (['a' => 3000, 'b' => 2000, 'c' => 1000] as $name => $ts) {
            $storage->files()->put("users/alice/{$name}.md", '# '.$name);
        }
        $this->reindexAll();
        foreach (['a' => 3000, 'b' => 2000, 'c' => 1000] as $name => $ts) {
            $this->setModifiedTs("users/alice/{$name}.md", $ts);
        }
        $token = $this->issueBearerToken();
        $page = fn (?string $cursor) => $this->withBearer($token)->getJson('/api/v1/search/results?'.http_build_query(array_filter([
            'sources' => ['file'],
            'extensions' => ['md'],
            'limit' => 2,
            'cursor' => $cursor,
        ])))->assertOk();

        $first = $page(null);
        $this->assertSame(['users/alice/a.md', 'users/alice/b.md'], array_column((array) $first->json('list'), 'sourceKey'));
        $cursor = $first->json('nextCursor');
        $this->assertIsString($cursor);

        $second = $page($cursor);
        $this->assertSame(['users/alice/c.md'], array_column((array) $second->json('list'), 'sourceKey'));
        $this->assertNull($second->json('nextCursor'));

        $this->withBearer($token)->getJson('/api/v1/search/results?sources[]=file&cursor=not-a-cursor')
            ->assertStatus(400);
    }

    public function test_unified_search_browse_paginates_with_offset_and_has_more(): void
    {
        $storage = app(WgwStorage::class);
        $storage->files()->put('users/alice/a.md', '# A');
        $storage->files()->put('users/alice/b.md', '# B');
        $storage->files()->put('users/alice/c.md', '# C');

        $this->reindexAll();

        $this->setModifiedTs('users/alice/a.md', 3000);
        $this->setModifiedTs('users/alice/b.md', 2000);
        $this->setModifiedTs('users/alice/c.md', 1000);

        $token = $this->issueBearerToken();

        $page1 = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 2,
                'offset' => 0,
            ]));
        $page1->assertOk()
            ->assertJsonPath('data.offset', 0)
            ->assertJsonPath('data.hasMore', true);
        $page1Keys = array_column((array) $page1->json('data.results'), 'sourceKey');
        $this->assertSame(['users/alice/a.md', 'users/alice/b.md'], $page1Keys);

        $page2 = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 2,
                'offset' => 2,
            ]));
        $page2->assertOk()
            ->assertJsonPath('data.offset', 2)
            ->assertJsonPath('data.hasMore', false);
        $page2Keys = array_column((array) $page2->json('data.results'), 'sourceKey');
        $this->assertSame(['users/alice/c.md'], $page2Keys);

        $this->assertSame([], array_intersect($page1Keys, $page2Keys));
    }

    public function test_unified_search_browse_scopes_to_path_prefix_drive(): void
    {
        $teamGroup = $this->seedWgwGroup('principals/groups/team', 'Team');
        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        $this->addPrincipalToGroup($teamGroup, $alice);

        $storage = app(WgwStorage::class);
        $storage->files()->put('users/alice/my-drive-doc.md', '# My Drive doc');
        $storage->files()->put('groups/team/team-doc.md', '# Team doc');

        $this->reindexAll();

        $token = $this->issueBearerToken();

        $unscoped = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 50,
            ]));
        $unscoped->assertOk();
        $unscopedKeys = array_column((array) $unscoped->json('data.results'), 'sourceKey');
        $this->assertContains('users/alice/my-drive-doc.md', $unscopedKeys);
        $this->assertContains('groups/team/team-doc.md', $unscopedKeys);

        $myDrive = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'path_prefix' => '/users/alice/',
                'limit' => 50,
            ]));
        $myDrive->assertOk()
            ->assertJsonPath('data.filters.path_prefix', 'users/alice');
        $myDriveKeys = array_column((array) $myDrive->json('data.results'), 'sourceKey');
        $this->assertSame(['users/alice/my-drive-doc.md'], $myDriveKeys);

        $teamDrive = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'path_prefix' => 'groups/team',
                'limit' => 50,
            ]));
        $teamDrive->assertOk()
            ->assertJsonPath('data.filters.path_prefix', 'groups/team');
        $teamDriveKeys = array_column((array) $teamDrive->json('data.results'), 'sourceKey');
        $this->assertSame(['groups/team/team-doc.md'], $teamDriveKeys);
    }

    public function test_unified_search_browse_lists_every_file_across_drives_without_extensions(): void
    {
        $teamGroup = $this->seedWgwGroup('principals/groups/team', 'Team');
        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        $this->addPrincipalToGroup($teamGroup, $alice);

        $storage = app(WgwStorage::class);
        $storage->files()->put('users/alice/notes.md', '# Notes');
        $storage->files()->put('users/alice/photo.png', 'png-bytes');
        $storage->files()->put('groups/team/budget.csv', 'a,b');
        $storage->files()->put('users/bob/private.txt', 'bob only');

        $this->reindexAll();

        $token = $this->issueBearerToken();
        $response = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'limit' => 50,
            ]));

        $response->assertOk()->assertJsonPath('data.query', '');
        $keys = array_column((array) $response->json('data.results'), 'sourceKey');
        $this->assertContains('users/alice/notes.md', $keys);
        $this->assertContains('users/alice/photo.png', $keys);
        $this->assertContains('groups/team/budget.csv', $keys);
        $this->assertNotContains('users/bob/private.txt', $keys);
    }

    public function test_unified_search_requires_a_query_unless_browsing_files(): void
    {
        $token = $this->issueBearerToken();

        $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query(['limit' => 10]))
            ->assertStatus(400);

        $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file', 'note'],
                'limit' => 10,
            ]))
            ->assertStatus(400);
    }

    public function test_unified_search_browse_mode_respects_auth_scope(): void
    {
        $storage = app(WgwStorage::class);
        $storage->files()->put('users/alice/private-alice.md', '# Alice private');

        $this->reindexAll();

        $bobToken = $this->issueBearerToken('bob');
        $response = $this->withBearer($bobToken)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'limit' => 50,
            ]));

        $response->assertOk()->assertJsonPath('data.results', []);
    }

    public function test_unified_search_indexes_markdown_extension_as_document_category(): void
    {
        app(WgwStorage::class)->files()->put('users/alice/guide.markdown', '# Guide');

        $this->reindexAll();

        $indexed = DB::connection('wgw')->table('search_documents')
            ->where('source_type', 'file')
            ->where('source_key', 'users/alice/guide.markdown')
            ->first();

        $this->assertNotNull($indexed);
        $this->assertSame('markdown', $indexed->extension);
        $this->assertSame('document', $indexed->category);

        $token = $this->issueBearerToken();
        $response = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'extensions' => ['markdown'],
                'categories' => ['document'],
                'limit' => 50,
            ]));
        $response->assertOk();
        $keys = array_column((array) $response->json('data.results'), 'sourceKey');
        $this->assertContains('users/alice/guide.markdown', $keys);
    }

    /**
     * SearchIndexerService::reindexAllFromFileNodes() projects live file nodes.
     * Backfill those nodes from disk first; SearchReindexRunner does the same.
     */
    private function reindexAll(): void
    {
        app(FileNodeReindexer::class)->reindexAll();
        app(SearchIndexerService::class)->reindexAllFromFileNodes();
    }

    private function setModifiedTs(string $sourceKey, int $ts): void
    {
        DB::connection('wgw')->table('search_documents')
            ->where('source_type', 'file')
            ->where('source_key', $sourceKey)
            ->update(['modified_at_ts' => $ts]);
    }

    public function test_unified_search_supports_filters_date_range_and_auth_scope(): void
    {
        app(WgwStorage::class)->files()->put('users/alice/meeting-alpha.md', 'alpha note body');
        app(WgwStorage::class)->files()->put('users/alice/meeting-alpha.csv', "name,value\nalpha,1");
        app(WgwStorage::class)->files()->put('users/bob/secretbob.md', 'secretbob private for bob');

        $this->reindexAll();

        $token = $this->issueBearerToken();
        $filtered = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => 'alpha',
                'sources' => ['file'],
                'extensions' => ['md'],
                'categories' => ['document'],
                'modified_from' => gmdate('c', 0),
                'modified_to' => gmdate('c', time() + 10),
                'limit' => 50,
            ]));

        $filtered->assertOk()
            ->assertJsonPath('data.filters.extensions.0', 'md')
            ->assertJsonPath('data.filters.categories.0', 'document')
            ->assertJsonPath('data.sources.0', 'file');

        $results = $filtered->json('data.results');
        $this->assertIsArray($results);
        $this->assertNotEmpty($results);
        foreach ($results as $result) {
            $this->assertSame('file', $result['sourceType']);
            $this->assertSame('md', $result['extension']);
            $this->assertSame('document', $result['category']);
            $this->assertStringStartsWith('users/alice/', (string) $result['sourceKey']);
        }

        $scoped = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => 'secretbob',
                'sources' => ['file'],
                'limit' => 20,
            ]));
        $scoped->assertOk()->assertJsonPath('data.results', []);
    }

    public function test_unified_search_indexes_markdown_body_as_plain_text(): void
    {
        app(WgwStorage::class)->files()->put(
            'users/alice/plain-md.md',
            "---\ntitle: Sprint\naudience: team-alpha\n---\n# Sprint plan\n- [Release Notes](https://example.test/release)\n**Ship** the _feature_ with `command --flag`\n"
        );

        $this->reindexAll();

        $indexed = DB::connection('wgw')->table('search_documents')
            ->where('source_type', 'file')
            ->where('source_key', 'users/alice/plain-md.md')
            ->first();

        $this->assertNotNull($indexed);
        $this->assertIsString($indexed->body_text);
        $this->assertStringContainsString('Sprint plan', (string) $indexed->body_text);
        $this->assertStringContainsString('Release Notes', (string) $indexed->body_text);
        $this->assertStringContainsString('Ship the feature with command --flag', (string) $indexed->body_text);
        $this->assertStringNotContainsString('audience: team-alpha', (string) $indexed->body_text);
        $this->assertStringNotContainsString('[Release Notes](', (string) $indexed->body_text);
        $this->assertStringNotContainsString('**Ship**', (string) $indexed->body_text);
        $this->assertStringNotContainsString('`command --flag`', (string) $indexed->body_text);

        $metadata = json_decode((string) $indexed->metadata_json, true);
        $this->assertIsArray($metadata);
        $this->assertArrayHasKey('frontmatter', $metadata);
        $this->assertStringContainsString('audience: team-alpha', (string) $metadata['frontmatter']);
    }

    public function test_unified_search_skips_hidden_paths_but_keeps_notes_as_note_category(): void
    {
        app(WgwStorage::class)->files()->put('users/alice/.secret.md', 'hidden should not index');
        app(WgwStorage::class)->files()->put('users/alice/.hidden/folder.md', 'hidden folder should not index');
        app(WgwStorage::class)->files()->put('users/alice/.Trash/trashed.md', 'trashed should not index');
        app(WgwStorage::class)->files()->put('users/alice/.attachments/fn-1/pic.png', 'attachment should not index');
        app(WgwStorage::class)->files()->put(
            'users/alice/.notes/n-123.md',
            "---\ntitle: My Note Title\n---\nMy note body\nsecond line"
        );
        app(WgwStorage::class)->files()->put('users/alice/.Trash/.notes/n-1.md', 'trash wins over a later note segment');
        app(WgwStorage::class)->files()->put('users/alice/.attachments/.notes/n-2.md', 'attachment wins over a later note segment');
        app(WgwStorage::class)->files()->put('users/alice/.notes/.Trash/n-3.md', 'trash wins over an earlier note segment');

        $this->reindexAll();

        $hiddenFile = DB::connection('wgw')->table('search_documents')
            ->where('source_type', 'file')
            ->where('source_key', 'users/alice/.secret.md')
            ->first();
        $hiddenFolderFile = DB::connection('wgw')->table('search_documents')
            ->where('source_type', 'file')
            ->where('source_key', 'users/alice/.hidden/folder.md')
            ->first();
        $noteFile = DB::connection('wgw')->table('search_documents')
            ->where('source_type', 'note')
            ->where('source_key', 'users/alice/.notes/n-123.md')
            ->first();
        $trashFile = DB::connection('wgw')->table('search_documents')
            ->where('source_key', 'users/alice/.Trash/trashed.md')
            ->first();
        $attachmentFile = DB::connection('wgw')->table('search_documents')
            ->where('source_key', 'users/alice/.attachments/fn-1/pic.png')
            ->first();
        $trashThenNote = DB::connection('wgw')->table('search_documents')
            ->where('source_key', 'users/alice/.Trash/.notes/n-1.md')
            ->first();
        $attachmentThenNote = DB::connection('wgw')->table('search_documents')
            ->where('source_key', 'users/alice/.attachments/.notes/n-2.md')
            ->first();
        $noteThenTrash = DB::connection('wgw')->table('search_documents')
            ->where('source_key', 'users/alice/.notes/.Trash/n-3.md')
            ->first();

        $this->assertNull($hiddenFile);
        $this->assertNull($hiddenFolderFile);
        $this->assertNull($trashFile);
        $this->assertNull($attachmentFile);
        $this->assertNull($trashThenNote);
        $this->assertNull($attachmentThenNote);
        $this->assertNull($noteThenTrash);
        $this->assertNotNull($noteFile);
        $this->assertSame('note', $noteFile->category);
        $this->assertSame('note', $noteFile->source_subtype);
        $this->assertSame('My Note Title', $noteFile->title);
    }

    public function test_unified_search_updates_note_body_and_keeps_note_source_type(): void
    {
        $token = $this->issueBearerToken();
        $key = 'users/alice/.notes/General/n-search.md';
        $disk = app(WgwStorage::class)->files();
        $disk->put($key, "title: Untitled\ntags: alpha\n----\noldneedle123");
        app(SearchIndexerService::class)->indexFileStorageKey($key);

        $firstSearch = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => 'oldneedle123',
                'sources' => ['note'],
                'limit' => 20,
            ]));
        $firstSearch->assertOk();
        $firstRows = (array) $firstSearch->json('data.results');
        $this->assertNotEmpty($firstRows);
        $this->assertSame('note', $firstRows[0]['sourceType'] ?? null);
        $this->assertSame('Untitled', $firstRows[0]['title'] ?? null);

        $disk->put($key, "title: Untitled\ntags: alpha\n----\nnewneedle456");
        app(SearchIndexerService::class)->indexFileStorageKey($key);

        $staleSearch = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => 'oldneedle123',
                'sources' => ['note'],
                'limit' => 20,
            ]));
        $staleSearch->assertOk()->assertJsonPath('data.results', []);

        $updatedSearch = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => 'newneedle456',
                'sources' => ['note'],
                'limit' => 20,
            ]));
        $updatedSearch->assertOk();
        $updatedRows = (array) $updatedSearch->json('data.results');
        $this->assertNotEmpty($updatedRows);
        $this->assertSame('note', $updatedRows[0]['sourceType'] ?? null);
        $this->assertSame('Untitled', $updatedRows[0]['title'] ?? null);
    }

    public function test_unified_search_uses_only_the_first_ten_tokens(): void
    {
        $storage = app(WgwStorage::class)->files();
        $storage->put('users/alice/early-token.md', 'aa01 appears here');
        $storage->put('users/alice/eleventh-token.md', 'zz99 appears here');
        $this->reindexAll();

        $tokens = [];
        for ($i = 1; $i <= 10; $i++) {
            $tokens[] = sprintf('aa%02d', $i);
        }
        $tokens[] = 'zz99';

        $token = $this->issueBearerToken();
        $capped = $this->withBearer($token)->getJson('/api/v1/search/results?'.http_build_query([
            'q' => implode(' ', $tokens),
            'limit' => 20,
        ]));
        $capped->assertOk();
        $keys = array_column((array) $capped->json('data.results'), 'sourceKey');
        $this->assertContains('users/alice/early-token.md', $keys);
        $this->assertNotContains('users/alice/eleventh-token.md', $keys);

        $eleventh = $this->withBearer($token)->getJson('/api/v1/search/results?'.http_build_query([
            'q' => 'zz99',
            'limit' => 20,
        ]));
        $eleventh->assertOk();
        $eleventhKeys = array_column((array) $eleventh->json('data.results'), 'sourceKey');
        $this->assertContains('users/alice/eleventh-token.md', $eleventhKeys);
    }

    public function test_unified_search_rejects_queries_longer_than_200_characters(): void
    {
        $token = $this->issueBearerToken();

        $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => str_repeat('a', 201),
            ]))
            ->assertStatus(400)
            ->assertJsonPath('code', 'bad_request');

        $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'q' => str_repeat('a', 200),
            ]))
            ->assertOk();
    }

    public function test_unified_search_clamps_offset_and_stops_the_page_at_the_ceiling(): void
    {
        $now = date('c');
        $rows = [];
        for ($i = 0; $i < 1001; $i++) {
            $rows[] = [
                'source_type' => 'file',
                'source_key' => 'users/alice/hello-'.$i.'.md',
                'owner_username' => 'alice',
                'title' => 'hello',
                'extension' => 'md',
                'body_text' => 'hello',
                'created_at' => $now,
                'updated_at' => $now,
            ];
        }
        foreach (array_chunk($rows, 200) as $chunk) {
            DB::connection('wgw')->table('search_documents')->insert($chunk);
        }

        $token = $this->issueBearerToken();
        $atCeiling = $this->withBearer($token)->getJson('/api/v1/search/results?'.http_build_query([
            'q' => 'hello',
            'limit' => 1,
            'offset' => 1000,
        ]));
        $atCeiling->assertOk()
            ->assertJsonPath('data.offset', 1000)
            ->assertJsonPath('data.hasMore', false);
        $this->assertCount(1, (array) $atCeiling->json('data.results'));

        $pastCeiling = $this->withBearer($token)->getJson('/api/v1/search/results?'.http_build_query([
            'q' => 'hello',
            'limit' => 1,
            'offset' => 1001,
        ]));
        $pastCeiling->assertOk()
            ->assertJsonPath('data.offset', 1000)
            ->assertJsonPath('data.hasMore', false);
        $this->assertCount(1, (array) $pastCeiling->json('data.results'));
    }

    public function test_unified_search_service_still_caps_length_and_offset(): void
    {
        $search = app(UnifiedSearchService::class);

        try {
            $search->search('alice', str_repeat('a', 201), 20, ['file']);
            $this->fail('A query past 200 characters must be rejected before SQL.');
        } catch (ApiHttpException $e) {
            $this->assertSame(400, $e->getStatusCode());
            $this->assertSame('query_too_long', $e->errorCode());
        }

        $clamped = $search->search('alice', 'hello', 20, ['file'], [], 5000);
        $this->assertSame(UnifiedSearchService::MAX_OFFSET, $clamped['offset']);
        $this->assertFalse($clamped['hasMore']);
    }

    public function test_unified_search_takes_the_camel_case_filter_names(): void
    {
        // The web app sends only pathPrefix, modifiedFrom and modifiedTo (#3139).
        $storage = app(WgwStorage::class);
        $storage->files()->put('users/alice/inside/doc.md', '# Inside');
        $storage->files()->put('users/alice/other/doc.md', '# Outside');
        $this->reindexAll();
        $token = $this->issueBearerToken();

        $response = $this->withBearer($token)
            ->getJson('/api/v1/search/results?'.http_build_query([
                'sources' => ['file'],
                'pathPrefix' => '/users/alice/inside/',
                'modifiedFrom' => '1970-01-01T00:00:00Z',
                'modifiedTo' => gmdate('Y-m-d\\TH:i:s\\Z', time() + 10),
                'limit' => 50,
            ]));
        $response->assertOk()
            ->assertJsonPath('data.filters.pathPrefix', 'users/alice/inside')
            ->assertJsonPath('data.filters.modifiedFrom', '1970-01-01T00:00:00Z');
        $this->assertSame(['users/alice/inside/doc.md'], array_column((array) $response->json('data.results'), 'sourceKey'));
    }

    public function test_unified_search_reports_a_bad_filter_under_the_name_the_client_sent(): void
    {
        $token = $this->issueBearerToken();

        foreach ([
            'pathPrefix' => ['pathPrefix' => str_repeat('a', 513)],
            'modifiedFrom' => ['modifiedFrom' => 'not a date'],
            'modifiedTo' => ['modifiedFrom' => '2026-02-01T00:00:00Z', 'modifiedTo' => '2026-01-01T00:00:00Z'],
        ] as $name => $filter) {
            $error = (string) $this->withBearer($token)
                ->getJson('/api/v1/search/results?'.http_build_query(['sources' => ['file'], ...$filter]))
                ->assertStatus(400)
                ->json('error');

            $this->assertStringContainsString($name, $error);
            $this->assertStringNotContainsString(strtolower((string) preg_replace('/([A-Z])/', ' $1', $name)), $error);
        }
    }
}
