<?php

declare(strict_types=1);

/*
 * Version history benchmark (Epic #2399, plan.md Chunk A1): request time of a
 * collab save of an 8 MiB sheet with recording on and off, under
 * memory_limit=128M. The deferred step (seal copy, diff) runs at terminate,
 * inside the measured request, as it does under PHP's built-in server.
 *
 *   php scripts/versions-bench.php
 */

$root = dirname(__DIR__);
$command = [
    PHP_BINARY,
    '-d', 'memory_limit=128M',
    $root.'/vendor/bin/phpunit',
    '--no-coverage',
    '--do-not-cache-result',
    $root.'/tests/Bench/VersionRecordingBenchTest.php',
];
$process = proc_open($command, [STDIN, STDOUT, STDERR], $pipes, $root, [...getenv(), 'VERSIONS_BENCH' => '1']);
if (! is_resource($process)) {
    fwrite(STDERR, "Could not start phpunit.\n");
    exit(1);
}
exit(proc_close($process));
