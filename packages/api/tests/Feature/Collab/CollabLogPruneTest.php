<?php

declare(strict_types=1);

namespace Tests\Feature\Collab;

use App\Models\CollabEpochArchive;
use App\Services\Collab\Log\CollabLogProblem;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Storage\WgwStorage;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\File;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwTestDisks;

/**
 * #2446 chunk A: nightly archive retention. An archive goes only when it is
 * outside the newest 3 of its document and older than 30 days. Blobs no row
 * names are swept once they are a day old.
 */
final class CollabLogPruneTest extends WgwDatabaseTestCase
{
    private const DOC = 'fn-0123456789abcdef0123456789abcdef';

    private string $dataDir = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->dataDir = storage_path('framework/testing/wgw-collab-prune-'.uniqid('', true));
        File::ensureDirectoryExists($this->dataDir.'/files');
        WgwTestDisks::refresh($this->dataDir);
    }

    protected function tearDown(): void
    {
        if ($this->dataDir !== '' && File::isDirectory($this->dataDir)) {
            File::deleteDirectory($this->dataDir);
        }
        parent::tearDown();
    }

    public function test_prune_keeps_the_newest_three_and_anything_younger_than_thirty_days(): void
    {
        $log = app(CollabUpdateLog::class);
        $epochs = ['e0', 'e0000000000000001', 'e0000000000000002', 'e0000000000000003', 'e0000000000000004', 'e0000000000000005', 'e0000000000000006'];
        // Six compactions: four 40 days ago, two 10 days ago.
        foreach (array_slice($epochs, 0, 6) as $i => $from) {
            $this->travelTo(now()->subDays($i < 4 ? 40 : 10)->addMinutes($i));
            $log->append(self::DOC, $from, "\x02".$i, 8);
            $log->compact(self::DOC, $from, $epochs[$i + 1], 1, "\x01base".$i, sha1("\x01base".($i + 1)), 8);
            $this->travelBack();
        }
        $this->assertSame(6, CollabEpochArchive::query()->count());
        $blobs = $this->disk()->allFiles('collab');

        Artisan::call('wgw:collab:prune');

        // The newest three stay (two young, one old); of the three older ones none is protected.
        $this->assertSame(
            ['e0000000000000003', 'e0000000000000004', 'e0000000000000005'],
            CollabEpochArchive::query()->orderBy('epoch')->pluck('epoch')->all(),
        );
        $this->assertCount(count($blobs) - 3, $this->disk()->allFiles('collab'));
        $this->assertNotSame('', $log->archive(self::DOC, 'e0000000000000003'));
        try {
            $log->archive(self::DOC, 'e0000000000000002');
            $this->fail('A pruned archive must be gone.');
        } catch (CollabLogProblem $e) {
            $this->assertSame(410, $e->status);
            $this->assertSame('epoch_archive_gone', $e->problemCode);
        }
    }

    public function test_young_archives_outside_the_newest_three_stay(): void
    {
        $log = app(CollabUpdateLog::class);
        $epochs = ['e0', 'e0000000000000001', 'e0000000000000002', 'e0000000000000003', 'e0000000000000004', 'e0000000000000005'];
        foreach (array_slice($epochs, 0, 5) as $i => $from) {
            $log->append(self::DOC, $from, "\x02".$i, 8);
            $log->compact(self::DOC, $from, $epochs[$i + 1], 1, "\x01base".$i, sha1('b'.$i), 8);
        }

        Artisan::call('wgw:collab:prune');

        $this->assertSame(5, CollabEpochArchive::query()->count());
    }

    public function test_orphan_blobs_are_swept_after_a_day(): void
    {
        $log = app(CollabUpdateLog::class);
        $log->append(self::DOC, 'e0', "\x02kept", 8);
        $this->disk()->put('collab/'.self::DOC.'/log/e0/9-old.u', 'orphan');
        $this->disk()->put('collab/'.self::DOC.'/log/e0/10-new.u', 'in flight');
        touch($this->disk()->path('collab/'.self::DOC.'/log/e0/9-old.u'), now()->subDays(2)->getTimestamp());

        Artisan::call('wgw:collab:prune');

        $files = $this->disk()->allFiles('collab');
        $this->assertNotContains('collab/'.self::DOC.'/log/e0/9-old.u', $files);
        $this->assertContains('collab/'.self::DOC.'/log/e0/10-new.u', $files);
        $this->assertCount(2, $files);
    }

    public function test_prune_is_scheduled_daily(): void
    {
        Artisan::call('list');
        $events = app(Schedule::class)->events();
        $prune = array_values(array_filter($events, fn ($event): bool => str_contains((string) $event->command, 'wgw:collab:prune')));

        $this->assertCount(1, $prune);
        $this->assertSame('0 0 * * *', $prune[0]->expression);
    }

    private function disk(): Filesystem
    {
        return app(WgwStorage::class)->data();
    }
}
