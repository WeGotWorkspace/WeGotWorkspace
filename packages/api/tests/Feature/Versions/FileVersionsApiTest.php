<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Http\RateLimiting\VersionRateLimiters;
use App\Models\DocYjsState;
use App\Models\FileVersion;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Versions\VersionBlobs;
use App\Services\Versions\VersionHeaders;
use App\Services\Versions\VersionLocks;
use Illuminate\Testing\TestResponse;

/**
 * Epic #2399 chunk A2: the REST routes over recorded history (list,
 * content, named versions, server restore), who may see history, and the
 * collab PUT version headers.
 */
final class FileVersionsApiTest extends VersionHistoryTestCase
{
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

    public function test_the_list_pages_with_cursor_and_next_cursor(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n", "three\n"]);
        $seen = [];
        $cursor = null;
        do {
            $query = ['nodeId' => $id, 'limit' => '1'] + ($cursor === null ? [] : ['cursor' => $cursor]);
            $page = $this->withBearer($this->token)->getJson('/api/v1/files/versions?'.http_build_query($query))->assertOk();
            $this->assertSame($page->json('nextBefore'), $page->json('nextCursor'));
            foreach ((array) $page->json('list') as $version) {
                $seen[] = $version['versionId'];
            }
            $cursor = $page->json('nextCursor');
        } while ($cursor !== null);

        $this->assertSame(FileVersion::query()->where('document_id', $id)->count(), count(array_unique($seen)));
        $this->withBearer($this->token)->getJson('/api/v1/files/versions?nodeId='.$id.'&cursor=not-a-cursor')->assertStatus(400);
    }

    public function test_the_list_is_newest_first_with_the_head_as_current_and_pages_by_cursor(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n", "three\n", "four\n"]);

        $first = $this->listAs($this->token, $id, 2)->assertOk();
        $this->assertNull($first->json('data.versions.0.sealedAt'));
        $this->assertSame(['Alice'], $first->json('data.versions.0.savedBy'));
        $this->assertCount(2, $first->json('data.versions'));
        $cursor = (string) $first->json('data.nextBefore');
        $this->assertNotSame('', $cursor);

        $seen = [$first->json('data.versions.0.versionId'), $first->json('data.versions.1.versionId')];
        $times = [$first->json('data.versions.1.effectiveTime')];
        while ($cursor !== '') {
            $page = $this->listAs($this->token, $id, 2, $cursor)->assertOk();
            foreach ($page->json('data.versions') as $v) {
                $this->assertNotNull($v['sealedAt']);
                $seen[] = $v['versionId'];
                $times[] = $v['effectiveTime'];
            }
            $cursor = (string) $page->json('data.nextBefore');
        }
        $this->assertSame(count(FileVersion::query()->where('document_id', $id)->get()), count(array_unique($seen)));
        $sorted = $times;
        rsort($sorted);
        $this->assertSame($sorted, $times);
    }

    public function test_a_limit_of_one_still_reaches_every_version_behind_the_open_head(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n", "three\n"]);

        $page = $this->listAs($this->token, $id, 1)->assertOk();
        $this->assertNull($page->json('data.versions.0.sealedAt'));
        $seen = [$page->json('data.versions.0.versionId')];
        $cursor = (string) $page->json('data.nextBefore');
        $this->assertNotSame('', $cursor);
        while ($cursor !== '') {
            $page = $this->listAs($this->token, $id, 1, $cursor)->assertOk();
            $this->assertCount(1, $page->json('data.versions'));
            $seen[] = $page->json('data.versions.0.versionId');
            $cursor = (string) $page->json('data.nextBefore');
        }
        $this->assertSame(FileVersion::query()->where('document_id', $id)->count(), count(array_unique($seen)));
    }

    public function test_content_returns_the_text_with_an_etag_and_answers_304(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $sealed = $this->versionsOf($id)[0];

        $response = $this->withBearer($this->token)->get('/api/v1/files/versions/'.$sealed->version_id.'/content')->assertOk();
        $this->assertSame("one\n", $response->getContent());
        $this->assertStringStartsWith('text/plain', (string) $response->headers->get('Content-Type'));
        $etag = '"'.hash('sha256', "one\n").'"';
        $response->assertHeader('ETag', $etag);

        $this->withBearer($this->token)->withHeader('If-None-Match', $etag)
            ->get('/api/v1/files/versions/'.$sealed->version_id.'/content')->assertStatus(304);
    }

    public function test_a_version_that_does_not_rebuild_is_409_and_no_text(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $sealed = $this->versionsOf($id)[0];
        $this->data()->put((string) $sealed->blob_key, "tampered\n");

        $this->withBearer($this->token)->get('/api/v1/files/versions/'.$sealed->version_id.'/content')
            ->assertStatus(409)->assertJson(['code' => 'version_corrupt']);
    }

