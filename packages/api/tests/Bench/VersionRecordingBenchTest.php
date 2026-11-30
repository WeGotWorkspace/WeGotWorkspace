<?php

declare(strict_types=1);

namespace Tests\Bench;

use App\Models\FileVersion;
use Tests\Feature\Versions\VersionHistoryTestCase;

/**
 * Not in a test suite: run through scripts/versions-bench.php (Epic #2399,
 * plan.md Chunk A1). Collab saves of an 8 MiB sheet, each a minute after the
 * last so every save seals and the deferred step diffs the previous version,
 * with recording on and off. Prints one JSON line per mode.
 */
final class VersionRecordingBenchTest extends VersionHistoryTestCase
{
    private const SAVES = 5;

    public function test_collab_saves_of_an_8_mib_sheet(): void
    {
        if (getenv('VERSIONS_BENCH') !== '1') {
            $this->markTestSkipped('Run scripts/versions-bench.php.');
        }
        $sheet = self::sheet(8 * 1024 * 1024 - 4096);
        // phpunit.xml sets 2G and the harness holds its own state: what a
        // request may add on top is capped at 128M, as under PHP-FPM.
        $harness = memory_get_usage();
        ini_set('memory_limit', (string) ($harness + 128 * 1048576));
        $results = [];
        foreach (['off' => false, 'on' => true] as $mode => $record) {
            config(['wgw.versions.record' => $record]);
            $key = 'users/alice/bench-'.$mode.'.ycsv';
            $content = $sheet;
            $times = [];
            $peaks = [];
            for ($save = 0; $save <= self::SAVES; $save++) {
                $this->travel(61)->seconds();
                // Edit a row in the middle and append one, as a sheet edit does.
                $content = substr_replace($content, sprintf('%08d', $save), intdiv(strlen($content), 2), 8);
                $content .= 'row'.$save.",1,2,3\n";
                $before = memory_get_usage();
                memory_reset_peak_usage();
                $started = hrtime(true);
                $this->collabSave($key, $content);
                $ms = (hrtime(true) - $started) / 1e6;
                if ($save > 0) {
                    $times[] = $ms; // the first save creates the file
                    $peaks[] = memory_get_peak_usage() - $before;
                }
            }
            sort($times);
            $results[$mode] = [
                'bytes' => strlen($content),
                'saves' => count($times),
                'median_ms' => round($times[intdiv(count($times), 2)], 1),
                'max_ms' => round(max($times), 1),
                'request_peak_mib' => round(max($peaks) / 1048576, 1),
                'versions' => FileVersion::query()->count(),
                'deltas' => FileVersion::query()->where('kind', FileVersion::KIND_DELTA)->count(),
            ];
        }
        fwrite(STDOUT, json_encode(['request_memory_limit' => '128M', 'harness_mib' => round($harness / 1048576, 1)] + $results, JSON_PRETTY_PRINT)."\n");
        $this->assertGreaterThan(0, $results['on']['deltas'], 'the deferred step stored deltas');
    }

    private static function sheet(int $bytes): string
    {
        mt_srand(7);
        $rows = ["id,name,amount,date,note\n"];
        $size = strlen($rows[0]);
        for ($i = 1; $size < $bytes; $i++) {
            $row = sprintf("%d,item %d,%d.%02d,2026-%02d-%02d,%s\n", $i, $i, mt_rand(0, 9999), mt_rand(0, 99), mt_rand(1, 12), mt_rand(1, 28), substr(md5((string) $i), 0, mt_rand(4, 24)));
            $rows[] = $row;
            $size += strlen($row);
        }

        return implode('', $rows);
    }
}
