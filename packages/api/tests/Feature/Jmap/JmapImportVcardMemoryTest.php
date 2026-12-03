<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Card;
use App\Models\ImportJob;
use App\Services\Import\ImportJobService;
use App\Services\Jmap\Blobs\JmapBlobService;
use Tests\Support\ContactsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Memory of the import queue (#2388): the index request and every step stay
 * flat as the file grows, so a 20,000-card file imports on a host with a
 * 128 MB memory_limit. Measured per call with the peak counter reset.
 */
final class JmapImportVcardMemoryTest extends WgwDatabaseTestCase
{
    use ContactsTestFixtures;

    private const CARDS = 20_000;

    /** Far below what holding the file or its parsed cards would need. */
    private const PEAK_GROWTH_LIMIT = 24 * 1024 * 1024;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpContactsFixtures();
        config(['wgw.jmap.maintenance_share' => 0]);
    }

    private function bigFile(int $cards): string
    {
        $note = str_repeat('Lorem ipsum dolor sit amet. ', 4);
        $parts = [];
        for ($i = 1; $i <= $cards; $i++) {
            $parts[] = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Person {$i}\r\nN:{$i};Person;;;\r\nUID:urn:uuid:".sprintf('%08x-0000-4000-8000-%012x', $i, $i)."\r\nEMAIL:p{$i}@example.com\r\nTEL:+31 6 ".sprintf('%08d', $i)."\r\nNOTE:{$note}\r\nEND:VCARD\r\n";
        }

        return implode('', $parts);
    }

    public function test_index_and_steps_stay_flat_on_a_20000_card_file(): void
    {
        $file = $this->bigFile(self::CARDS);
        $blobId = app(JmapBlobService::class)->store('bob', 'text/vcard', $file)['blobId'];
        $size = strlen($file);
        unset($file);
        $jobs = app(ImportJobService::class);

        gc_collect_cycles();
        $base = memory_get_usage();
        memory_reset_peak_usage();
        $job = $jobs->create('bob', 'vcard', $blobId, 'default');
        $indexGrowth = memory_get_peak_usage() - $base;

        $this->assertSame(self::CARDS, $job['itemCount'], 'every card is indexed');
        $this->assertLessThan(self::PEAK_GROWTH_LIMIT, $indexGrowth, "indexing a {$size}-byte file grew the peak by {$indexGrowth} bytes");

        gc_collect_cycles();
        $base = memory_get_usage();
        memory_reset_peak_usage();
        config(['wgw.jmap.step_max_seconds' => 2]);
        $answer = $jobs->step('bob', $job['id']);
        $stepGrowth = memory_get_peak_usage() - $base;

        $this->assertGreaterThan(0, $answer['stepped']);
        $this->assertLessThan(self::PEAK_GROWTH_LIMIT, $stepGrowth, "a step grew the peak by {$stepGrowth} bytes");
        $this->assertSame($answer['stepped'], Card::query()->count());
    }

    public function test_the_whole_file_imports_across_steps(): void
    {
        $cards = (int) (getenv('WGW_IMPORT_FULL_CARDS') ?: 2_000);
        $blobId = app(JmapBlobService::class)->store('bob', 'text/vcard', $this->bigFile($cards))['blobId'];
        $jobs = app(ImportJobService::class);
        $job = $jobs->create('bob', 'vcard', $blobId, 'default');
        config(['wgw.jmap.step_max_seconds' => 5]);

        $steps = 0;
        do {
            gc_collect_cycles();
            $base = memory_get_usage();
            memory_reset_peak_usage();
            $answer = $jobs->step('bob', $job['id']);
            $this->assertLessThan(self::PEAK_GROWTH_LIMIT, memory_get_peak_usage() - $base);
            $steps++;
        } while ($answer['status'] !== 'done' && $steps < 500);

        $this->assertSame($cards, $answer['counts']['created']);
        $this->assertSame(0, $answer['counts']['failed']);
        $this->assertSame($cards, Card::query()->count());
        $this->assertSame('done', ImportJob::query()->first()?->status);
    }
}
