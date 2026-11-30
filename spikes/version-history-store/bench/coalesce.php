<?php

declare(strict_types=1);

// Coalescing simulation: versions per day for window / idle combinations. php coalesce.php

require __DIR__ . '/../src/autoload.php';

use Spike\VersionHistory\VersionStore;

/** @return list<array{int, string}> [time, author] saves for one simulated day */
function scenario(string $name): array
{
    mt_srand(crc32($name));
    $saves = [];
    $t = 9 * 3600;
    $end = 17 * 3600;
    $burst = function (array $authors, int $minutes) use (&$t, &$saves) {
        $stop = $t + $minutes * 60;
        while ($t < $stop) {
            $t += mt_rand(2, 3);
            if (mt_rand(0, 9) < 2) { // short thinking pauses inside a burst
                $t += mt_rand(10, 90);
            }
            $saves[] = [$t, $authors[mt_rand(0, count($authors) - 1)]];
        }
    };
    while ($t < $end) {
        switch ($name) {
            case 'solo writer':
                $burst(['ann'], mt_rand(5, 45));
                $t += mt_rand(2, 60) * 60;
                break;
            case 'two co-editing':
                $burst(['ann', 'bram'], mt_rand(10, 40));
                $t += mt_rand(5, 60) * 60;
                break;
            case 'hand-over':
                $burst(['ann'], mt_rand(3, 15));
                $t += mt_rand(1, 4) * 60;
                $burst(['bram'], mt_rand(3, 15));
                $t += mt_rand(10, 60) * 60;
                break;
            case 'sheet, small edits':
                $burst([['ann', 'bram', 'cem'][mt_rand(0, 2)]], 1);
                $t += mt_rand(3, 40) * 60;
                break;
        }
    }

    return $saves;
}

printf("%-20s %7s | %s\n", 'scenario', 'saves', 'versions per day for window/idle (min)');
$combos = [[5, 2], [10, 2], [10, 5], [15, 5], [30, 5], [30, 10]];
printf("%-20s %7s | %s\n", '', '', implode(' ', array_map(fn ($c) => sprintf('%6s', "$c[0]/$c[1]"), $combos)));
foreach (['solo writer', 'two co-editing', 'hand-over', 'sheet, small edits'] as $name) {
    $saves = scenario($name);
    $cells = [];
    foreach ($combos as [$w, $i]) {
        $store = new VersionStore(new PDO('sqlite::memory:'), sys_get_temp_dir() . '/vh-coalesce-' . getmypid(), windowSeconds: $w * 60, idleSeconds: $i * 60, handoverSeconds: 60);
        $live = 'v0';
        foreach ($saves as $n => [$t, $who]) {
            $store->beforeWrite(1, $live, "v$n", $who, $t);
            $live = "v$n";
        }
        $rows = $store->list(1);
        $multi = count(array_filter($rows, fn ($r) => count(json_decode($r['authors'])) > 1));
        $cells[] = sprintf('%6s', count($rows) . ($multi ? "/$multi" : ''));
    }
    printf("%-20s %7d | %s\n", $name, count($saves), implode(' ', $cells));
}
exec('rm -rf ' . escapeshellarg(sys_get_temp_dir() . '/vh-coalesce-' . getmypid()));
echo "(n/m = n versions, m of them with more than one author)\n";
