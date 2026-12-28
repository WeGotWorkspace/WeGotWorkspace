<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Http\RateLimiting\VersionRateLimiters;
use App\Http\Support\JmapUploadContentType;
use App\Models\FileVersion;
use App\Models\JmapBlob;
use App\Services\Versions\LineDiff;
use App\Services\Versions\VersionHeaders;
use App\Services\Versions\VersionLimits;
use App\Services\Versions\VersionRecorder;
use Illuminate\Routing\Events\RouteMatched;
use Illuminate\Support\Facades\Event;
use Illuminate\Testing\TestResponse;

/**
 * Epic #2399 chunk A2: offline checkpoint upload (spec § Offline, § API),
 * its limits, the rebase answers and both merge links.
 */
final class FileVersionCheckpointsTest extends VersionHistoryTestCase
{
    private const DOC = 'users/alice/trip.md';

    private int $ulid = 0;

    public function test_checkpoints_are_stored_as_offline_versions_that_rebuild(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, $this->lines(40)));
        $texts = [$this->lines(40)."offline 1\n", $this->lines(40)."offline 1\noffline 2\n", "top\n".$this->lines(40)."offline 1\noffline 2\n"];

        $response = $this->upload($base['versionId'], $base['sha256'], $this->scripts($this->lines(40), $texts, ['name' => [2 => 'On the train']]))->assertOk();

        $ids = $response->json('data.versionIds');
        $this->assertCount(3, $ids);
        $id = $this->nodeId(self::DOC);
        $stored = array_map(fn (string $v): FileVersion => FileVersion::query()->where('version_id', $v)->sole(), $ids);
        $this->assertSame([FileVersion::LABEL_OFFLINE, FileVersion::LABEL_OFFLINE, FileVersion::LABEL_OFFLINE], array_map(fn ($v) => $v->label, $stored));
        $this->assertSame([false, false, true], array_map(fn ($v) => $v->pending_merge, $stored));
        $this->assertSame('On the train', $stored[2]->name);
        $this->assertSame($base['versionId'], $stored[0]->parent_version_id);
        $this->assertSame($ids[0], $stored[1]->parent_version_id);
        // The file and the newest sealed version are untouched: the next write sees no drift.
        $this->assertSame($this->lines(40), $this->files()->get(self::DOC));
        $this->assertSame(hash('sha256', $this->lines(40)), $this->newestSealed($id)->content_sha256);

        $this->runDeferred();
        foreach ($ids as $i => $versionId) {
            $this->withBearer($this->token)->get('/api/v1/files/versions/'.$versionId.'/content')->assertOk()
                ->assertSee($texts[$i], false);
        }
        $this->assertGreaterThan(0, FileVersion::query()->where('document_id', $id)->where('kind', FileVersion::KIND_DELTA)->count());
        // Every version still rebuilds; the checkpoints sit below the file's own version in the chain.
        $contents = $this->contentsOf($id);
        sort($contents);
        $expected = [$this->lines(40), ...$texts];
        sort($expected);
        $this->assertSame($expected, $contents);
    }

    public function test_a_retry_returns_the_same_versions(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $checkpoints = $this->scripts("a\n", ["a\nb\n", "a\nb\nc\n"]);

        $first = $this->upload($base['versionId'], $base['sha256'], $checkpoints)->assertOk()->json('data.versionIds');
        $count = FileVersion::query()->count();
        $again = $this->upload($base['versionId'], $base['sha256'], $checkpoints)->assertOk()->json('data.versionIds');

        $this->assertSame($first, $again);
        $this->assertSame($count, FileVersion::query()->count());
        // A batch that is half stored cannot come from one request.
        $this->upload($base['versionId'], $base['sha256'], [$checkpoints[0], ...$this->scripts("a\nb\n", ["x\n"])])
            ->assertStatus(422)->assertJson(['code' => 'checkpoint_mismatch']);
    }

    public function test_a_missing_base_is_409_with_the_current_head(): void
    {
        $this->collabSave(self::DOC, "a\n");
        $this->upload($this->newUlid(), hash('sha256', "a\n"), $this->scripts("a\n", ["b\n"]))
            ->assertStatus(409)->assertJson(['code' => 'base_missing'])
            ->assertJsonPath('headVersionId', $this->newestSealed($this->nodeId(self::DOC))->version_id);
    }

    /** The base was the open head, and another peer saved into it while this browser was offline. */
    public function test_a_base_changed_in_place_is_409_and_the_rebased_retry_is_stored(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "shared\n"));
        $this->travel(5)->seconds();
        $this->collabSave(self::DOC, "shared\npeer\n");
        $offline = ["shared\nmine\n"];

        $refused = $this->upload($base['versionId'], $base['sha256'], $this->scripts("shared\n", $offline))
            ->assertStatus(409)->assertJson(['code' => 'base_changed']);
        $head = (string) $refused->json('headVersionId');
        $this->assertSame(0, FileVersion::query()->where('label', FileVersion::LABEL_OFFLINE)->count());

        // The browser fetches the head's content and diffs its first checkpoint against it.
        $headText = (string) $this->withBearer($this->token)->get('/api/v1/files/versions/'.$head.'/content')->assertOk()->getContent();
        $this->assertSame("shared\npeer\n", $headText);
        $this->upload($head, hash('sha256', $headText), $this->scripts($headText, $offline))->assertOk()->assertJsonCount(1, 'data.versionIds');
    }

    public function test_a_hash_mismatch_rejects_the_whole_batch_and_stores_nothing(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $checkpoints = $this->scripts("a\n", ["a\nb\n", "a\nb\nc\n"]);
        $checkpoints[1]['sha256'] = hash('sha256', 'not this');
        $blobs = count($this->data()->allFiles('versions'));

        $this->upload($base['versionId'], $base['sha256'], $checkpoints)->assertStatus(422)->assertJson(['code' => 'checkpoint_mismatch']);

        $this->assertSame(0, FileVersion::query()->where('label', FileVersion::LABEL_OFFLINE)->count());
        // The upload sealed the head (a blob for it); no checkpoint blob is left behind.
        $this->assertLessThanOrEqual($blobs + 1, count($this->data()->allFiles('versions')));
    }

    public function test_more_than_200_checkpoints_is_422(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $one = $this->scripts("a\n", ["a\n"])[0];
        $many = array_map(fn (): array => ['checkpointId' => $this->newUlid()] + $one, range(1, VersionLimits::CHECKPOINT_MAX_PER_REQUEST + 1));

        $this->upload($base['versionId'], $base['sha256'], $many)->assertStatus(422)->assertJson(['code' => 'too_many_checkpoints']);
    }

    public function test_a_body_over_the_cap_is_413_before_it_is_parsed(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $huge = str_repeat('x', VersionLimits::CHECKPOINT_MAX_BODY_BYTES);
        $body = (string) json_encode(['nodeId' => $this->nodeId(self::DOC), 'baseVersionId' => $base['versionId'], 'baseSha256' => $base['sha256'], 'checkpoints' => [['pad' => $huge]]]);

        foreach ([true, false] as $declared) {
            $server = $this->transformHeadersToServerVars(array_filter([
                'Authorization' => 'Bearer '.$this->token,
                'Content-Type' => 'application/json',
                'Content-Length' => $declared ? (string) strlen($body) : null,
            ]));
            if (! $declared) {
                unset($server['CONTENT_LENGTH'], $server['HTTP_CONTENT_LENGTH']);
            }
            $this->call('POST', '/api/v1/files/versions/checkpoints', server: $server, content: $body)
                ->assertStatus(413)->assertJson(['code' => 'payload_too_large']);
        }
    }

    public function test_a_json_typed_batch_is_not_decoded_before_the_route_reads_it(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $body = (string) json_encode([
            'nodeId' => $this->nodeId(self::DOC), 'baseVersionId' => $base['versionId'], 'baseSha256' => $base['sha256'],
            'checkpoints' => $this->scripts("a\n", ["a\nb\n"]),
        ]);
        $parsedAtMatch = null;
        Event::listen(RouteMatched::class, function (RouteMatched $event) use (&$parsedAtMatch): void {
            $parsedAtMatch = $event->request->request->all();
        });
        // As public/index.php does before Request::capture().
        $server = JmapUploadContentType::mask([
            'REQUEST_METHOD' => 'POST',
            'REQUEST_URI' => '/api/v1/files/versions/checkpoints',
            ...$this->transformHeadersToServerVars(['Authorization' => 'Bearer '.$this->token, 'Content-Type' => 'application/json', 'Accept' => 'application/json']),
        ]);
        $this->assertSame('application/octet-stream', $server['CONTENT_TYPE']);

        $this->call('POST', '/api/v1/files/versions/checkpoints', server: $server, content: $body)->assertOk()->assertJsonCount(1, 'data.versionIds');
        $this->assertSame([], $parsedAtMatch);
    }

    public function test_a_blob_checkpoint_must_be_the_callers_own_text_under_the_cap(): void
    {
        $this->seedWgwUser('bob');
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $text = "a\nfrom a blob\n";
        $own = $this->uploadBlob($text);

        $this->upload($base['versionId'], $base['sha256'], [$this->blobCheckpoint($own, $text)])->assertOk();

        $base = $this->baseFrom($this->collabSave(self::DOC, "a\nnext\n"));
        $bobs = (string) $this->call('POST', '/api/v1/jmap/upload/bob', server: $this->transformHeadersToServerVars([
            'Authorization' => 'Bearer '.$this->issueBearerTokenFor('bob'),
            'Content-Type' => 'text/plain',
        ]), content: "bob only\n")->json('blobId');
        $this->upload($base['versionId'], $base['sha256'], [$this->blobCheckpoint($bobs, "bob only\n")])
            ->assertStatus(422)->assertJson(['code' => 'checkpoint_blob_invalid']);

        $big = $this->uploadBlob($text);
        JmapBlob::query()->where('blob_id', $big)->update(['size_bytes' => VersionLimits::MAX_DIFF_BYTES + 1]);
        $this->upload($base['versionId'], $base['sha256'], [$this->blobCheckpoint($big, $text)])
            ->assertStatus(422)->assertJson(['code' => 'checkpoint_blob_invalid']);

        $binary = $this->uploadBlob("a\0b");
        $this->upload($base['versionId'], $base['sha256'], [$this->blobCheckpoint($binary, "a\0b")])
            ->assertStatus(422)->assertJson(['code' => 'checkpoint_blob_invalid']);
    }

    public function test_a_script_whose_output_passes_the_cap_is_422(): void
    {
        $line = str_repeat('y', 1023)."\n";
        $big = str_repeat($line, intdiv(VersionLimits::MAX_DIFF_BYTES, 1024) - 2);
        $this->dav('PUT', 'users/alice/big.txt', $big)->assertSuccessful();
        $id = $this->nodeId('users/alice/big.txt');
        $head = $this->openHeadOf($id);
        $this->assertNotNull($head);
        $script = ['v' => 1, 'ops' => [['k', substr_count($big, "\n")], ['i', array_fill(0, 600, $line)]]];

        $this->upload((string) $head->version_id, hash('sha256', $big), [[
            'checkpointId' => $this->newUlid(),
            'clientTime' => now()->toIso8601ZuluString(),
            'sha256' => hash('sha256', 'whatever'),
            'script' => $script,
        ]], $id)->assertStatus(422)->assertJson(['code' => 'checkpoint_too_large']);
    }

    /** The save never waits on the upload: a later upload names the save that went first. */
    public function test_merged_into_links_a_save_that_went_before_the_upload(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $this->travel(61)->seconds();
        $save = $this->collabSave(self::DOC, "a\nb\n");
        $saved = (string) $save->json('versionId');

        $tip = $this->upload($base['versionId'], $base['sha256'], $this->scripts("a\n", ["a\nb\n"]), null, $saved)
            ->assertOk()->json('data.versionIds.0');

        $linked = FileVersion::query()->where('version_id', $saved)->sole();
        $this->assertSame($tip, $linked->merge_parent_version_id);
        $this->assertFalse(FileVersion::query()->where('version_id', $tip)->sole()->pending_merge);
        $this->listAs($this->nodeId(self::DOC))->assertJsonFragment(['versionId' => $saved, 'parentVersionIds' => [$linked->parent_version_id, $tip]]);
    }

    public function test_the_merge_save_is_its_own_sealed_version_with_the_link(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $this->travel(5)->seconds();
        $this->collabSave(self::DOC, "a\npeer\n");
        $head = $this->upload($base['versionId'], $base['sha256'], $this->scripts("a\n", ["a\nmine\n"]))->assertStatus(409)->json('headVersionId');
        $tip = $this->upload((string) $head, hash('sha256', "a\npeer\n"), $this->scripts("a\npeer\n", ["a\npeer\nmine\n"]))->assertOk()->json('data.versionIds.0');

        $put = $this->withBearer($this->token)
            ->putCollaboration('/api/v1/files/collaboration?path='.urlencode('/'.self::DOC), "a\npeer\nmine\n", null, [VersionHeaders::MERGES_CHECKPOINT => $tip])
            ->assertOk();

        $merge = FileVersion::query()->where('version_id', $put->json('versionId'))->sole();
        $this->assertSame($tip, $merge->merge_parent_version_id);
        $this->assertNotNull($merge->seq);
        $this->assertSame((string) $head, $merge->parent_version_id);
        $this->assertNull($this->openHeadOf($this->nodeId(self::DOC)));
        $this->assertFalse(FileVersion::query()->where('version_id', $tip)->sole()->pending_merge);
    }

    /** Another online peer already saved the merged state: the link goes on the head that was just sealed. */
    public function test_a_byte_identical_merge_save_links_the_sealed_head(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $tip = $this->upload($base['versionId'], $base['sha256'], $this->scripts("a\n", ["a\nmine\n"]))->assertOk()->json('data.versionIds.0');
        $this->travel(5)->seconds();
        $peer = (string) $this->collabSave(self::DOC, "a\nmine\n")->json('versionId');

        $put = $this->withBearer($this->token)
            ->putCollaboration('/api/v1/files/collaboration?path='.urlencode('/'.self::DOC), "a\nmine\n", null, [VersionHeaders::MERGES_CHECKPOINT => $tip])
            ->assertOk();

        $this->assertSame($peer, $put->json('versionId'));
        $this->assertSame($tip, FileVersion::query()->where('version_id', $peer)->sole()->merge_parent_version_id);
    }

    public function test_a_viewer_cannot_upload_checkpoints(): void
    {
        $this->seedWgwUser('bob');
        $this->seedSharedTeam('studio', 'alice', 'bob');
        mkdir(dirname($this->files()->path('users/alice/shared/x.md')), 0775, true);
        $base = $this->baseFrom($this->collabSave('users/alice/shared/x.md', "a\n"));
        $this->withBearer($this->token)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => '/users/alice/shared', 'kind' => 'member', 'defaultAccess' => 'view',
            'shareWith' => ['bob' => ['access' => 'view']],
        ])->assertCreated();

        $this->withBearer($this->issueBearerTokenFor('bob'))->postJson('/api/v1/files/versions/checkpoints', [
            'nodeId' => $this->nodeId('users/alice/shared/x.md'),
            'baseVersionId' => $base['versionId'],
            'baseSha256' => $base['sha256'],
            'checkpoints' => $this->scripts("a\n", ["a\nb\n"]),
        ])->assertNotFound();
        $this->assertSame(0, FileVersion::query()->where('label', FileVersion::LABEL_OFFLINE)->count());
    }

    public function test_the_31st_upload_in_a_minute_is_429_in_its_own_bucket(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $checkpoints = $this->scripts("a\n", ["a\nb\n"]);
        for ($i = 0; $i < VersionRateLimiters::REQUESTS_PER_MINUTE; $i++) {
            $this->upload($base['versionId'], $base['sha256'], $checkpoints)->assertOk();
        }

        $this->upload($base['versionId'], $base['sha256'], $checkpoints)->assertStatus(429);
        $this->withBearer($this->token)->postJson('/api/v1/files/versions', ['nodeId' => $this->nodeId(self::DOC), 'name' => 'still fine'])->assertCreated();
    }

    public function test_an_offline_restore_names_its_source(): void
    {
        $base = $this->baseFrom($this->collabSave(self::DOC, "a\n"));
        $source = (string) $base['versionId'];
        $checkpoints = $this->scripts("a\n", ["a\nb\n", "a\n"], ['restoredFrom' => [1 => $source]]);
        // A source that is gone does not block the upload.
        $checkpoints = [...$checkpoints, ...$this->scripts("a\n", ["a\nc\n"], ['restoredFrom' => [0 => $this->newUlid()]])];

        $ids = $this->upload($base['versionId'], $base['sha256'], $checkpoints)->assertOk()->json('data.versionIds');

        $restored = FileVersion::query()->where('version_id', $ids[1])->sole();
        $this->assertSame(FileVersion::LABEL_RESTORED_FROM, $restored->label);
        $this->assertSame($source, $restored->restored_from_version_id);
        $this->assertSame(FileVersion::LABEL_OFFLINE, FileVersion::query()->where('version_id', $ids[2])->sole()->label);
    }

    /** @return array{versionId: string, sha256: string} */
    private function baseFrom(TestResponse $put): array
    {
        return ['versionId' => (string) $put->json('versionId'), 'sha256' => (string) $put->json('contentSha256')];
    }

    /**
     * Checkpoint bodies whose scripts chain from `$base` through `$texts`.
     *
     * @param  list<string>  $texts
     * @param  array{name?: array<int, string>, restoredFrom?: array<int, string>}  $extra
     * @return list<array<string, mixed>>
     */
    private function scripts(string $base, array $texts, array $extra = []): array
    {
        $out = [];
        $previous = $base;
        foreach ($texts as $i => $text) {
            $this->travel(1)->seconds();
            $checkpoint = [
                'checkpointId' => $this->newUlid(),
                'clientTime' => now()->toIso8601ZuluString(),
                'sha256' => hash('sha256', $text),
                'script' => LineDiff::script($previous, $text),
            ];
            foreach (['name', 'restoredFrom'] as $key) {
                if (isset($extra[$key][$i])) {
                    $checkpoint[$key] = $extra[$key][$i];
                }
            }
            $out[] = $checkpoint;
            $previous = $text;
        }

        return $out;
    }

    /** @return array<string, mixed> */
    private function blobCheckpoint(string $blobId, string $text): array
    {
        return ['checkpointId' => $this->newUlid(), 'clientTime' => now()->toIso8601ZuluString(), 'sha256' => hash('sha256', $text), 'blobId' => $blobId];
    }

    /** @param  list<array<string, mixed>>  $checkpoints */
    private function upload(string $baseVersionId, string $baseSha256, array $checkpoints, ?string $nodeId = null, ?string $mergedInto = null): TestResponse
    {
        $body = [
            'nodeId' => $nodeId ?? $this->nodeId(self::DOC),
            'baseVersionId' => $baseVersionId,
            'baseSha256' => $baseSha256,
            'checkpoints' => $checkpoints,
        ];
        if ($mergedInto !== null) {
            $body['mergedInto'] = $mergedInto;
        }

        return $this->withBearer($this->token)->postJson('/api/v1/files/versions/checkpoints', $body);
    }

    private function listAs(string $nodeId): TestResponse
    {
        return $this->withBearer($this->token)->getJson('/api/v1/files/versions?nodeId='.$nodeId)->assertOk();
    }

    private function newestSealed(string $documentId): FileVersion
    {
        return FileVersion::query()->where('document_id', $documentId)->whereNotNull('seq')->orderByDesc('seq')->firstOrFail();
    }

    private function lines(int $n): string
    {
        return implode('', array_map(static fn (int $i): string => 'line '.$i."\n", range(1, $n)));
    }

    private function newUlid(): string
    {
        $this->ulid++;

        return substr(VersionRecorder::newId(), 0, 20).str_pad((string) $this->ulid, 6, '0', STR_PAD_LEFT);
    }
}
