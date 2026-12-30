<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Http\RateLimiting\VersionRateLimiters;
use App\Models\DocYjsState;
use App\Models\FileVersion;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\FileVersionQueryMethod;
use App\Services\Versions\VersionBlobs;
use App\Services\Versions\VersionHeaders;
use App\Services\Versions\VersionLocks;
use Tests\Support\Versions\VersionsOverJmap;

/**
 * Version history over JMAP (#3225, Epic #2399 chunk A2): FileVersion/query
 * and get over recorded history, the text as a blob, named versions and
 * renames through FileVersion/set, the server restore, who may see history,
 * and the collab PUT version headers.
 */
final class FileVersionsJmapTest extends VersionHistoryTestCase
{
    use VersionsOverJmap;

    private const DOC = 'users/alice/doc.md';

    private const SHARED_DOC = 'users/alice/shared/plan.md';

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedWgwUser('carol', displayName: 'Carol');
        $this->seedSharedTeam('studio', 'alice', 'bob', 'carol');
        mkdir(dirname($this->files()->path(self::SHARED_DOC)), 0775, true);
    }

    public function test_the_session_advertises_versions_with_its_import_bounds(): void
    {
        $session = $this->withBearer($this->token)->getJson('/api/v1/jmap/session')->assertOk();
        $session->assertJsonPath('capabilities.'.str_replace('.', '\\.', JmapCapabilities::VERSIONS), []);
        $this->assertSame(200, $session->json('accounts.alice.accountCapabilities.'.str_replace('.', '\\.', JmapCapabilities::VERSIONS).'.maxCheckpointsPerImport'));
    }

    public function test_the_query_pages_by_position_with_total_newest_first_head_leading(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n", "three\n", "four\n"]);
        $all = FileVersion::query()->where('document_id', $id)->count();

        $first = $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id], 'limit' => 2]);
        $this->assertSame($all, $first['total']);
        $this->assertSame(0, $first['position']);
        $this->assertCount(2, $first['ids']);
        $this->assertFalse($first['canCalculateChanges']);

        $seen = [];
        $times = [];
        for ($position = 0; $position < $all; $position += 2) {
            foreach ($this->versionRecords($this->token, 'alice', $id, $position, 2) as $i => $record) {
                if ($position === 0 && $i === 0) {
                    $this->assertNull($record['sealedAt']);
                    $this->assertSame(['Alice'], $record['savedBy']);
                } else {
                    $this->assertNotNull($record['sealedAt']);
                    $times[] = $record['effectiveTime'];
                }
                $this->assertSame($id, $record['nodeId']);
                $seen[] = $record['id'];
            }
        }
        $this->assertSame($all, count(array_unique($seen)));
        $sorted = $times;
        rsort($sorted);
        $this->assertSame($sorted, $times);
        // A position past the end is an empty page with the same total.
        $past = $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id], 'position' => $all + 5]);
        $this->assertSame([], $past['ids']);
        $this->assertSame($all, $past['total']);
    }

    public function test_a_query_page_is_capped_at_200(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);

        $big = $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id], 'limit' => 5000]);
        $this->assertSame(FileVersionQueryMethod::MAX_LIMIT, $big['limit']);
        $this->assertSame(200, FileVersionQueryMethod::MAX_LIMIT);
        $open = $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id]]);
        $this->assertSame(200, $open['limit']);
        $this->assertSame($open['total'], count($open['ids']));
    }

    public function test_the_text_downloads_as_a_blob_with_an_etag_and_answers_304(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $sealed = $this->versionsOf($id)[0];
        $blobId = $this->versionBlobId($this->token, 'alice', (string) $sealed->version_id);

        $response = $this->versionDownload($this->token, 'alice', $blobId)->assertOk();
        $this->assertSame("one\n", $response->streamedContent());
        $this->assertStringStartsWith('text/plain', (string) $response->headers->get('Content-Type'));
        $etag = '"'.$blobId.'"';
        $response->assertHeader('ETag', $etag);

        $this->withBearer($this->token)->withHeader('If-None-Match', $etag)
            ->get('/api/v1/jmap/download/alice/'.$blobId.'/version.txt')->assertStatus(304);
        // A made-up sha part never resolves.
        $this->versionDownload($this->token, 'alice', 'fvb-'.$sealed->version_id.'-'.str_repeat('0', 16))->assertNotFound();
    }

    public function test_a_version_that_does_not_rebuild_downloads_as_404(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $sealed = $this->versionsOf($id)[0];
        $blobId = $this->versionBlobId($this->token, 'alice', (string) $sealed->version_id);
        $this->data()->put((string) $sealed->blob_key, "tampered\n");

        $this->versionDownload($this->token, 'alice', $blobId)->assertNotFound();
    }

    /** A1 finding: a file changed on disk outside WGW reads as `after_gap`, never as wrong text. */
    public function test_the_head_after_an_outside_disk_change_is_stored_as_after_gap_first(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $head = $this->openHeadOf($id);
        $this->assertNotNull($head);
        $blobId = $this->versionBlobId($this->token, 'alice', (string) $head->version_id);
        $this->files()->put(self::DOC, "changed on disk\n");

        $response = $this->versionDownload($this->token, 'alice', $blobId)->assertOk();
        $this->assertSame("changed on disk\n", $response->streamedContent());
        $response->assertHeaderMissing('ETag');
        $this->assertSame(FileVersion::LABEL_AFTER_GAP, $head->refresh()->label);
    }

    public function test_a_named_version_seals_the_head_and_a_rename_clears_it(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $head = $this->openHeadOf($id);
        $this->assertNotNull($head);
        $versionId = (string) $head->version_id;

        $set = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['create' => ['n1' => ['nodeId' => $id, 'name' => 'Draft for Bob']]]);
        $this->assertSame($versionId, $set['created']['n1']['id']);
        $this->assertSame('Draft for Bob', $set['created']['n1']['name']);
        $this->assertNotNull($set['created']['n1']['sealedAt']);
        $this->assertNotSame($set['oldState'], $set['newState']);
        $this->assertNull($this->openHeadOf($id));

        $rename = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => [$versionId => ['name' => 'Final']]]);
        $this->assertSame([$versionId => null], $rename['updated']);
        $this->assertSame('Final', $head->refresh()->name);
        $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => [$versionId => ['name' => null]]]);
        $this->assertNull($head->refresh()->name);

        $tooLong = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => [$versionId => ['name' => str_repeat('x', 201)]]]);
        $this->assertSame('invalidProperties', $tooLong['notUpdated'][$versionId]['type']);
        $this->assertSame(400, $tooLong['notUpdated'][$versionId]['status']);
        $empty = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['create' => ['n2' => ['nodeId' => $id, 'name' => '']]]);
        $this->assertSame('invalidProperties', $empty['notCreated']['n2']['type']);
        $other = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => [$versionId => ['label' => 'genesis']]]);
        $this->assertSame(['label'], $other['notUpdated'][$versionId]['properties']);
        $destroy = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['destroy' => [$versionId]]);
        $this->assertSame('forbidden', $destroy['notDestroyed'][$versionId]['type']);
        $this->assertTrue(FileVersion::query()->where('version_id', $versionId)->exists());
    }

    public function test_changes_answers_nothing_for_the_current_state_and_asks_for_a_query_once_it_moves(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $state = $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id]])['queryState'];

        $same = $this->versionArgs($this->token, 'alice', 'FileVersion/changes', ['sinceState' => $state]);
        $this->assertSame($state, $same['newState']);
        $this->assertSame([[], [], []], [$same['created'], $same['updated'], $same['destroyed']]);

        $this->travel(61)->seconds();
        $this->collabSave(self::DOC, "three\n");
        $moved = $this->versionArgs($this->token, 'alice', 'FileVersion/changes', ['sinceState' => $state]);
        $this->assertSame('cannotCalculateChanges', $moved['type']);
        $this->assertSame('cannotCalculateChanges', $this->versionArgs($this->token, 'alice', 'FileVersion/queryChanges', ['filter' => ['nodeId' => $id], 'sinceQueryState' => $state])['type']);
        // get-all is refused: history is listed per file.
        $this->assertSame('requestTooLarge', $this->versionArgs($this->token, 'alice', 'FileVersion/get', ['ids' => null])['type']);
    }

    public function test_an_editor_sees_history_and_a_viewer_or_a_stranger_gets_not_found(): void
    {
        $this->files()->put(self::SHARED_DOC, "plan\n");
        $this->shareFolder('/users/alice/shared', ['bob' => 'edit', 'carol' => 'view']);
        $id = $this->nodeId(self::SHARED_DOC);
        $this->collabSave(self::SHARED_DOC, "plan v2\n");
        $version = (string) $this->versionsOf($id)[0]->version_id;
        $blobId = $this->versionBlobId($this->token, 'alice', $version);

        $bob = $this->issueBearerTokenFor('bob');
        $this->assertNotSame([], $this->versionRecords($bob, 'bob', $id));
        $this->versionDownload($bob, 'bob', $blobId)->assertOk();

        $carol = $this->issueBearerTokenFor('carol');
        $this->seedWgwUser('dave');
        $dave = $this->issueBearerTokenFor('dave');
        foreach (['carol' => $carol, 'dave' => $dave] as $user => $token) {
            $query = $this->versionArgs($token, $user, 'FileVersion/query', ['filter' => ['nodeId' => $id]]);
            $this->assertSame(['notFound', 404, 'not_found'], [$query['type'], $query['status'], $query['code']]);
            $this->assertSame([$version], $this->versionArgs($token, $user, 'FileVersion/get', ['ids' => [$version]])['notFound']);
            $this->versionDownload($token, $user, $blobId)->assertNotFound();
            $rename = $this->versionArgs($token, $user, 'FileVersion/set', ['update' => [$version => ['name' => 'x']]]);
            $this->assertSame('notFound', $rename['notUpdated'][$version]['type']);
            $this->assertSame('notFound', $this->versionArgs($token, $user, 'FileVersion/restore', ['id' => $version])['type']);
            $named = $this->versionArgs($token, $user, 'FileVersion/set', ['create' => ['n' => ['nodeId' => $id, 'name' => 'x']]]);
            $this->assertSame('notFound', $named['notCreated']['n']['type']);
        }
        // Unknown ids answer the same.
        $this->assertSame('notFound', $this->versionArgs($dave, 'dave', 'FileVersion/query', ['filter' => ['nodeId' => 'fn-'.str_repeat('0', 32)]])['type']);
        $this->assertSame([str_repeat('0', 26)], $this->versionArgs($dave, 'dave', 'FileVersion/get', ['ids' => [str_repeat('0', 26)]])['notFound']);
        // Another account id is never served.
        $this->assertSame('accountNotFound', $this->versionArgs($dave, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id]])['type']);
        $this->assertNull(FileVersion::query()->where('version_id', $version)->value('name'));
    }

    public function test_an_edit_guest_session_reads_no_history(): void
    {
        $this->files()->put(self::SHARED_DOC, "plan\n");
        $id = $this->nodeId(self::SHARED_DOC);
        $this->collabSave(self::SHARED_DOC, "plan v2\n");
        $version = (string) $this->versionsOf($id)[0]->version_id;
        $blobId = $this->versionBlobId($this->token, 'alice', $version);
        $share = $this->withBearer($this->token)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/alice/shared',
            'kind' => 'public',
            'defaultAccess' => 'edit',
        ])->assertCreated();
        $this->flushHeaders();
        $guest = (string) $this->postJson('/api/v1/files/share-sessions', ['token' => (string) $share->json('data.publicToken')])
            ->assertOk()->json('access_token');

        $response = $this->versionsCall($guest, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id]]);
        $this->assertStringNotContainsString($version, (string) $response->getContent());
        $restore = $this->versionsCall($guest, 'alice', 'FileVersion/restore', ['id' => $version]);
        $this->assertStringNotContainsString('"restored"', (string) $restore->getContent());
        $this->assertNotSame(200, $this->versionDownload($guest, 'alice', $blobId)->getStatusCode());
        $this->assertSame("plan v2\n", $this->files()->get(self::SHARED_DOC));
    }

    public function test_a_server_restore_seals_before_restore_writes_the_text_and_records_restored_from(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n", "three\n"]);
        $source = $this->versionsOf($id)[0];
        $this->assertSame("one\n", $this->contentsOf($id)[0]);

        $response = $this->versionArgs($this->token, 'alice', 'FileVersion/restore', ['id' => $source->version_id]);

        $this->assertSame("one\n", $this->files()->get(self::DOC));
        $before = FileVersion::query()->where('version_id', $response['beforeRestoreVersionId'])->sole();
        $this->assertSame(FileVersion::LABEL_BEFORE_RESTORE, $before->label);
        $this->assertSame(hash('sha256', "three\n"), $before->content_sha256);
        $this->assertSame(FileVersion::LABEL_RESTORED_FROM, $response['restored']['label']);
        $this->assertSame($source->version_id, $response['restored']['restoredFrom']);
        $this->assertNotNull($response['restored']['sealedAt']);
        $this->assertNotSame($response['oldState'], $response['newState']);
        $this->assertNull($this->openHeadOf($id));
        $this->assertSame([], app(VersionLocks::class)->heldIds());

        // Restoring the text the file already holds writes nothing.
        $again = $this->versionArgs($this->token, 'alice', 'FileVersion/restore', ['id' => $source->version_id]);
        $this->assertNull($again['beforeRestoreVersionId']);
        $this->assertSame($response['restored']['id'], $again['restored']['id']);
    }

    public function test_a_server_restore_of_a_collab_document_is_an_outside_write(): void
    {
        $etag = (string) $this->withBearer($this->token)->putCollaboration($this->collabUrl(self::DOC), "# one\n", "\x01\x02")
            ->assertOk()->headers->get('ETag');
        $this->travel(61)->seconds();
        $this->withBearer($this->token)->putCollaboration($this->collabUrl(self::DOC), "# two\n", "\x01\x03", ['If-Match' => $etag])->assertOk();
        $id = $this->nodeId(self::DOC);
        $source = $this->versionsOf($id)[0];
        $yjsUrl = '/api/v1/files/collaboration?path='.urlencode('/'.self::DOC).'&format=yjs';
        $this->withBearer($this->token)->get($yjsUrl)->assertOk()->assertHeaderMissing(CollabExternalWrite::HEADER);

        $this->assertArrayHasKey('restored', $this->versionArgs($this->token, 'alice', 'FileVersion/restore', ['id' => $source->version_id]));

        $this->assertSame(1, DocYjsState::query()->where('storage_key', self::DOC)->count());
        $this->withBearer($this->token)->get($yjsUrl)->assertOk()->assertHeader(CollabExternalWrite::HEADER, '1');
    }

    public function test_a_collab_save_with_restored_from_of_another_file_is_422_and_writes_nothing(): void
    {
        $other = $this->historyOf('users/alice/other.md', ["a\n", "b\n"]);
        $foreign = (string) $this->versionsOf($other)[0]->version_id;
        $this->historyOf(self::DOC, ["one\n", "two\n"]);

        foreach ([VersionHeaders::RESTORED_FROM, VersionHeaders::MERGES_CHECKPOINT] as $header) {
            $this->withBearer($this->token)
                ->putCollaboration($this->collabUrl(self::DOC), "hijack\n", null, [$header => $foreign])
                ->assertStatus(422)->assertJson(['code' => 'version_not_in_file']);
        }
        $this->assertSame("two\n", $this->files()->get(self::DOC));
    }

    public function test_a_collab_save_with_restored_from_seals_around_the_restore(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $source = (string) $this->versionsOf($id)[0]->version_id;
        $this->travel(5)->seconds();

        $response = $this->withBearer($this->token)
            ->putCollaboration($this->collabUrl(self::DOC), "one\n", null, [VersionHeaders::RESTORED_FROM => $source])
            ->assertOk();

        $versions = $this->versionsOf($id);
        $restored = end($versions);
        $this->assertSame(FileVersion::LABEL_RESTORED_FROM, $restored->label);
        $this->assertSame($source, $restored->restored_from_version_id);
        $this->assertNotNull($restored->seq);
        $this->assertSame($restored->version_id, $response->json('versionId'));
        $this->assertSame(FileVersion::LABEL_BEFORE_RESTORE, $versions[count($versions) - 2]->label);
    }

    public function test_editors_are_kept_only_when_they_may_edit(): void
    {
        $this->files()->put(self::SHARED_DOC, "plan\n");
        $this->shareFolder('/users/alice/shared', ['bob' => 'edit', 'carol' => 'view']);
        $id = $this->nodeId(self::SHARED_DOC);

        $this->withBearer($this->token)
            ->putCollaboration($this->collabUrl(self::SHARED_DOC), "plan v2\n", null, [VersionHeaders::EDITORS => 'bob, carol, nobody, share:abc, bob'])
            ->assertOk();

        $head = $this->openHeadOf($id);
        $this->assertNotNull($head);
        $this->assertSame(['bob'], $head->edited_by);
        $record = $this->versionRecords($this->token, 'alice', $id, 0, 1)[0];
        $this->assertSame(['Bob'], $record['editedBy']);
        $this->assertSame(['Alice'], $record['savedBy']);
    }

    public function test_the_31st_version_write_in_a_minute_is_rate_limited(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $version = (string) $this->versionsOf($id)[0]->version_id;
        for ($i = 0; $i < VersionRateLimiters::REQUESTS_PER_MINUTE; $i++) {
            $this->assertSame([$version => null], $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => [$version => ['name' => 'n'.$i]]])['updated']);
        }

        $late = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => [$version => ['name' => 'late']]])['notUpdated'][$version];
        $this->assertSame(['rateLimit', 429, 'rate_limited'], [$late['type'], $late['status'], $late['code']]);
        $this->assertGreaterThan(0, $late['retryAfter']);
        $this->assertSame('rateLimit', $this->versionArgs($this->token, 'alice', 'FileVersion/restore', ['id' => $version])['type']);
        // Reads are not in that bucket.
        $this->assertNotSame([], $this->versionRecords($this->token, 'alice', $id));
        $this->assertSame('n29', FileVersion::query()->where('version_id', $version)->value('name'));
    }

    public function test_one_set_counts_each_update_toward_the_minute(): void
    {
        $texts = [];
        for ($i = 0; $i <= VersionRateLimiters::REQUESTS_PER_MINUTE + 1; $i++) {
            $texts[] = "text {$i}\n";
        }
        $id = $this->historyOf(self::DOC, $texts);
        $ids = array_map(
            static fn (FileVersion $version): string => (string) $version->version_id,
            array_slice($this->versionsOf($id), 0, VersionRateLimiters::REQUESTS_PER_MINUTE + 1),
        );
        $this->assertCount(VersionRateLimiters::REQUESTS_PER_MINUTE + 1, array_unique($ids));

        $update = [];
        foreach ($ids as $i => $versionId) {
            $update[$versionId] = ['name' => 'v'.$i];
        }
        $set = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => $update]);

        $this->assertCount(VersionRateLimiters::REQUESTS_PER_MINUTE, $set['updated']);
        $this->assertSame([$ids[VersionRateLimiters::REQUESTS_PER_MINUTE]], array_keys($set['notUpdated']));
        $refused = $set['notUpdated'][$ids[VersionRateLimiters::REQUESTS_PER_MINUTE]];
        $this->assertSame(['rateLimit', 429, 'rate_limited'], [$refused['type'], $refused['status'], $refused['code']]);
        $this->assertSame('v0', FileVersion::query()->where('version_id', $ids[0])->value('name'));
        $this->assertNull(FileVersion::query()->where('version_id', $ids[VersionRateLimiters::REQUESTS_PER_MINUTE])->value('name'));
        $this->assertSame('rateLimit', $this->versionArgs($this->token, 'alice', 'FileVersion/restore', ['id' => $ids[0]])['type']);
    }

    public function test_malformed_arguments_are_invalid_arguments(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n"]);
        foreach ([
            ['FileVersion/query', ['filter' => ['nodeId' => 'nope']]],
            ['FileVersion/query', []],
            ['FileVersion/query', ['filter' => ['nodeId' => $id], 'limit' => 0]],
            ['FileVersion/query', ['filter' => ['nodeId' => $id], 'position' => 'last']],
            ['FileVersion/restore', ['id' => 'not-a-ulid']],
        ] as [$method, $args]) {
            $this->assertSame('invalidArguments', $this->versionArgs($this->token, 'alice', $method, $args)['type'], $method.' '.json_encode($args));
        }
        // RFC 8620 §5.5: a negative position counts from the end (shared HandlesQueryArguments).
        $tail = $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id], 'position' => -1]);
        $this->assertSame(1, count($tail['ids']), json_encode($tail));
        $this->assertSame($tail['total'] - 1, $tail['position']);
        $this->assertSame('unsupportedSort', $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id], 'sort' => [['property' => 'name']]])['type']);
        $this->assertSame('unsupportedFilter', $this->versionArgs($this->token, 'alice', 'FileVersion/query', ['filter' => ['nodeId' => $id, 'label' => 'x']])['type']);
        $notAUlid = $this->versionArgs($this->token, 'alice', 'FileVersion/set', ['update' => ['not-a-ulid' => ['name' => 'x']]]);
        $this->assertSame('invalidProperties', $notAUlid['notUpdated']['not-a-ulid']['type']);
        // Without a session nothing is served.
        $this->app['auth']->forgetGuards();
        $this->withHeaders(['Authorization' => ''])->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::VERSIONS],
            'methodCalls' => [['FileVersion/query', ['accountId' => 'alice', 'filter' => ['nodeId' => $id]], 'v0']],
        ])->assertUnauthorized();
    }

    public function test_deltas_still_rebuild_through_the_blob_download(): void
    {
        $lines = implode('', array_map(static fn (int $i): string => 'line '.$i."\n", range(1, 300)));
        $id = $this->historyOf(self::DOC, [$lines, $lines."more\n", $lines."more\nand more\n"]);
        $this->assertGreaterThan(0, FileVersion::query()->where('document_id', $id)->where('kind', FileVersion::KIND_DELTA)->count());
        $texts = [$lines, $lines."more\n", $lines."more\nand more\n"];
        foreach ($this->versionsOf($id) as $i => $version) {
            $this->assertStringNotContainsString(VersionBlobs::RAW_KEYFRAME.'x', (string) $version->blob_key);
            $blobId = $this->versionBlobId($this->token, 'alice', (string) $version->version_id);
            $this->assertStringEndsWith(substr((string) $version->content_sha256, 0, 16), $blobId);
            $this->assertSame($texts[$i], $this->versionDownload($this->token, 'alice', $blobId)->assertOk()->streamedContent());
        }
    }

    /**
     * Collab saves a minute apart, so every text but the last is sealed.
     *
     * @param  list<string>  $texts
     */
    private function historyOf(string $key, array $texts): string
    {
        foreach ($texts as $i => $text) {
            if ($i > 0) {
                $this->travel(61)->seconds();
            }
            $this->collabSave($key, $text);
        }

        return $this->nodeId($key);
    }

    /** @param  array<string, string>  $grants  username → access */
    private function shareFolder(string $path, array $grants): void
    {
        $response = $this->withBearer($this->token)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => $path,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => array_map(static fn (string $access): array => ['access' => $access], $grants),
        ]);
        $this->assertSame(201, $response->status(), (string) $response->getContent());
    }

    private function collabUrl(string $key): string
    {
        return '/api/v1/files/collaboration?path='.urlencode('/'.$key);
    }
}
