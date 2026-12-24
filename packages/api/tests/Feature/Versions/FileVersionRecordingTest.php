<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Models\DocYjsState;
use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Services\Drive\DocAttachmentsService;
use App\Services\Drive\DriveService;
use App\Services\Versions\VersionHeaders;
use App\Services\Versions\VersionMaintenance;
use App\Services\Versions\WriteActor;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Every Drive write path records a version (Epic #2399, spec § Recording and
 * the write-path table): rolling head, forced seals, genesis, save swaps,
 * replace on exists, the DAV MOVE overwrite fix, drift and the failure policy.
 */
final class FileVersionRecordingTest extends VersionHistoryTestCase
{
    public function test_collab_saves_roll_one_head_and_a_save_after_the_window_seals_it(): void
    {
        $first = $this->collabSave('users/alice/plan.md', "# Plan\n");
        $id = $this->liveNode('users/alice/plan.md')->node_id;
        $head = $this->openHeadOf($id);
        $this->assertNotNull($head);
        $this->assertSame(['alice'], $head->saved_by);
        $first->assertJsonPath('versionId', $head->version_id)
            ->assertJsonPath('contentSha256', hash('sha256', "# Plan\n"));

        $this->travel(20)->seconds();
        $this->collabSave('users/alice/plan.md', "# Plan\n\nOne\n");
        $this->assertCount(1, $this->versionsOf($id), 'A save inside the window only updates the head.');

        $this->travel(61)->seconds();
        $third = $this->collabSave('users/alice/plan.md', "# Plan\n\nOne\nTwo\n");

        $this->assertSame(["# Plan\n\nOne\n", "# Plan\n\nOne\nTwo\n"], $this->contentsOf($id));
        $versions = $this->versionsOf($id);
        $this->assertSame(1, $versions[0]->seq);
        $this->assertNull($versions[0]->label);
        $third->assertJsonPath('versionId', $versions[1]->version_id);
    }

    public function test_a_byte_identical_save_records_nothing(): void
    {
        $this->collabSave('users/alice/same.md', "same\n");
        $id = $this->liveNode('users/alice/same.md')->node_id;
        $this->travel(2)->minutes();

        $this->collabSave('users/alice/same.md', "same\n");

        // The idle head was sealed before the write; the identical bytes add nothing.
        $this->assertCount(1, $this->versionsOf($id));
        $this->assertNull($this->openHeadOf($id));
    }

    public function test_dav_put_over_a_file_seals_the_head_as_before_overwrite(): void
    {
        $this->dav('PUT', 'users/alice/notes.txt', "one\n")->assertSuccessful();
        $id = $this->liveNode('users/alice/notes.txt')->node_id;
        $this->assertSame("one\n", $this->contentsOf($id)[0], 'A new file opens a head.');

        $this->dav('PUT', 'users/alice/notes.txt', "two\n")->assertSuccessful();

        $versions = $this->versionsOf($id);
        $this->assertCount(2, $versions);
        $this->assertSame(FileVersion::LABEL_BEFORE_OVERWRITE, $versions[0]->label);
        $this->assertSame(["one\n", "two\n"], $this->contentsOf($id));
        $this->assertSame(['alice'], $versions[1]->saved_by);
    }

    public function test_the_first_write_to_a_file_without_history_stores_genesis(): void
    {
        $this->files()->put('users/alice/old.md', "from before\n");
        $id = $this->nodeId('users/alice/old.md');

        $this->collabSave('users/alice/old.md', "edited\n");

        $versions = $this->versionsOf($id);
        $this->assertSame(FileVersion::LABEL_GENESIS, $versions[0]->label);
        $this->assertSame([], $versions[0]->saved_by);
        $this->assertSame(["from before\n", "edited\n"], $this->contentsOf($id));
    }

    public function test_jmap_blob_update_seals_before_overwrite(): void
    {
        $this->collabSave('users/alice/doc.md', "# v1\n");
        $id = $this->liveNode('users/alice/doc.md')->node_id;
        $blobId = $this->uploadBlob("# v2\n");

        $this->jmap([['FileNode/set', ['accountId' => 'alice', 'update' => [$id => ['blobId' => $blobId]]], 'c0']])
            ->assertOk()->assertJsonPath('methodResponses.0.1.updated.'.$id.'.size', 5);

        $this->assertSame(["# v1\n", "# v2\n"], $this->contentsOf($id));
        $this->assertSame(FileVersion::LABEL_BEFORE_OVERWRITE, $this->versionsOf($id)[0]->label);
    }

