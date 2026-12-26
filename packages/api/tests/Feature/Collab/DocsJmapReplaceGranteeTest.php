<?php

declare(strict_types=1);

namespace Tests\Feature\Collab;

use App\Models\DocYjsState;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Drive\DriveService;
use App\Storage\WgwStorage;
use Tests\Feature\Drive\Concerns\SharedWorkspaceFixture;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithFileNodeJmap;
use Tests\Support\SendsCollabLog;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #1517: a grantee's onExists=replace moves the old document to the owner's
 * trash (D5). The Docs state stays at the path, so the upload is detected.
 */
final class DocsJmapReplaceGranteeTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use InteractsWithFileNodeJmap;
    use SendsCollabLog;
    use SharedWorkspaceFixture;

    private const SIDECAR_KEY = 'users/alice/workspace/.plan.md.yjs';

    public function test_a_grantee_replace_keeps_the_docs_state_at_the_path(): void
    {
        $disk = app(WgwStorage::class)->files();
        $disk->put(self::SIDECAR_KEY, 'plan-history');
        $blobId = $this->uploadFileNodeBlob("# Uploaded plan\n", 'bob', $this->token('editor'), 'text/markdown');

        $this->fileNodeJmap([
            ['FileNode/set', [
                'accountId' => 'bob',
                'onExists' => 'replace',
                'create' => ['f0' => ['parentId' => $this->workspaceNodeId(), 'name' => 'plan.md', 'blobId' => $blobId]],
            ], 'c0'],
        ], $this->token('editor'))->assertOk()
            ->assertJsonPath('methodResponses.0.1.created.f0.name', 'plan.md');

        $this->assertSame("# Uploaded plan\n", $disk->read('users/alice/workspace/plan.md'));
        $this->assertSame(self::PLAN_BODY, $disk->read('users/alice/.Trash/plan.md'));
        $this->assertSame('plan-history', $disk->read(self::SIDECAR_KEY));
        $row = DocYjsState::query()->where('storage_key', 'users/alice/workspace/plan.md')->sole();
        $this->assertSame(hash('sha256', self::PLAN_BODY), $row->content_etag);
        $this->withBearer($this->token('editor'))
            ->get('/api/v1/files/collaboration?path='.urlencode(self::PLAN).'&format=yjs')
            ->assertOk()
            ->assertHeader(CollabExternalWrite::HEADER, '1');
    }

    /** #2446: the log is copied to the node at the path; the trashed file keeps its own. */
    public function test_a_grantee_replace_keeps_the_log_and_flags_the_text(): void
    {
        config(['wgw.collab.epochs' => true]);
        $this->withBearer($this->token('owner'))
            ->putCollaboration('/api/v1/files/collaboration?path='.urlencode(self::PLAN), self::PLAN_BODY, "\x01base")
            ->assertOk();
        $this->withBearer($this->token('owner'))
            ->sendLog('POST', '/api/v1/files/collaboration/updates?path='.urlencode(self::PLAN), self::logFrame(['epoch' => 'e0'], "\x02a"))
            ->assertCreated();
        $blobId = $this->uploadFileNodeBlob("# Uploaded plan\n", 'bob', $this->token('editor'), 'text/markdown');

        $this->fileNodeJmap([
            ['FileNode/set', [
                'accountId' => 'bob',
                'onExists' => 'replace',
                'create' => ['f0' => ['parentId' => $this->workspaceNodeId(), 'name' => 'plan.md', 'blobId' => $blobId]],
            ], 'c0'],
        ], $this->token('editor'))->assertOk();

        $load = $this->withBearer($this->token('editor'))
            ->get('/api/v1/files/collaboration?path='.urlencode(self::PLAN).'&format=yjs-log')
            ->assertOk()
            ->assertHeader(CollabExternalWrite::HEADER, '1');
        $frame = self::readLogFrame((string) $load->getContent());
        $this->assertSame("\x01base", $frame['base']);
        $this->assertSame(["\x02a"], $frame['entries']);

        // Restoring the trashed file from the owner's trash loads the edits it had.
        $this->assertSame('Renamed', app(DriveService::class)->renameItem(
            $this->drivePrincipal('alice'),
            self::WORKSPACE,
            self::OWNER_TRASH.'/plan.md',
            'restored.md',
        ));
        $restored = self::readLogFrame((string) $this->withBearer($this->token('owner'))
            ->get('/api/v1/files/collaboration?path='.urlencode(self::WORKSPACE.'/restored.md').'&format=yjs-log')
            ->assertOk()
            ->getContent());
        $this->assertSame("\x01base", $restored['base']);
        $this->assertSame(["\x02a"], $restored['entries']);
    }
}