    /** A1 finding: a file changed on disk outside WGW reads as `after_gap`, never as wrong text. */
    public function test_the_head_after_an_outside_disk_change_is_stored_as_after_gap_first(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $head = $this->openHeadOf($id);
        $this->assertNotNull($head);
        $this->files()->put(self::DOC, "changed on disk\n");

        $response = $this->withBearer($this->token)->get('/api/v1/files/versions/'.$head->version_id.'/content')->assertOk();
        $this->assertSame("changed on disk\n", $response->getContent());
        $this->assertSame(FileVersion::LABEL_AFTER_GAP, $head->refresh()->label);
    }

    public function test_a_named_version_seals_the_head_and_a_rename_clears_it(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $head = $this->openHeadOf($id);
        $this->assertNotNull($head);

        $named = $this->withBearer($this->token)->postJson('/api/v1/files/versions', ['nodeId' => $id, 'name' => 'Draft for Bob'])
            ->assertCreated()->assertJsonPath('data.versionId', $head->version_id)->assertJsonPath('data.name', 'Draft for Bob');
        $this->assertNotNull($named->json('data.sealedAt'));
        $this->assertNull($this->openHeadOf($id));

        $this->withBearer($this->token)->patchJson('/api/v1/files/versions/'.$head->version_id, ['name' => 'Final'])
            ->assertOk()->assertJsonPath('data.name', 'Final');
        $this->withBearer($this->token)->patchJson('/api/v1/files/versions/'.$head->version_id, ['name' => null])
            ->assertOk()->assertJsonPath('data.name', null);
        $this->withBearer($this->token)->patchJson('/api/v1/files/versions/'.$head->version_id, ['name' => str_repeat('x', 201)])
            ->assertStatus(400);
        $this->withBearer($this->token)->postJson('/api/v1/files/versions', ['nodeId' => $id, 'name' => ''])->assertStatus(400);
    }

    public function test_an_editor_sees_history_and_a_viewer_or_a_stranger_gets_404(): void
    {
        $this->files()->put(self::SHARED_DOC, "plan\n");
        $this->shareFolder('/users/alice/shared', ['bob' => 'edit', 'carol' => 'view']);
        $id = $this->nodeId(self::SHARED_DOC);
        $this->collabSave(self::SHARED_DOC, "plan v2\n");
        $version = (string) $this->versionsOf($id)[0]->version_id;

        $bob = $this->issueBearerTokenFor('bob');
        $this->listAs($bob, $id)->assertOk();
        $this->withBearer($bob)->get('/api/v1/files/versions/'.$version.'/content')->assertOk();

        $carol = $this->issueBearerTokenFor('carol');
        $this->seedWgwUser('dave');
        $dave = $this->issueBearerTokenFor('dave');
        foreach ([$carol, $dave] as $token) {
            $this->listAs($token, $id)->assertNotFound()->assertJson(['code' => 'not_found']);
            $this->withBearer($token)->get('/api/v1/files/versions/'.$version.'/content')->assertNotFound();
            $this->withBearer($token)->patchJson('/api/v1/files/versions/'.$version, ['name' => 'x'])->assertNotFound();
            $this->withBearer($token)->postJson('/api/v1/files/versions/'.$version.'/restore')->assertNotFound();
            $this->withBearer($token)->postJson('/api/v1/files/versions', ['nodeId' => $id, 'name' => 'x'])->assertNotFound();
        }
        // Unknown ids answer the same.
        $this->listAs($dave, 'fn-'.str_repeat('0', 32))->assertNotFound();
        $this->withBearer($dave)->get('/api/v1/files/versions/'.str_repeat('0', 26).'/content')->assertNotFound();
        $this->assertNull(FileVersion::query()->where('version_id', $version)->value('name'));
    }