    public function test_jmap_create_opens_a_head(): void
    {
        $parentId = $this->nodeId('users/alice');
        $this->jmap([['FileNode/set', ['accountId' => 'alice', 'create' => [
            'f0' => ['parentId' => $parentId, 'name' => 'new.txt', 'blobId' => $this->uploadBlob("new\n")],
        ]], 'c0']])->assertOk();

        $id = $this->liveNode('users/alice/new.txt')->node_id;
        $this->assertSame(["new\n"], $this->contentsOf($id));
        $this->assertSame(['alice'], $this->openHeadOf($id)?->saved_by);
    }

    public function test_jmap_note_markdown_write_records_through_the_pre_write_hook(): void
    {
        $key = 'users/alice/.notes/Drafts/idea.md';
        $this->files()->put($key, "---\ntitle: Idea\n---\nBody\n");
        $id = $this->nodeId($key);

        $blobId = $this->uploadBlob("---\ntitle: Better idea\n---\nBody\n");
        $this->jmap([['FileNode/set', ['accountId' => 'alice', 'update' => [$id => ['blobId' => $blobId]]], 'c0']])
            ->assertOk()->assertJsonPath('methodResponses.0.1.notUpdated', []);

        $contents = $this->contentsOf($id);
        $this->assertSame("---\ntitle: Idea\n---\nBody\n", $contents[0]);
        $this->assertSame((string) $this->files()->get($key), end($contents));
        $this->assertStringContainsString('Better idea', (string) end($contents));
    }

    public function test_replace_on_exists_keeps_the_history_on_the_new_node(): void
    {
        $this->collabSave('users/alice/report.md', "# draft\n");
        $oldId = $this->liveNode('users/alice/report.md')->node_id;
        $this->travel(2)->minutes();
        $this->collabSave('users/alice/report.md', "# draft 2\n");

        $parentId = $this->nodeId('users/alice');
        $this->jmap([['FileNode/set', ['accountId' => 'alice', 'onExists' => 'replace', 'create' => [
            'f0' => ['parentId' => $parentId, 'name' => 'report.md', 'blobId' => $this->uploadBlob("# uploaded\n")],
        ]], 'c0']])->assertOk()->assertJsonPath('methodResponses.0.1.destroyed.0', $oldId);

        $newId = $this->liveNode('users/alice/report.md')->node_id;
        $this->assertNotSame($oldId, $newId);
        $this->assertSame(["# draft\n", "# draft 2\n", "# uploaded\n"], $this->contentsOf($newId));
        $this->assertSame(FileVersion::LABEL_BEFORE_OVERWRITE, $this->versionsOf($newId)[1]->label);
        $this->assertSame([], $this->versionsOf($oldId));
    }

    public function test_mcp_write_records_and_sets_no_outside_write_marker(): void
    {
        $this->collabSave('users/alice/mcp.md', "# before\n");
        $id = $this->liveNode('users/alice/mcp.md')->node_id;
        // A sidecar without a row: an outside-write marker would insert one.
        $this->files()->put('users/alice/.mcp.md.yjs', 'yjs');
        DocYjsState::query()->delete();

        app(DriveService::class)->writeText(['username' => 'alice', 'role' => 'user'], '/users/alice/mcp.md', "# from mcp\n");
        $this->runDeferred();

        $this->assertSame(0, DocYjsState::query()->count());
        $this->assertSame(["# before\n", "# from mcp\n"], $this->contentsOf($id));
        $this->assertSame(FileVersion::LABEL_BEFORE_OVERWRITE, $this->versionsOf($id)[0]->label);
    }

    public function test_a_collab_markdown_save_sets_no_outside_write_marker(): void
    {
        $this->collabSave('users/alice/m.md', "# one\n");
        $this->files()->put('users/alice/.m.md.yjs', 'yjs');
        DocYjsState::query()->delete();

        $this->collabSave('users/alice/m.md', "# two\n");

        $this->assertSame(0, DocYjsState::query()->count());
    }

