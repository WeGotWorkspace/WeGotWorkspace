<?php

declare(strict_types=1);

namespace Tests\Feature\Collab;

use App\Services\Collab\DocCollabDocumentService;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Sleep;
use Tests\Support\SendsCollabLog;
use Tests\Support\SendsFramedCollaboration;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwTestDisks;

/**
 * #2446 chunk A: load, append, fold, compact and archive on
 * `files/collaboration`, in phase 1 (the default) and with the phase setting on.
 */
final class CollabUpdateLogEndpointsTest extends WgwDatabaseTestCase
{
    use SendsCollabLog;
    use SendsFramedCollaboration;

    private const ROOM = '/users/alice/docs/log.md';

    private const EPOCH_1 = 'e0123456789abcdef';

    private string $dataDir = '';

    private string $token = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->dataDir = storage_path('framework/testing/wgw-collab-log-'.uniqid('', true));
        File::ensureDirectoryExists($this->dataDir.'/files/users/alice/docs');
        WgwTestDisks::refresh($this->dataDir);
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->token = $this->issueBearerToken();
    }

    protected function tearDown(): void
    {
        if ($this->dataDir !== '' && File::isDirectory($this->dataDir)) {
            File::deleteDirectory($this->dataDir);
        }
        parent::tearDown();
    }

    public function test_phase_one_load_says_fold_and_refuses_appends_and_compactions(): void
    {
        $this->seedDocument("# Log\n", "\x01base");

        $load = $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->assertOk();
        $frame = self::readLogFrame((string) $load->getContent());
        $this->assertSame('fold', $frame['header']['mode']);
        $this->assertSame('e0', $frame['header']['epoch']);
        $this->assertSame(0, $frame['header']['lastSeq']);
        $this->assertSame("\x01base", $frame['base']);
        $this->assertSame([], $frame['entries']);
        $this->assertSame(hash('sha256', "# Log\n"), $frame['header']['contentTag']);
        $load->assertHeader('ETag', '"'.sha1("\x01base").'.e0.0"');

        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], "\x02u"))
            ->assertStatus(409)
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertJsonPath('code', 'epochs_disabled')
            ->assertJsonPath('error', 'epochs_disabled')
            ->assertJsonPath('status', 409);
        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => self::EPOCH_1, 'compactFrom' => 'e0', 'foldsThrough' => 0, 'compactedBytes' => 5], "\x03new"), ['If-Match' => '"'.sha1("\x01base").'"'])
            ->assertStatus(409)
            ->assertJsonPath('code', 'epochs_disabled');
        $this->assertSame("\x01base", $this->sidecar());
    }

    public function test_phase_one_fold_and_old_client_save_work_side_by_side(): void
    {
        $this->seedDocument("# Log\n", "\x01base");

        $fold = $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 0, 'textMatch' => hash('sha256', "# Log\n")], "\x01merged", "# Log v2\n"), ['If-Match' => '"'.sha1("\x01base").'"'])
            ->assertOk()
            ->assertJsonPath('epoch', 'e0')
            ->assertJsonPath('lastSeq', 0)
            ->assertJsonPath('textWritten', true)
            ->assertJsonPath('baseEtag', '"'.sha1("\x01merged").'"');
        $fold->assertHeader('ETag', '"'.sha1("\x01merged").'.e0.0"');
        $this->assertSame("# Log v2\n", $this->text());

        // An old client loads the folded base as plain v1 bytes and saves full state as today.
        $this->withBearer($this->token)->get($this->url().'&format=yjs')->assertOk()->assertHeader('ETag', '"'.sha1("\x01merged").'"');
        $this->withBearer($this->token)
            ->putCollaboration($this->url(), "# Log v3\n", "\x01old", ['If-Match' => '"'.sha1("\x01merged").'"'])
            ->assertOk();

        // The new client's next fold with the stale base tag is 412; after a reload it saves.
        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 0], "\x01mine"), ['If-Match' => '"'.sha1("\x01merged").'"'])
            ->assertStatus(412)
            ->assertJsonPath('code', 'precondition_failed');
        $this->assertSame("\x01old", $this->sidecar());
        $this->assertSame("# Log v3\n", $this->text());
        $this->assertFalse((bool) $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->headers->get('X-Wgw-External-Write'));
    }

    public function test_a_held_document_lock_refuses_the_log_load_instead_of_racing(): void
    {
        $this->seedDocument("# Log\n", "\x01base");

        $lock = Cache::lock(DocCollabDocumentService::documentLockKey('users/alice/docs/.log.md.yjs'), 60);
        $this->assertTrue($lock->get());
        Sleep::fake(syncWithCarbon: true);

        $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->assertStatus(503);

        $lock->release();
        $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->assertOk();
    }

    public function test_fold_needs_a_precondition(): void
    {
        $this->seedDocument("# Log\n", "\x01base");

        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 0], "\x01x"))
            ->assertStatus(428)
            ->assertJsonPath('code', 'precondition_required');
        $this->assertSame("\x01base", $this->sidecar());
    }

    public function test_first_fold_creates_the_base_with_if_none_match(): void
    {
        $this->storage()->files()->put('users/alice/docs/log.md', "# New\n");

        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 0], "\x01first"), ['If-None-Match' => '*'])
            ->assertOk();
        $this->assertSame("\x01first", $this->sidecar());
    }

    public function test_append_fold_and_load_with_the_setting_on(): void
    {
        config(['wgw.collab.epochs' => true]);
        $this->seedDocument("# Log\n", "\x01base");

        foreach (["\x02a", "\x02b", "\x02c"] as $i => $update) {
            $this->withBearer($this->token)
                ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], $update))
                ->assertCreated()
                ->assertJsonPath('seq', $i + 1)
                ->assertJsonPath('etag', '"'.sha1("\x01base").'.e0.'.($i + 1).'"');
        }

        $load = $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->assertOk();
        $frame = self::readLogFrame((string) $load->getContent());
        $this->assertSame('append', $frame['header']['mode']);
        $this->assertSame(["\x02a", "\x02b", "\x02c"], $frame['entries']);
        $this->assertSame(3, $frame['header']['lastSeq']);
        $tag = (string) $load->headers->get('ETag');
        $this->withBearer($this->token)->get($this->url().'&format=yjs_log', ['If-None-Match' => $tag])->assertStatus(304);

        // A fold through seq 2 keeps entry 3 and lastSeq; the next append takes seq 4.
        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 2], "\x01ab"), ['If-Match' => '"'.sha1("\x01base").'"'])
            ->assertOk()
            ->assertJsonPath('lastSeq', 3);
        $frame = self::readLogFrame((string) $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->getContent());
        $this->assertSame("\x01ab", $frame['base']);
        $this->assertSame(["\x02c"], $frame['entries']);
        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], "\x02d"))
            ->assertCreated()
            ->assertJsonPath('seq', 4);
    }

    public function test_compaction_archives_the_old_epoch_and_refuses_stale_peers(): void
    {
        config(['wgw.collab.epochs' => true]);
        $this->seedDocument("# Log\n", "\x01base");
        $this->append("\x02a");
        $this->append("\x02b");

        // An append landing after the compactor read: foldsThrough is stale, 412.
        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => self::EPOCH_1, 'compactFrom' => 'e0', 'foldsThrough' => 1, 'compactedBytes' => 7], "\x01fresh"), ['If-Match' => '"'.sha1("\x01base").'"'])
            ->assertStatus(412);

        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => self::EPOCH_1, 'compactFrom' => 'e0', 'foldsThrough' => 2, 'compactedBytes' => 7], "\x01fresh"), ['If-Match' => '"'.sha1("\x01base").'"'])
            ->assertOk()
            ->assertJsonPath('epoch', self::EPOCH_1)
            ->assertJsonPath('lastSeq', 0);

        $frame = self::readLogFrame((string) $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->getContent());
        $this->assertSame(self::EPOCH_1, $frame['header']['epoch']);
        $this->assertSame('e0', $frame['header']['parent']);
        $this->assertSame(7, $frame['header']['compactedBytes']);
        $this->assertSame("\x01fresh", $frame['base']);
        $this->assertSame([], $frame['entries']);

        $archive = self::readLogFrame((string) $this->withBearer($this->token)->get($this->archiveUrl('e0'))->assertOk()->getContent());
        $this->assertSame("\x01base", $archive['base']);
        $this->assertSame(["\x02a", "\x02b"], $archive['entries']);
        $this->assertSame(2, $archive['header']['lastSeq']);

        // A peer still on e0 learns the new epoch and that its own is archived.
        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], "\x02late"))
            ->assertStatus(409)
            ->assertJsonPath('code', 'epoch_changed')
            ->assertJsonPath('epoch', self::EPOCH_1)
            ->assertJsonPath('archived', true);
        $this->withBearer($this->token)->get($this->archiveUrl('e00000000000000aa'))->assertStatus(410)->assertJsonPath('code', 'epoch_archive_gone');
    }

    public function test_the_per_request_cap_is_checked_before_anything_is_written(): void
    {
        config(['wgw.collab.epochs' => true]);
        $this->seedDocument("# Log\n", "\x01base");

        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], str_repeat("\x07", CollabUpdateLog::MAX_UPDATE_BYTES + 1)))
            ->assertStatus(413)
            ->assertJsonPath('code', 'collab_update_too_large');
        // Bypass attempt: a header that claims a small part but a tail that holds more.
        $json = json_encode(['epoch' => 'e0', 'yjsLen' => 4], JSON_THROW_ON_ERROR);
        $lying = pack('n', strlen($json)).$json.str_repeat("\x07", 300_000);
        $this->withBearer($this->token)->sendLog('POST', $this->updatesUrl(), $lying)->assertStatus(400)->assertJsonPath('code', 'invalid_body');
        // A declared length past the cap is refused before the body is read.
        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], "\x02a"), ['CONTENT_LENGTH' => (string) (40 * 1024 * 1024)])
            ->assertStatus(413);
        $this->assertSame([], $this->logFiles());
    }

    public function test_base_cap_and_log_ceiling(): void
    {
        config(['wgw.collab.epochs' => true]);
        $this->seedDocument("# Log\n", "\x01base");

        $this->withBearer($this->token)
            ->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 0], str_repeat("\x01", 8_388_609)), ['If-Match' => '"'.sha1("\x01base").'"'])
            ->assertStatus(413)
            ->assertJsonPath('code', 'collab_base_too_large');
        $this->assertSame("\x01base", $this->sidecar());

        $chunk = str_repeat("\x05", CollabUpdateLog::MAX_UPDATE_BYTES);
        for ($i = 0; $i < 32; $i++) {
            $this->append($chunk);
        }
        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], "\x05"))
            ->assertStatus(413)
            ->assertJsonPath('code', 'collab_log_full');
    }

    public function test_a_stale_text_match_keeps_the_update_and_skips_the_text(): void
    {
        config(['wgw.collab.epochs' => true]);
        $this->seedDocument("# Log\n", "\x01base");

        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0', 'textMatch' => hash('sha256', "# Log\n")], "\x02a", "# Log A\n"))
            ->assertCreated()
            ->assertJsonPath('textWritten', true)
            ->assertJsonPath('contentTag', hash('sha256', "# Log A\n"));
        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0', 'textMatch' => hash('sha256', "# Log\n")], "\x02b", "# Older\n"))
            ->assertCreated()
            ->assertJsonPath('seq', 2)
            ->assertJsonPath('textWritten', false)
            ->assertJsonPath('contentTag', hash('sha256', "# Log A\n"));
        $this->assertSame("# Log A\n", $this->text());
        $this->assertFalse($this->withBearer($this->token)->get($this->url().'&format=yjs_log')->headers->has('X-Wgw-External-Write'));
    }

    public function test_old_clients_are_refused_on_a_document_with_a_log_in_phase_two(): void
    {
        config(['wgw.collab.epochs' => true]);
        $this->seedDocument("# Log\n", "\x01base");
        // e0 with an empty log: an old client still loads and saves.
        $this->withBearer($this->token)->get($this->url().'&format=yjs')->assertOk();
        $this->append("\x02a");

        $this->withBearer($this->token)->get($this->url().'&format=yjs')->assertStatus(409)->assertJsonPath('code', 'client_outdated');
        $this->withBearer($this->token)
            ->putCollaboration($this->url(), "# Old\n", "\x01old", ['If-Match' => '"'.sha1("\x01base").'"'])
            ->assertStatus(409)
            ->assertJsonPath('error', 'client_outdated');
        $frame = self::readLogFrame((string) $this->withBearer($this->token)->get($this->url().'&format=yjs_log')->getContent());
        $this->assertSame(["\x02a"], $frame['entries']);
        $this->assertSame("\x01base", $frame['base']);
    }

    public function test_two_folds_racing_one_wins(): void
    {
        $this->seedDocument("# Log\n", "\x01base");
        $tag = '"'.sha1("\x01base").'"';

        $this->withBearer($this->token)->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 0], "\x01one"), ['If-Match' => $tag])->assertOk();
        $this->withBearer($this->token)->sendLog('PUT', $this->url(), self::logFrame(['epoch' => 'e0', 'foldsThrough' => 0], "\x01two"), ['If-Match' => $tag])->assertStatus(412);
        $this->assertSame("\x01one", $this->sidecar());
    }

    private function append(string $update): void
    {
        $this->withBearer($this->token)
            ->sendLog('POST', $this->updatesUrl(), self::logFrame(['epoch' => 'e0'], $update))
            ->assertCreated();
    }

    private function seedDocument(string $text, string $sidecar): void
    {
        $this->withBearer($this->token)->putCollaboration($this->url(), $text, $sidecar)->assertOk();
    }

    private function storage(): WgwStorage
    {
        return app(WgwStorage::class);
    }

    private function sidecar(): string
    {
        return (string) $this->storage()->files()->get('users/alice/docs/.log.md.yjs');
    }

    private function text(): string
    {
        return (string) $this->storage()->files()->get('users/alice/docs/log.md');
    }

    /** @return list<string> */
    private function logFiles(): array
    {
        $disk = $this->storage()->data();

        return $disk->directoryExists('collab') ? $disk->allFiles('collab') : [];
    }

    private function url(): string
    {
        return '/api/v1/files/collaboration?path='.rawurlencode(self::ROOM);
    }

    private function updatesUrl(): string
    {
        return '/api/v1/files/collaboration/updates?path='.rawurlencode(self::ROOM);
    }

    private function archiveUrl(string $epoch): string
    {
        return '/api/v1/files/collaboration/archive?path='.rawurlencode(self::ROOM).'&epoch='.$epoch;
    }
}
