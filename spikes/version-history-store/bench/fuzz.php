<?php

declare(strict_types=1);

// Fuzz: random edit sequences through the store, then rebuild every version and compare by sha256.
// php fuzz.php <runs> <seed> <workdir>

require __DIR__ . '/../src/autoload.php';

use Spike\VersionHistory\{LineDiff, VersionStore};

[, $runs, $seed, $dir] = $argv + [null, 2000, 1, sys_get_temp_dir() . '/vh-fuzz'];
mt_srand((int) $seed);
@mkdir($dir, 0o775, true);
$dbFile = "$dir/fuzz-$seed.sqlite";
@unlink($dbFile);
exec('rm -rf ' . escapeshellarg("$dir/blobs-$seed"));

$alphabets = [['a', 'b', 'c'], ['', 'x', 'y', '  ', "\r"], ['één', '🙂', 'naïve', 'a,b,"c"', '0', '00', '1e3', '-1'], null];
function line(?array $alpha): string
{
    return $alpha === null ? substr(md5((string) mt_rand()), 0, mt_rand(0, 8)) : $alpha[mt_rand(0, count($alpha) - 1)];
}

function mutate(array $l, ?array $alpha): array
{
    $n = count($l);
    switch (mt_rand(0, 11)) {
        case 0: case 1: case 2: // replace lines
            for ($k = mt_rand(1, 4); $k > 0 && $n > 0; --$k) {
                $l[mt_rand(0, $n - 1)] = line($alpha);
            }
            break;
        case 3: case 4: // insert run
            array_splice($l, mt_rand(0, $n), 0, array_map(fn () => line($alpha), range(1, mt_rand(1, 8))));
            break;
        case 5: // delete run
            if ($n > 0) {
                array_splice($l, mt_rand(0, $n - 1), mt_rand(1, 8));
            }
            break;
        case 6: // move block
            if ($n > 2) {
                $b = array_splice($l, mt_rand(0, $n - 1), mt_rand(1, max(1, intdiv($n, 3))));
                array_splice($l, mt_rand(0, count($l)), 0, $b);
            }
            break;
        case 7: sort($l); break;
        case 8: $l = array_reverse($l); break;
        case 9: // duplicate block
            if ($n > 0) {
                $s = mt_rand(0, $n - 1);
                array_splice($l, mt_rand(0, $n), 0, array_slice($l, $s, mt_rand(1, 10)));
            }
            break;
        case 10: // clear or rewrite everything
            $l = mt_rand(0, 1) ? [''] : array_map(fn () => line($alpha), range(1, mt_rand(1, 40)));
            break;
        case 11: // edit inside a line (char level)
            if ($n > 0) {
                $i = mt_rand(0, $n - 1);
                $l[$i] .= line($alpha);
            }
            break;
    }

    return $l === [] ? [''] : array_values($l);
}

$t0 = microtime(true);
$versions = 0;
$fails = 0;
$stats = ['diffs' => 0, 'diff_fallbacks' => 0, 'snapshots' => 0, 'skipped' => 0];
for ($run = 1; $run <= $runs; ++$run) {
    $alpha = $alphabets[mt_rand(0, count($alphabets) - 1)];
    $store = new VersionStore(new PDO("sqlite:$dbFile"), "$dir/blobs-$seed",
        keyframeInterval: mt_rand(2, 12), windowSeconds: 600, idleSeconds: 300, handoverSeconds: 60,
        maxEdits: mt_rand(0, 3) === 0 ? mt_rand(1, 20) : 4000, verifyEveryStep: true);
    $lines = array_map(fn () => line($alpha), range(1, mt_rand(0, 3) === 0 ? 1 : mt_rand(1, 300)));
    $sep = mt_rand(0, 3) === 0 ? "\r\n" : "\n"; // CRLF files keep \r at line ends
    $live = implode($sep, $lines);
    $expected = []; // seq => sha
    $useWritePath = mt_rand(0, 1) === 1;
    $now = 1_000_000;
    for ($step = mt_rand(1, 60); $step > 0; --$step) {
        $lines = mutate($lines, $alpha);
        $next = implode($sep, $lines);
        // diff-level check on every step, both directions
        $a = explode("\n", $live);
        $b = explode("\n", $next);
        $h = LineDiff::diff($a, $b, 100000, 10.0);
        if (implode("\n", LineDiff::apply($a, $h)) !== $next) {
            ++$fails;
            fwrite(STDERR, "diff mismatch run $run\n");
        }
        if ($useWritePath) {
            $now += [1, 2, 3, 30, 90, 400, 700][mt_rand(0, 6)];
            $reason = mt_rand(0, 15) === 0 ? 'overwrite' : (mt_rand(0, 25) === 0 ? 'restore' : 'save');
            $seq = $store->beforeWrite($run, $live, $next, ['ann', 'bram', 'cem'][mt_rand(0, 2)], $now, $reason);
        } else {
            $seq = $store->snapshot($run, $live, ['ann'], $now, 'save');
        }
        if ($seq !== null) {
            $expected[$seq] = hash('sha256', $live);
        }
        $live = $next;
    }
    foreach ($store->list($run) as $row) {
        $seq = (int) $row['seq'];
        $content = $store->read($run, $seq);
        if (!isset($expected[$seq]) || hash('sha256', $content) !== $expected[$seq] || $row['sha256'] !== $expected[$seq]) {
            ++$fails;
            fwrite(STDERR, "version mismatch run $run seq $seq\n");
        }
        ++$versions;
    }
    if (count($store->list($run)) !== count($expected)) {
        ++$fails;
        fwrite(STDERR, "count mismatch run $run\n");
    }
    foreach ($store->stats as $k => $v) {
        $stats[$k] += $v;
    }
}
echo json_encode(['seed' => (int) $seed, 'runs' => (int) $runs, 'versions_checked' => $versions, 'fails' => $fails,
    'seconds' => round(microtime(true) - $t0, 1)] + $stats), "\n";
exec('rm -rf ' . escapeshellarg("$dir/blobs-$seed") . ' ' . escapeshellarg($dbFile));
exit($fails > 0 ? 1 : 0);
