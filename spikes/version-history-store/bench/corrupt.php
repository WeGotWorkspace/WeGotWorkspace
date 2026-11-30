<?php

declare(strict_types=1);

// Corruption: damage one stored blob, every read through it must throw, never return wrong content.
// php corrupt.php <workdir>

require __DIR__ . '/../src/autoload.php';
require __DIR__ . '/gen.php';

use Spike\VersionHistory\VersionStore;

$dir = $argv[1] . '/corrupt-' . getmypid();
mt_srand(5);
$caught = $wrong = $intact = 0;
for ($trial = 0; $trial < 300; ++$trial) {
    exec('rm -rf ' . escapeshellarg($dir));
    $store = new VersionStore(new PDO('sqlite::memory:'), $dir, keyframeInterval: 10);
    [$lines] = makeFile('md', 20000);
    $truth = [];
    for ($v = 1; $v <= 30; ++$v) {
        $c = implode("\n", $lines);
        $seq = $store->snapshot(1, $c, ['ann'], $v, 'interval');
        if ($seq !== null) {
            $truth[$seq] = $c;
        }
        $lines = editPattern($lines, ['few', 'scattered', 'insert', 'move'][mt_rand(0, 3)], false);
    }
    $files = glob("$dir/1/*.{full,delta}", GLOB_BRACE);
    $victim = $files[mt_rand(0, count($files) - 1)];
    $bytes = file_get_contents($victim);
    $mode = mt_rand(0, 2);
    if ($mode === 0) { // flip one byte
        $p = mt_rand(0, strlen($bytes) - 1);
        $bytes[$p] = chr(ord($bytes[$p]) ^ (1 << mt_rand(0, 7)));
    } elseif ($mode === 1) { // truncate
        $bytes = substr($bytes, 0, mt_rand(0, strlen($bytes) - 1));
    } else { // swap in another version's blob of the same kind
        $other = array_values(array_filter($files, fn ($f) => $f !== $victim && pathinfo($f, PATHINFO_EXTENSION) === pathinfo($victim, PATHINFO_EXTENSION)));
        if ($other === []) {
            continue;
        }
        $bytes = file_get_contents($other[mt_rand(0, count($other) - 1)]);
    }
    file_put_contents($victim, $bytes);
    foreach ($truth as $seq => $content) {
        try {
            $got = @$store->read(1, $seq);
            $got === $content ? ++$intact : ++$wrong;
        } catch (Throwable) {
            ++$caught;
        }
    }
}
exec('rm -rf ' . escapeshellarg($dir));
echo json_encode(['trials' => 300, 'reads_failed_loudly' => $caught, 'reads_correct' => $intact, 'reads_wrong_content' => $wrong]), "\n";