    public function test_a_doc_attachment_image_records_no_version(): void
    {
        $this->collabSave('users/alice/pics.md', "# pics\n");
        $docId = $this->liveNode('users/alice/pics.md')->node_id;

        $image = app(DocAttachmentsService::class)->storeImageForDoc($docId, "\x89PNG\r\n\x1a\n\0\0", 'png', new WriteActor('alice'));

        $this->assertSame([], $this->versionsOf((string) $image->node_id));
    }

    public function test_save_swap_tmp_over_doc_keeps_the_history(): void
    {
        $this->dav('PUT', 'users/alice/essay.txt', "v1\n")->assertSuccessful();
        $this->dav('PUT', 'users/alice/essay.txt', "v2\n")->assertSuccessful();
        $oldId = $this->liveNode('users/alice/essay.txt')->node_id;

        $this->dav('PUT', 'users/alice/~essay.tmp', "v3\n")->assertSuccessful();
        $this->davMove('users/alice/~essay.tmp', 'users/alice/essay.txt')->assertStatus(204);

        $newId = $this->liveNode('users/alice/essay.txt')->node_id;
        $this->assertSame(["v1\n", "v2\n", "v3\n"], $this->contentsOf($newId));
        $this->assertSame([], $this->versionsOf($oldId));
    }

    public function test_save_swap_away_and_back_keeps_the_history(): void
    {
        $this->dav('PUT', 'users/alice/essay.txt', "v1\n")->assertSuccessful();
        $docId = $this->liveNode('users/alice/essay.txt')->node_id;

        $this->dav('PUT', 'users/alice/essay.txt.tmp', "v2\n")->assertSuccessful();
        $this->davMove('users/alice/essay.txt', 'users/alice/essay.txt~')->assertStatus(201);
        $this->davMove('users/alice/essay.txt.tmp', 'users/alice/essay.txt')->assertStatus(201);
        $this->dav('DELETE', 'users/alice/essay.txt~')->assertSuccessful();

        $newId = $this->liveNode('users/alice/essay.txt')->node_id;
        $this->assertSame(["v1\n", "v2\n"], $this->contentsOf($newId));
        $this->assertSame(FileVersion::LABEL_BEFORE_OVERWRITE, $this->versionsOf($newId)[0]->label);
        $this->assertSame([], $this->versionsOf($docId));
    }

    public function test_save_swap_with_a_kept_backup_keeps_the_history_on_the_document(): void
    {
        $this->dav('PUT', 'users/alice/essay.txt', "v1\n")->assertSuccessful();

        foreach (["v2\n", "v3\n"] as $content) {
            $this->dav('PUT', 'users/alice/essay.txt.tmp', $content)->assertSuccessful();
            $this->davMove('users/alice/essay.txt', 'users/alice/essay.txt~');
            $this->davMove('users/alice/essay.txt.tmp', 'users/alice/essay.txt');
        }

        $docId = $this->liveNode('users/alice/essay.txt')->node_id;
        // The second round overwrites the kept backup, whose head is sealed first (the repeated v1).
        $this->assertSame(["v1\n", "v1\n", "v2\n", "v3\n"], $this->contentsOf($docId));
        $this->assertSame([], $this->versionsOf($this->liveNode('users/alice/essay.txt~')->node_id));
    }

    /** A collab save right after an outside overwrite does not fold into it (spec § Edge cases). */
    public function test_an_outside_overwrite_stays_its_own_version_under_a_quick_collab_save(): void
    {
        $this->collabSave('users/alice/notes.md', "# mine\n");
        $this->travel(5)->seconds();
        $this->dav('PUT', 'users/alice/notes.md', "# theirs\n")->assertSuccessful();
        $this->travel(5)->seconds();
        $this->collabSave('users/alice/notes.md', "# merged\n");

        $id = $this->nodeId('users/alice/notes.md');
        $this->assertSame(["# mine\n", "# theirs\n", "# merged\n"], $this->contentsOf($id));
    }

    public function test_a_rename_to_a_temp_name_without_a_swap_back_keeps_the_history_on_the_node(): void
    {
        $this->dav('PUT', 'users/alice/keep.txt', "kept\n")->assertSuccessful();
        $id = $this->liveNode('users/alice/keep.txt')->node_id;

        $this->davMove('users/alice/keep.txt', 'users/alice/keep.txt~')->assertStatus(201);

        $this->assertSame($id, $this->liveNode('users/alice/keep.txt~')->node_id);
        $this->assertSame(["kept\n"], $this->contentsOf($id));
    }

