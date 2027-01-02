#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * API done gate with labeled steps and a final summary.
 *
 * Usage:
 *   php scripts/done-gate.php           # ratchet + guard + phpstan + architecture + PHPUnit
 *   php scripts/done-gate.php --contract
 *   php scripts/done-gate.php --full      # + MySQL test driver
 *   php scripts/done-gate.php --verbose     # testdox on full suite
 */
$apiRoot = dirname(__DIR__);
$phpunit = $apiRoot.'/vendor/bin/phpunit';
$config = $apiRoot.'/phpunit.xml';

$cliArguments = $_SERVER['argv'] ?? [];
if (! is_array($cliArguments)) {
    $cliArguments = [];
}

$contractOnly = in_array('--contract', $cliArguments, true);
$full = in_array('--full', $cliArguments, true);
$verbose = in_array('--verbose', $cliArguments, true) || getenv('DONE_GATE_VERBOSE') === '1';

/*
 * Optional CI sharding: DONE_GATE_SHARD=I/N runs only shard I's slice of the
 * unit/feature/storage test files (round-robin by sorted path). Shard 1 also
 * runs the file-size ratchet, greenfield-guard, PHPStan (level 8, committed
 * baseline), and the Architecture suite; later shards run tests only.
 * Unset (local default) keeps the full gate behaviour below.
 */
require_once __DIR__.'/phpunit-shard.php';
require_once __DIR__.'/phpunit-parallel.php';

$shardSpec = getenv('DONE_GATE_SHARD');
$shardIndex = 1;
$shardTotal = 1;
$isSharded = false;
if ($shardSpec !== false && trim($shardSpec) !== '') {
    [$shardIndex, $shardTotal] = wgw_parse_shard($shardSpec);
    $isSharded = $shardTotal > 1;
}
$runContractSteps = ! $isSharded || $shardIndex === 1;

if (! is_file($phpunit)) {
    fwrite(STDERR, "done-gate: vendor/bin/phpunit missing — run: composer install\n");
    exit(127);
}

/** @var list<array{label: string, ok: bool, detail?: string}> */
$results = [];

function done_gate_step(string $label): void
{
    fwrite(STDOUT, "\n".str_repeat('─', 72)."\n");
    fwrite(STDOUT, $label."\n");
    fwrite(STDOUT, str_repeat('─', 72)."\n");
}

/**
 * @param  list<string>  $command
 */
function done_gate_run(array $command, ?string $envPrefix = null): int
{
    $line = implode(' ', array_map(static fn (string $part): string => escapeshellarg($part), $command));
    if ($envPrefix !== null && $envPrefix !== '') {
        $line = $envPrefix.' '.$line;
    }
    fwrite(STDOUT, "→ {$line}\n\n");
    passthru($line, $exitCode);

    return (int) $exitCode;
}

/**
 * @return list<string>
 */
function done_gate_phpunit_base(string $phpunit, string $config): array
{
    return [
        $phpunit,
        '-c',
        $config,
        '--display-deprecations',
        '--display-phpunit-deprecations',
    ];
}

/**
 * Runs $files with ParaTest in $processes processes, then the files that need
 * the one IMAP test server in a single PHPUnit process. Both parts always run,
 * so one round shows every failure.
 *
 * @param  list<string>  $files
 */
function done_gate_run_parallel(string $apiRoot, string $phpunit, string $config, array $files, int $processes, bool $verbose): int
{
    $paratest = $apiRoot.'/vendor/bin/paratest';
    if (! is_file($paratest)) {
        fwrite(STDERR, "done-gate: vendor/bin/paratest missing — run: composer install (or DONE_GATE_PROCESSES=1)\n");

        return 127;
    }

    [$parallelFiles, $oneProcessFiles] = wgw_split_files_for_parallel($files);
    $code = 0;

    if ($parallelFiles !== []) {
        $filesConfig = $apiRoot.'/.phpunit.done-gate.'.getmypid().'.xml';
        register_shutdown_function(static function () use ($filesConfig): void {
            @unlink($filesConfig);
        });
        wgw_write_files_config($config, $parallelFiles, $filesConfig);

        $command = [$paratest, '-c', $filesConfig, '--processes', (string) $processes, '--display-deprecations'];
        if ($verbose) {
            $command[] = '--testdox';
        }
        $code = done_gate_run($command);
    }

    if ($oneProcessFiles !== []) {
        fwrite(STDOUT, "\n".count($oneProcessFiles)." files share the IMAP test server: one process\n");
        $command = done_gate_phpunit_base($phpunit, $config);
        if ($verbose) {
            $command[] = '--testdox';
        }
        $oneProcessCode = done_gate_run(array_merge($command, $oneProcessFiles));
        $code = $code !== 0 ? $code : $oneProcessCode;
    }

    return $code;
}

/**
 * @param  list<array{label: string, ok: bool, detail?: string}>  $results
 */
function done_gate_summary(array $results, bool $passed): void
{
    fwrite(STDOUT, "\n".str_repeat('═', 72)."\n");
    fwrite(STDOUT, $passed ? "DONE GATE: PASSED\n" : "DONE GATE: FAILED\n");
    fwrite(STDOUT, str_repeat('═', 72)."\n");

    foreach ($results as $row) {
        $mark = $row['ok'] ? '✓' : '✗';
        $detail = isset($row['detail']) ? " — {$row['detail']}" : '';
        fwrite(STDOUT, "  {$mark} {$row['label']}{$detail}\n");
    }

    if ($passed) {
        fwrite(STDOUT, "\nNotes:\n");
        fwrite(STDOUT, "  • \"OK, but there were issues!\" from PHPUnit means deprecations, not test failures.\n");
        fwrite(STDOUT, "  • D in progress output = a test triggered a deprecation (details printed above).\n");
        fwrite(STDOUT, "  • Docs: packages/api/docs/api-done-gate.md\n");
    }

    fwrite(STDOUT, "\n");
}