    public function test_an_edit_guest_session_gets_404(): void
    {
        $this->files()->put(self::SHARED_DOC, "plan\n");
        $id = $this->nodeId(self::SHARED_DOC);
        $this->collabSave(self::SHARED_DOC, "plan v2\n");
        $version = (string) $this->versionsOf($id)[0]->version_id;
        $share = $this->withBearer($this->token)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/alice/shared',
            'kind' => 'public',
            'defaultAccess' => 'edit',
        ])->assertCreated();
        $this->flushHeaders();
        $guest = (string) $this->postJson('/api/v1/files/share-sessions', ['token' => (string) $share->json('data.publicToken')])
            ->assertOk()->json('access_token');

        $this->listAs($guest, $id)->assertNotFound();
        $this->withBearer($guest)->get('/api/v1/files/versions/'.$version.'/content')->assertNotFound();
        $this->withBearer($guest)->postJson('/api/v1/files/versions/'.$version.'/restore')->assertNotFound();
    }

    public function test_a_server_restore_seals_before_restore_writes_the_text_and_records_restored_from(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n", "three\n"]);
        $source = $this->versionsOf($id)[0];
        $this->assertSame("one\n", $this->contentsOf($id)[0]);

        $response = $this->withBearer($this->token)->postJson('/api/v1/files/versions/'.$source->version_id.'/restore')->assertOk();

        $this->assertSame("one\n", $this->files()->get(self::DOC));
        $before = FileVersion::query()->where('version_id', $response->json('data.beforeRestoreVersionId'))->sole();
        $this->assertSame(FileVersion::LABEL_BEFORE_RESTORE, $before->label);
        $this->assertSame(hash('sha256', "three\n"), $before->content_sha256);
        $response->assertJsonPath('data.restored.label', FileVersion::LABEL_RESTORED_FROM)
            ->assertJsonPath('data.restored.restoredFrom', $source->version_id);
        $this->assertNotNull($response->json('data.restored.sealedAt'));
        $this->assertNull($this->openHeadOf($id));
        $this->assertSame([], app(VersionLocks::class)->heldIds());

        // Restoring the text the file already holds writes nothing.
        $again = $this->withBearer($this->token)->postJson('/api/v1/files/versions/'.$source->version_id.'/restore')->assertOk();
        $this->assertNull($again->json('data.beforeRestoreVersionId'));
        $this->assertSame($response->json('data.restored.versionId'), $again->json('data.restored.versionId'));
    }

    /** An open editor applies a server restore as an outside write (#1349). */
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

        $this->withBearer($this->token)->postJson('/api/v1/files/versions/'.$source->version_id.'/restore')->assertOk();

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
        $this->listAs($this->token, $id)->assertJsonPath('data.versions.0.editedBy', ['Bob'])
            ->assertJsonPath('data.versions.0.savedBy', ['Alice']);
    }

    public function test_the_31st_version_write_in_a_minute_is_429(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n", "two\n"]);
        $version = (string) $this->versionsOf($id)[0]->version_id;
        for ($i = 0; $i < VersionRateLimiters::REQUESTS_PER_MINUTE; $i++) {
            $this->withBearer($this->token)->patchJson('/api/v1/files/versions/'.$version, ['name' => 'n'.$i])->assertOk();
        }

        $this->withBearer($this->token)->patchJson('/api/v1/files/versions/'.$version, ['name' => 'late'])
            ->assertStatus(429)->assertHeader('Retry-After');
        $this->withBearer($this->token)->postJson('/api/v1/files/versions', ['nodeId' => $id, 'name' => 'late'])->assertStatus(429);
        // Reads are not in that bucket.
        $this->listAs($this->token, $id)->assertOk();
        $this->assertSame('n29', FileVersion::query()->where('version_id', $version)->value('name'));
    }

    public function test_malformed_queries_are_400(): void
    {
        $id = $this->historyOf(self::DOC, ["one\n"]);
        $this->withBearer($this->token)->getJson('/api/v1/files/versions?nodeId=nope')->assertStatus(400);
        $this->withBearer($this->token)->getJson('/api/v1/files/versions?nodeId='.$id.'&limit=0')->assertStatus(400);
        $this->withBearer($this->token)->getJson('/api/v1/files/versions?nodeId='.$id.'&before=not-a-cursor')->assertStatus(400);
        // A version id that is not a ULID never reaches the controller.
        foreach (['GET' => '/content', 'POST' => '/restore', 'PATCH' => ''] as $method => $suffix) {
            $this->withBearer($this->token)->json($method, '/api/v1/files/versions/not-a-ulid'.$suffix, ['name' => 'x'])->assertNotFound();
        }
        // Without a session every version route is 401.
        $this->app['auth']->forgetGuards();
        $this->withHeaders(['Authorization' => ''])->getJson('/api/v1/files/versions?nodeId='.$id)->assertUnauthorized();
        $this->withHeaders(['Authorization' => ''])->postJson('/api/v1/files/versions/checkpoints', [])->assertUnauthorized();
    }

    public function test_deltas_still_rebuild_through_the_api(): void
    {
        $lines = implode('', array_map(static fn (int $i): string => 'line '.$i."\n", range(1, 300)));
        $id = $this->historyOf(self::DOC, [$lines, $lines."more\n", $lines."more\nand more\n"]);
        $this->assertGreaterThan(0, FileVersion::query()->where('document_id', $id)->where('kind', FileVersion::KIND_DELTA)->count());
        foreach ($this->versionsOf($id) as $version) {
            $this->assertStringNotContainsString(VersionBlobs::RAW_KEYFRAME.'x', (string) $version->blob_key);
            $this->withBearer($this->token)->get('/api/v1/files/versions/'.$version->version_id.'/content')
                ->assertOk()->assertHeader('ETag', '"'.$version->content_sha256.'"');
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

    private function listAs(string $token, string $nodeId, ?int $limit = null, ?string $before = null): TestResponse
    {
        $query = ['nodeId' => $nodeId];
        if ($limit !== null) {
            $query['limit'] = (string) $limit;
        }
        if ($before !== null) {
            $query['before'] = $before;
        }

        return $this->withBearer($token)->getJson('/api/v1/files/versions?'.http_build_query($query));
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