    public function test_dav_move_over_a_file_tombstones_the_overwritten_node_and_adopts_its_history(): void
    {
        $this->dav('PUT', 'users/alice/b.txt', "b1\n")->assertSuccessful();
        $this->dav('PUT', 'users/alice/b.txt', "b2\n")->assertSuccessful();
        $this->dav('PUT', 'users/alice/a.txt', "a1\n")->assertSuccessful();
        $bId = $this->liveNode('users/alice/b.txt')->node_id;
        $aId = $this->liveNode('users/alice/a.txt')->node_id;
        $state = $this->jmap([['FileNode/get', ['accountId' => 'alice', 'ids' => []], 'g']])->json('methodResponses.0.1.state');

        $this->davMove('users/alice/a.txt', 'users/alice/b.txt')->assertStatus(204);

        $this->assertSame($aId, $this->liveNode('users/alice/b.txt')->node_id);
        $this->assertSame(1, JmapFileNode::query()->where('storage_key', 'users/alice/b.txt')->whereNull('deleted_at')->count());
        $this->jmap([['FileNode/changes', ['accountId' => 'alice', 'sinceState' => $state], 'c']])
            ->assertOk()->assertJsonPath('methodResponses.0.1.destroyed', [$bId]);
        $this->assertSame(["b1\n", "b2\n", "a1\n"], $this->contentsOf($aId));
    }

    public function test_a_hard_delete_removes_the_versions_and_blobs(): void
    {
        $this->dav('PUT', 'users/alice/gone.txt', "1\n")->assertSuccessful();
        $this->dav('PUT', 'users/alice/gone.txt', "2\n")->assertSuccessful();
        $id = $this->liveNode('users/alice/gone.txt')->node_id;
        $this->assertNotSame([], $this->data()->allFiles('versions/'.$id));

        $this->dav('DELETE', 'users/alice/gone.txt')->assertSuccessful();

        $this->assertSame([], $this->versionsOf($id));
        $this->assertSame([], $this->data()->allFiles('versions/'.$id));
    }

    public function test_a_disk_change_outside_wgw_is_stored_as_after_gap(): void
    {
        $this->collabSave('users/alice/drift.md', "# app\n");
        $id = $this->liveNode('users/alice/drift.md')->node_id;
        $this->files()->put('users/alice/drift.md', "# changed on disk, longer\n");

        $this->collabSave('users/alice/drift.md', "# app again\n");

        $versions = $this->versionsOf($id);
        $this->assertSame(FileVersion::LABEL_AFTER_GAP, $versions[0]->label);
        $this->assertSame(["# changed on disk, longer\n", "# app again\n"], $this->contentsOf($id));
    }

    public function test_binary_content_over_a_text_file_keeps_its_history_and_records_nothing(): void
    {
        $this->dav('PUT', 'users/alice/data.txt', "text\n")->assertSuccessful();
        $id = $this->liveNode('users/alice/data.txt')->node_id;

        $this->dav('PUT', 'users/alice/data.txt', "\0\x01binary")->assertSuccessful();

        $versions = $this->versionsOf($id);
        $this->assertCount(1, $versions);
        $this->assertSame("text\n", $this->contentsOf($id)[0]);
        $this->assertFalse($versions[0]->isOpen());
    }