$step = 1;
if ($contractOnly) {
    $totalSteps = 4;
} elseif ($full) {
    $totalSteps = $runContractSteps ? 6 : 2;
} elseif (! $runContractSteps) {
    $totalSteps = 1;
} else {
    $totalSteps = 5;
}

if ($runContractSteps) {
    done_gate_step("Step {$step}/{$totalSteps}: file-size ratchet");
    $ratchetScript = dirname($apiRoot, 2).'/tools/file-size-ratchet.mjs';
    $ratchetCode = done_gate_run(['node', $ratchetScript, 'check', 'packages/api/app']);
    $results[] = ['label' => 'file-size ratchet', 'ok' => $ratchetCode === 0];
    $step++;

    if ($ratchetCode !== 0) {
        done_gate_summary($results, false);
        exit($ratchetCode);
    }

    done_gate_step("Step {$step}/{$totalSteps}: greenfield-guard");
    $guardCode = done_gate_run(['php', $apiRoot.'/scripts/greenfield-guard.php']);
    $results[] = ['label' => 'greenfield-guard', 'ok' => $guardCode === 0];
    $step++;

    if ($guardCode !== 0) {
        done_gate_summary($results, false);
        exit($guardCode);
    }

    done_gate_step("Step {$step}/{$totalSteps}: PHPStan (level 8, shrink-only baseline)");
    $shrinkCode = done_gate_run(['php', $apiRoot.'/scripts/phpstan-baseline-shrink.php']);
    if ($shrinkCode !== 0) {
        $results[] = ['label' => 'phpstan baseline', 'ok' => false, 'detail' => 'count must not rise'];
        done_gate_summary($results, false);
        exit($shrinkCode);
    }

    $phpstan = $apiRoot.'/vendor/bin/phpstan';
    if (! is_file($phpstan)) {
        fwrite(STDERR, "done-gate: vendor/bin/phpstan missing — run: composer install\n");
        $results[] = ['label' => 'phpstan', 'ok' => false, 'detail' => 'level 8 + baseline'];
        done_gate_summary($results, false);
        exit(127);
    }
    $phpstanCode = done_gate_run(['composer', '--working-dir', $apiRoot, 'phpstan']);
    $results[] = [
        'label' => 'phpstan',
        'ok' => $phpstanCode === 0,
        'detail' => 'level 8 + baseline',
    ];
    $step++;

    if ($phpstanCode !== 0) {
        done_gate_summary($results, false);
        exit($phpstanCode);
    }

    done_gate_step("Step {$step}/{$totalSteps}: architecture (OpenAPI ↔ routes, role matrix, guards)");
    $archCode = done_gate_run([
        ...done_gate_phpunit_base($phpunit, $config),
        '--testsuite',
        'Architecture',
        '--testdox',
    ]);
    $results[] = [
        'label' => 'architecture',
        'ok' => $archCode === 0,
        'detail' => 'contract + role matrix',
    ];
    $step++;

    if ($archCode !== 0) {
        done_gate_summary($results, false);
        exit($archCode);
    }
}

if ($contractOnly) {
    done_gate_summary($results, true);
    exit(0);
}

$phpunitLabel = $isSharded
    ? "PHPUnit (unit + feature + storage — shard {$shardIndex}/{$shardTotal})"
    : 'PHPUnit (unit + feature + storage)';
done_gate_step("Step {$step}/{$totalSteps}: {$phpunitLabel}");

$suiteFiles = wgw_resolve_testsuite_files($config, ['Architecture']);
if ($isSharded) {
    $suiteFiles = wgw_partition_files($suiteFiles, $shardIndex, $shardTotal);

    if ($suiteFiles === []) {
        fwrite(STDERR, "done-gate: shard {$shardIndex}/{$shardTotal} resolved to 0 test files\n");
        exit(1);
    }
}
$scope = $isSharded
    ? sprintf('unit + feature + storage shard %d/%d (%d files', $shardIndex, $shardTotal, count($suiteFiles))
    : sprintf('unit + feature + storage (%d files', count($suiteFiles));

$processes = wgw_test_processes();
if ($processes === 1) {
    $testCommand = done_gate_phpunit_base($phpunit, $config);
    if ($verbose) {
        $testCommand[] = '--testdox';
    }
    $testCode = done_gate_run(array_merge($testCommand, $suiteFiles));
    $testDetail = $scope.', one process)';
} else {
    $testCode = done_gate_run_parallel($apiRoot, $phpunit, $config, $suiteFiles, $processes, $verbose);
    $testDetail = $scope.", {$processes} processes)";
}

$results[] = [
    'label' => 'phpunit (full)',
    'ok' => $testCode === 0,
    'detail' => $testDetail,
];
$step++;

if ($testCode !== 0) {
    done_gate_summary($results, false);
    exit($testCode);
}

if ($full) {
    done_gate_step("Step {$step}/{$totalSteps}: PHPUnit (MySQL driver — WGW_TEST_DRIVER=mysql)");
    $mysqlCode = done_gate_run(
        done_gate_phpunit_base($phpunit, $config),
        'WGW_TEST_DRIVER=mysql',
    );
    $results[] = [
        'label' => 'phpunit (mysql)',
        'ok' => $mysqlCode === 0,
    ];

    if ($mysqlCode !== 0) {
        done_gate_summary($results, false);
        exit($mysqlCode);
    }
}

done_gate_summary($results, true);
exit(0);
