<?php

declare(strict_types=1);

// Renders bench/results/*.jsonl as Markdown tables for the report. php tables.php

$r = fn (string $f) => array_values(array_filter(array_map(fn ($l) => json_decode($l, true), @file(__DIR__ . "/results/$f") ?: [])));
$label = fn (array $x) => $x['kind'] === 'md' ? 'Markdown ' . ($x['bytes'] >= 1e6 ? round($x['bytes'] / 1e6, 1) . ' MB' : round($x['bytes'] / 1e3) . ' KB') : '.ycsv ' . number_format($x['size'] / 1000, 0) . 'k rows (' . round($x['bytes'] / 1e6, 1) . ' MB)';
$kb = fn ($b) => $b === null ? '—' : ($b >= 1e6 ? round($b / 1048576, 1) . ' MB' : ($b >= 1024 ? round($b / 1024, 1) . ' KB' : $b . ' B'));

echo "### Diff per edit pattern (our LineDiff, cap 4000, budget 2 s)\n\n";
echo "Time is the diff only; peak is the whole process (both versions in memory). Delta is the deflated reverse delta; full gz is one deflated full copy.\n\n";
$all = [...$r('matrix.jsonl'), ...array_filter($r('libs.jsonl'), fn ($x) => $x['size'] === 95000)];
$all = array_filter($all, fn ($x) => $x['engine'] === 'ours');
usort($all, fn ($a, $b) => [$a['kind'], $a['bytes']] <=> [$b['kind'], $b['bytes']]);
$by = [];
foreach ($all as $x) {
    $key = $x['kind'] . $x['size'];
    $names[$key] ??= $label($x);
    $by[$key][$x['pattern']][$x['mem']] = $x;
}
echo "| File | Pattern | Diff time | Edits | Delta | Full gz | Peak (256M) | 128M |\n|---|---|--:|--:|--:|--:|--:|---|\n";
foreach ($by as $key => $patterns) {
    $file = $names[$key];
    foreach (['few', 'scattered', 'insert', 'move', 'sort', 'paste'] as $p) {
        $a = $patterns[$p]['256M'] ?? null;
        $b = $patterns[$p]['128M'] ?? null;
        if ($a === null) {
            continue;
        }
        $st = $a['status'] === 'fallback' ? 'keyframe (over cap)' : ($a['edits'] ?? '');
        printf("| %s | %s | %s ms | %s | %s | %s | %s MB | %s |\n", $file, $p, $a['ms'] ?? '—', $st, $kb($a['delta'] ?? null), $kb($a['full_gz']), $a['peak_mb'], $b === null ? '—' : ($b['status'] === 'OOM' ? '**OOM**' : 'ok (' . $b['peak_mb'] . ' MB)'));
    }
}

echo "\n### Libraries (256M, 30 s limit)\n\n| File | Pattern | ours | ergebnis/differ 1.1 | php-forge/diff 0.1 | diff-match-patch 1.1 |\n|---|---|--:|--:|--:|--:|\n";
$lib = [];
foreach ($r('libs.jsonl') as $x) {
    if ($x['size'] !== 95000) {
        $lib[$label($x) . ' | ' . $x['pattern']][$x['engine']] = $x;
    }
}
foreach ($lib as $k => $e) {
    $cell = fn ($x) => $x === null ? '—' : match ($x['status']) {
        'ok' => $x['ms'] . ' ms / ' . $x['peak_mb'] . ' MB',
        'fallback' => 'keyframe after ' . $x['ms'] . ' ms',
        default => '**' . $x['status'] . '**',
    };
    printf("| %s | %s | %s | %s | %s |\n", $k, $cell($e['ours'] ?? null), $cell($e['ergebnis'] ?? null), $cell($e['phpforge'] ?? null), $cell($e['dmp'] ?? null));
}

echo "\n### 500-version chains (memory_limit 128M; edit mix 60% few, 20% scattered, 10% insert, 5% move, 3% paste, 2% sort)\n\n";
echo "| File (final size) | Mix | Keyframe every | Full rows | Stored total | 500 full gz copies | Ratio | Delta median / p95 | Write median / p95 / max | Read oldest | Read oldest, verify each step | Peak write / read |\n|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|\n";
foreach ($r('chains.jsonl') as $x) {
    printf("| %s %s (%s) | %s | %s | %s | %s | %s | %s× | %s / %s | %s / %s / %s ms | %s ms | %s ms | %s / %s MB |\n",
        $x['kind'] === 'md' ? 'Markdown' : '.ycsv', $x['kind'] === 'md' ? $kb($x['size']) : number_format($x['size'] / 1000) . 'k rows', $kb($x['file_bytes']),
        $x['mix'] ?? 'default', $x['keyframe'], $x['full_rows'], $kb($x['stored_bytes']), $kb($x['full_gz_copies_bytes']), round($x['full_gz_copies_bytes'] / $x['stored_bytes'], 1),
        $kb($x['delta_median']), $kb($x['delta_p95']), $x['write_ms_median'], $x['write_ms_p95'], $x['write_ms_max'],
        $x['read_oldest_ms'], $x['read_oldest_verify_each_ms'], $x['write_peak_mb'], $x['read_peak_mb']);
}
