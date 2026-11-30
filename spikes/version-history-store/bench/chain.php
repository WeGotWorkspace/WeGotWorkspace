<?php

declare(strict_types=1);

// 500-version chain: php -d memory_limit=128M chain.php <kind> <size> <versions> <keyframe|0=none> <workdir>

require __DIR__ . '/../src/autoload.php';
require __DIR__ . '/gen.php';

use Spike\VersionHistory\VersionStore;

[, $kind, $size, $versions, $k, $dir] = $argv;
$noSort = ($argv[6] ?? '') === 'nosort'; // no sort/paste: no fallback keyframes
$k = (int) $k ?: PHP_INT_MAX;
mt_srand(crc32("$kind$size"));
$tag = "$kind-$size-$k-" . getmypid();
@mkdir($dir, 0o775, true);
$db = "$dir/$tag.sqlite";
$store = new VersionStore(new PDO("sqlite:$db"), "$dir/$tag", keyframeInterval: $k);
[$lines, $sheet] = makeFile($kind, (int) $size);
$mix = array_merge(array_fill(0, 60, 'few'), array_fill(0, 20, 'scattered'), array_fill(0, 10, 'insert'),
    array_fill(0, 5, 'move'), array_fill(0, 3, 'paste'), array_fill(0, 2, 'sort'));
if ($noSort) {
    $mix = array_merge(array_fill(0, 65, 'few'), array_fill(0, 20, 'scattered'), array_fill(0, 10, 'insert'), array_fill(0, 5, 'move'));
}
$writeMs = [];
$fullGz = 0;
memory_reset_peak_usage();
for ($v = 1; $v <= $versions; ++$v) {
    $content = implode("\n", $lines);
    $t = hrtime(true);
    $store->snapshot(1, $content, ['ann'], $v, 'interval');
    $writeMs[] = (hrtime(true) - $t) / 1e6;
    if ($v % 25 === 0 || $v === 1) {
        $fullGz += strlen(gzdeflate($content, 6)) * ($v === 1 ? 1 : 25); // sampled full-copy size
    }
    $lines = editPattern($lines, $mix[mt_rand(0, 99)], $sheet);
}
$writePeak = memory_get_peak_usage();
$rows = $store->list(1);
$stored = array_sum(array_column($rows, 'stored_bytes'));
$deltaRows = array_filter($rows, fn ($r) => $r['format'] === 'delta');
$deltaSizes = array_map('intval', array_column($deltaRows, 'stored_bytes'));
sort($deltaSizes);
sort($writeMs);

$readMs = function (int $seq, bool $verifyAll) use ($store, $dir, $tag, $k, $db): float {
    $s = new VersionStore(new PDO("sqlite:$db"), "$dir/$tag", keyframeInterval: $k, verifyEveryStep: $verifyAll);
    $t = hrtime(true);
    $s->read(1, $seq);

    return round((hrtime(true) - $t) / 1e6, 1);
};
memory_reset_peak_usage();
$oldest = $readMs(1, false);
$oldestVerified = $readMs(1, true);
$readPeak = memory_get_peak_usage();
$head = $readMs((int) $rows[0]['seq'], false);

echo json_encode([
    'kind' => $kind, 'size' => (int) $size, 'versions' => count($rows), 'keyframe' => $k === PHP_INT_MAX ? 'none' : $k, 'mix' => $noSort ? 'no sort/paste' : 'default',
    'file_bytes' => (int) $rows[0]['size'],
    'write_ms_median' => round($writeMs[intdiv(count($writeMs), 2)], 1), 'write_ms_p95' => round($writeMs[(int) (count($writeMs) * 0.95)], 1),
    'write_ms_max' => round(max($writeMs), 1), 'write_peak_mb' => round($writePeak / 1048576, 1),
    'stored_bytes' => $stored, 'full_gz_copies_bytes' => $fullGz,
    'full_rows' => count($rows) - count($deltaRows), 'delta_median' => $deltaSizes[intdiv(count($deltaSizes), 2)] ?? null,
    'delta_p95' => $deltaSizes[(int) (count($deltaSizes) * 0.95)] ?? null,
    'read_oldest_ms' => $oldest, 'read_oldest_verify_each_ms' => $oldestVerified, 'read_head_ms' => $head,
    'read_peak_mb' => round($readPeak / 1048576, 1), 'fallbacks' => $store->stats['diff_fallbacks'],
]), "\n";
exec('rm -rf ' . escapeshellarg("$dir/$tag") . ' ' . escapeshellarg($db));
