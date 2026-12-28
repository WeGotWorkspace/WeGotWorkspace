<?php

declare(strict_types=1);

namespace Tests\Feature\Collab;

use App\Models\CollabEpoch;
use App\Models\CollabUpdateLogEntry;
use App\Services\Collab\CollabExternalWrite;
use Illuminate\Testing\TestResponse;
use Tests\Feature\Versions\VersionHistoryTestCase;
use Tests\Support\SendsCollabLog;

/**
 * #2446 chunk A: the update log follows the document's node. Renames, moves,
 * trash and directory moves keep it; a directory copy copies it; a save swap
 * and a replace carry it to the new node; a hard delete purges it.
 */
final class DocsCollabLogNodesTest extends VersionHistoryTestCase
{
    use SendsCollabLog;

    private const BASE = "\x01base";

    protected function setUp(): void
    {
        parent::setUp();
        config(['wgw.collab.epochs' => true]);
    }

    public function test_rename_move_trash_and_restore_keep_the_base_and_the_log(): void
    {
        $this->seedDoc('users/alice/plan.md');
        $this->append('users/alice/plan.md', "\x02a");
        $this->append('users/alice/plan.md', "\x02b");
        $this->dav('MKCOL', 'users/alice/docs')->assertStatus(201);
        $this->dav('MKCOL', 'users/alice/.Trash')->assertStatus(201);

        $steps = [
            ['users/alice/plan.md', 'users/alice/renamed.md'],
            ['users/alice/renamed.md', 'users/alice/docs/renamed.md'],
            ['users/alice/docs/renamed.md', 'users/alice/.Trash/renamed.md'],
            ['users/alice/.Trash/renamed.md', 'users/alice/plan.md'],
        ];
        foreach ($steps as [$from, $to]) {
            $this->davMove($from, $to)->assertSuccessful();

            $frame = $this->load($to);
            $this->assertSame(self::BASE, $frame['base'], $to);
            $this->assertSame(["\x02a", "\x02b"], $frame['entries'], $to);
            $this->assertSame(2, $frame['header']['lastSeq']);
        }
        $this->assertSame(2, CollabUpdateLogEntry::query()->count());
        $this->assertSame(1, CollabEpoch::query()->count());
    }

    public function test_a_directory_move_keeps_the_log(): void
    {
        $this->dav('MKCOL', 'users/alice/a')->assertStatus(201);
        $this->seedDoc('users/alice/a/plan.md');
        $this->append('users/alice/a/plan.md', "\x02a");

        $this->davMove('users/alice/a', 'users/alice/b')->assertSuccessful();

        $frame = $this->load('users/alice/b/plan.md');
        $this->assertSame(self::BASE, $frame['base']);
        $this->assertSame(["\x02a"], $frame['entries']);
    }

    public function test_a_directory_copy_carries_the_log_to_the_new_node(): void
    {
        $this->dav('MKCOL', 'users/alice/a')->assertStatus(201);
        $this->seedDoc('users/alice/a/plan.md');
        $this->append('users/alice/a/plan.md', "\x02a");

        $this->dav('COPY', 'users/alice/a', null, [
            'HTTP_DESTINATION' => 'http://localhost/files/users/alice/c',
            'HTTP_OVERWRITE' => 'F',
        ])->assertStatus(201);

        $copy = $this->load('users/alice/c/plan.md');
        $this->assertSame(self::BASE, $copy['base']);
        $this->assertSame(["\x02a"], $copy['entries']);

        // The copy is its own document: an edit there leaves the original alone.
        $this->append('users/alice/c/plan.md', "\x02c");
        $this->assertSame(["\x02a"], $this->load('users/alice/a/plan.md')['entries']);
        $this->assertSame(["\x02a", "\x02c"], $this->load('users/alice/c/plan.md')['entries']);
        $this->assertSame(3, CollabUpdateLogEntry::query()->count());
    }

    public function test_save_swap_away_and_back_keeps_the_log_and_flags_the_text(): void
    {
        $this->seedDoc('users/alice/plan.md');
        $this->append('users/alice/plan.md', "\x02a");

        $this->dav('PUT', 'users/alice/plan.md.tmp', "# Saved in an editor\n")->assertSuccessful();
        $this->davMove('users/alice/plan.md', 'users/alice/plan.md~')->assertStatus(201);
        $this->davMove('users/alice/plan.md.tmp', 'users/alice/plan.md')->assertStatus(201);
        $this->dav('DELETE', 'users/alice/plan.md~')->assertSuccessful();

        $response = $this->loadResponse('users/alice/plan.md');
        $response->assertHeader(CollabExternalWrite::HEADER, '1');
        $frame = self::readLogFrame((string) $response->getContent());
        $this->assertSame(self::BASE, $frame['base']);
        $this->assertSame(["\x02a"], $frame['entries']);
        $this->assertSame("# Saved in an editor\n", $this->files()->get('users/alice/plan.md'));
    }

    public function test_replacing_the_file_keeps_the_log_and_flags_the_text(): void
    {
        $this->seedDoc('users/alice/plan.md');
        $this->append('users/alice/plan.md', "\x02a");

        $this->jmap([
            ['FileNode/set', [
                'accountId' => 'alice',
                'onExists' => 'replace',
                'create' => ['f0' => [
                    'parentId' => $this->nodeId('users/alice'),
                    'name' => 'plan.md',
                    'blobId' => $this->uploadBlob("# Uploaded\n"),
                ]],
            ], 'c0'],
        ])->assertOk()->assertJsonPath('methodResponses.0.1.created.f0.name', 'plan.md');

        $response = $this->loadResponse('users/alice/plan.md');
        $response->assertHeader(CollabExternalWrite::HEADER, '1');
        $frame = self::readLogFrame((string) $response->getContent());
        $this->assertSame(self::BASE, $frame['base']);
        $this->assertSame(["\x02a"], $frame['entries']);
        $this->assertSame(1, CollabUpdateLogEntry::query()->count());
    }

    public function test_a_hard_delete_purges_the_log(): void
    {
        $this->seedDoc('users/alice/plan.md');
        $this->append('users/alice/plan.md', "\x02a");
        $this->assertNotSame([], $this->data()->allFiles('collab'));

        $this->dav('DELETE', 'users/alice/plan.md')->assertStatus(204);

        $this->assertSame(0, CollabUpdateLogEntry::query()->count());
        $this->assertSame(0, CollabEpoch::query()->count());
        $this->assertSame([], $this->data()->allFiles('collab'));
    }

    private function seedDoc(string $key): void
    {
        // An old-client save creates the base before the log exists.
        $this->collabSave($key, "# Plan\n", self::BASE);
    }

    private function append(string $key, string $update): void
    {
        $this->withBearer($this->token)
            ->sendLog('POST', '/api/v1/files/collaboration/updates?path='.rawurlencode('/'.$key), self::logFrame(['epoch' => 'e0'], $update))
            ->assertCreated();
    }

    /**
     * @return array{header: array<string, mixed>, base: string, entries: list<string>}
     */
    private function load(string $key): array
    {
        return self::readLogFrame((string) $this->loadResponse($key)->getContent());
    }

    private function loadResponse(string $key): TestResponse
    {
        return $this->withBearer($this->token)
            ->get('/api/v1/files/collaboration?path='.rawurlencode('/'.$key).'&format=yjs_log')
            ->assertOk();
    }
}