    public function test_a_recording_failure_never_fails_the_write_and_marks_a_gap(): void
    {
        $this->dav('PUT', 'users/alice/fail.txt', "1\n")->assertSuccessful();
        $this->dav('PUT', 'users/alice/fail.txt', "2\n")->assertSuccessful();
        $id = $this->liveNode('users/alice/fail.txt')->node_id;
        // The version blob folder becomes a file: every seal copy fails.
        $root = $this->data()->path('versions/'.$id);
        array_map('unlink', glob($root.'/*') ?: []);
        rmdir($root);
        file_put_contents($root, 'blocked');
        $logged = [];
        Log::listen(static function (MessageLogged $message) use (&$logged): void {
            $logged[] = $message->message;
        });

        $this->dav('PUT', 'users/alice/fail.txt', "3\n")->assertSuccessful();

        $this->assertSame("3\n", $this->files()->get('users/alice/fail.txt'));
        $this->assertContains('file_version_record_failed', $logged);
        unlink($root);
        $sealed = FileVersion::query()->where('document_id', $id)->whereNotNull('seq')->orderByDesc('seq')->first();
        $this->assertTrue($sealed?->gap_after);

        $this->dav('PUT', 'users/alice/fail.txt', "4\n")->assertSuccessful();
        $this->assertSame(FileVersion::LABEL_AFTER_GAP, FileVersion::query()->where('document_id', $id)->whereNotNull('seq')->orderByDesc('seq')->first()?->label);
    }

    public function test_collab_get_returns_the_version_headers_on_200_and_304(): void
    {
        $save = $this->collabSave('users/alice/get.md', "# get\n", "\x01\x02");
        $versionId = (string) $save->json('versionId');
        $url = '/api/v1/files/collaboration?path='.urlencode('/users/alice/get.md');

        $ok = $this->withBearer($this->token)->get($url)->assertOk()
            ->assertHeader(VersionHeaders::VERSION_ID, $versionId)
            ->assertHeader(VersionHeaders::CONTENT_SHA256, hash('sha256', "# get\n"));
        $this->withBearer($this->token)->get($url, ['If-None-Match' => (string) $ok->headers->get('ETag')])
            ->assertStatus(304)
            ->assertHeader(VersionHeaders::VERSION_ID, $versionId);
        $this->withBearer($this->token)->get($url.'&format=yjs')->assertOk()
            ->assertHeader(VersionHeaders::VERSION_ID, $versionId)
            ->assertHeader(VersionHeaders::CONTENT_SHA256, hash('sha256', "# get\n"));
    }

    public function test_the_deferred_step_turns_older_keyframes_into_deltas_that_rebuild(): void
    {
        $base = implode('', array_map(static fn (int $i): string => "line {$i}\n", range(1, 200)));
        $this->dav('PUT', 'users/alice/long.txt', $base)->assertSuccessful();
        $this->dav('PUT', 'users/alice/long.txt', $base."more\n")->assertSuccessful();
        $this->dav('PUT', 'users/alice/long.txt', "first\n".$base."more\n")->assertSuccessful();
        $id = $this->liveNode('users/alice/long.txt')->node_id;

        $versions = $this->versionsOf($id);
        $this->assertSame([FileVersion::KIND_DELTA, FileVersion::KIND_KEYFRAME, FileVersion::KIND_OPEN], array_map(fn (FileVersion $v): string => $v->kind, $versions));
        $this->assertSame([$base, $base."more\n", "first\n".$base."more\n"], $this->contentsOf($id));
        $this->assertLessThan(200, $versions[0]->stored_bytes);
    }

    /** A fold that stops half way leaves every version rebuilding (fresh blob keys, one commit). */
    public function test_a_fold_that_fails_before_its_commit_keeps_the_chain_intact(): void
    {
        $base = implode('', array_map(static fn (int $i): string => "line {$i}\n", range(1, 200)));
        $texts = [$base, $base."more\n", "first\n".$base."more\n", "first\n".$base."more\nlast\n"];
        foreach ($texts as $text) {
            $this->dav('PUT', 'users/alice/long.txt', $text)->assertSuccessful();
        }
        $id = $this->liveNode('users/alice/long.txt')->node_id;
        $versions = $this->versionsOf($id);
        $this->assertSame(FileVersion::KIND_DELTA, $versions[0]->kind);
        $this->assertSame(FileVersion::KIND_DELTA, $versions[1]->kind);

        DB::listen(static function (QueryExecuted $query): void {
            if (str_starts_with(strtolower($query->sql), 'delete from') && str_contains($query->sql, 'file_versions')) {
                throw new \RuntimeException('stopped before the commit');
            }
        });
        try {
            app(VersionMaintenance::class)->fold($versions[1]);
            $this->fail('The fold should have stopped.');
        } catch (\RuntimeException $e) {
            $this->assertSame('stopped before the commit', $e->getMessage());
        }

        $this->assertSame($texts, $this->contentsOf($id));
    }
}
