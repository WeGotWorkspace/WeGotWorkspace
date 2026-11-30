<?php

declare(strict_types=1);

// One diff measurement in a fresh process: php -d memory_limit=128M case.php <engine> <kind> <size> <pattern> [cap]
// Prints one JSON line. Peak memory includes both file versions held in memory, as on the server.

require __DIR__ . '/../src/LineDiff.php';
require __DIR__ . '/../src/DeltaCodec.php';
require __DIR__ . '/gen.php';

use Spike\VersionHistory\{DeltaCodec, LineDiff};

[, $engine, $kind, $size, $pattern] = $argv;
$cap = (int) ($argv[5] ?? 4000);
set_time_limit(30);
mt_srand(crc32("$kind$size$pattern"));
[$old, $sheet] = makeFile($kind, (int) $size);
$new = editPattern($old, $pattern, $sheet);
$oldText = implode("\n", $old);
$newText = implode("\n", $new);
unset($old, $new);
$fullGz = strlen(gzdeflate($oldText, 6));
$result = ['engine' => $engine, 'kind' => $kind, 'size' => (int) $size, 'pattern' => $pattern, 'bytes' => strlen($oldText), 'full_gz' => $fullGz];

register_shutdown_function(function () use (&$result) {
    $e = error_get_last();
    if ($e !== null && ($e['type'] & (E_ERROR | E_CORE_ERROR)) !== 0) {
        $result['status'] = str_contains($e['message'], 'memory') ? 'OOM' : (str_contains($e['message'], 'time') ? 'TIMEOUT' : 'ERROR');
        $result['peak_mb'] = round(memory_get_peak_usage() / 1048576, 1);
        echo json_encode($result), "\n";
    }
});

$base = memory_get_usage();
memory_reset_peak_usage();
$t = hrtime(true);
// Reverse delta as the store computes it: from the newer text back to the older one.
$a = explode("\n", $newText);
$b = explode("\n", $oldText);
switch ($engine) {
    case 'ours':
        $hunks = LineDiff::diff($a, $b, $cap, 2.0);
        $ms = (hrtime(true) - $t) / 1e6;
        if ($hunks === null) {
            $result += ['status' => 'fallback', 'ms' => round($ms, 1)];
            break;
        }
        $blob = DeltaCodec::encode($hunks);
        $ok = hash('sha256', DeltaCodec::apply($newText, $blob)) === hash('sha256', $oldText);
        $result += ['status' => $ok ? 'ok' : 'MISMATCH', 'ms' => round($ms, 1), 'edits' => LineDiff::editCount($hunks), 'delta' => strlen($blob)];
        break;
    case 'ergebnis':
        require_once $argv[6] . '/autoload.php';
        $d = (new Ergebnis\Differ\MyersDiffer())->diff(Ergebnis\Differ\From::create(Ergebnis\Differ\Label::fromString('a'), Ergebnis\Differ\Text::fromString($newText)), Ergebnis\Differ\To::create(Ergebnis\Differ\Label::fromString('b'), Ergebnis\Differ\Text::fromString($oldText)));
        $result += ['status' => 'ok', 'ms' => round((hrtime(true) - $t) / 1e6, 1)];
        break;
    case 'phpforge':
        require_once $argv[6] . '/autoload.php';
        $d = (new PHPForge\Diff\LineDiffer())->diff($newText, $oldText);
        $result += ['status' => 'ok', 'ms' => round((hrtime(true) - $t) / 1e6, 1)];
        break;
    case 'dmp':
        require_once $argv[6] . '/autoload.php';
        $dmp = new DiffMatchPatch\DiffMatchPatch();
        $dmp->Diff_Timeout = 25;
        $d = $dmp->diff_main($newText, $oldText, true); // line-mode pre-pass for long texts
        $result += ['status' => 'ok', 'ms' => round((hrtime(true) - $t) / 1e6, 1)];
        break;
}
$result['peak_mb'] = round(memory_get_peak_usage() / 1048576, 1);
$result['diff_peak_mb'] = round((memory_get_peak_usage() - $base) / 1048576, 1);
echo json_encode($result), "\n";
