#!/usr/bin/env php
<?php

declare(strict_types=1);

/**
 * Contract coverage (#3083): which OpenAPI operations the feature tests call.
 *
 * Usage:
 *   WGW_CONTRACT_RECORD=/tmp/rec vendor/bin/phpunit      # record calls (whole suite, Architecture included)
 *   php scripts/contract-coverage.php /tmp/rec            # report
 *   php scripts/contract-coverage.php /tmp/rec --json     # machine-readable
 *   php scripts/contract-coverage.php /tmp/rec --check    # CI ratchet
 *   php scripts/contract-coverage.php /tmp/rec --write-baseline
 *
 * --check fails when an operation has no successful call and is not in the baseline's
 * `uncovered` list, and when a baseline entry is stale: an `uncovered` operation
 * that now has a successful call, or a `mismatches` key that was called and matched
 * every time. So the baseline only shrinks. The recording must come from the
 * whole suite (CI: all api-coverage shards).
 *
 * An operation counts as covered when a test calls it and gets its success
 * answer: a 2xx, or a 3xx for an operation that answers with a redirect (the
 * OIDC callback). One that only ever answers 4xx/5xx in the tests is "errors
 * only".
 */

require dirname(__DIR__).'/vendor/autoload.php';

use App\Services\Api\OpenApiSpecSource;

$args = array_slice($argv ?? [], 1);
$json = in_array('--json', $args, true);
$check = in_array('--check', $args, true);
$writeBaseline = in_array('--write-baseline', $args, true);
$baselinePath = dirname(__DIR__).'/tests/Support/Contract/contract-baseline.json';
$dir = array_values(array_filter($args, static fn (string $a): bool => ! str_starts_with($a, '--')))[0] ?? '';
if ($dir === '' || ! is_dir($dir)) {
    fwrite(STDERR, "usage: php scripts/contract-coverage.php <record dir> [--json | --check | --write-baseline]\n");
    exit(2);
}

$spec = (new OpenApiSpecSource(dirname(__DIR__).'/openapi'))->load();
$operations = [];
foreach ($spec['paths'] ?? [] as $path => $item) {
    foreach (['get', 'put', 'post', 'patch', 'delete'] as $method) {
        if (isset($item[$method])) {
            $operations[strtoupper($method).' '.$path] = ['success' => 0, 'other' => 0, 'statuses' => []];
        }
    }
}

$unknown = [];
/** @var array<string, array{calls: int, mismatch: string|null}> $calls */
$calls = [];
$files = glob(rtrim($dir, '/').'/calls-*.jsonl') ?: [];
if ($files === []) {
    fwrite(STDERR, "contract-coverage: no recordings in {$dir}\n");
    exit(2);
}
foreach ($files as $file) {
    foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
        $call = json_decode($line, true);
        if (! is_array($call)) {
            continue;
        }
        $key = $call['method'].' '.$call['path'];
        $status = (int) $call['status'];
        if (! isset($operations[$key])) {
            $unknown[$key] = ($unknown[$key] ?? 0) + 1;

            continue;
        }
        $operations[$key][$status >= 200 && $status < 400 ? 'success' : 'other']++;
        $operations[$key]['statuses'][$status] = true;
        $statusKey = $key.' '.$status;
        $calls[$statusKey] ??= ['calls' => 0, 'mismatch' => null];
        $calls[$statusKey]['calls']++;
        if (is_string($call['mismatch'] ?? null)) {
            $calls[$statusKey]['mismatch'] ??= $call['mismatch'];
        }
    }
}

$covered = $errorsOnly = $uncalled = [];
foreach ($operations as $key => $seen) {
    if ($seen['success'] > 0) {
        $covered[] = $key;
    } elseif ($seen['other'] > 0) {
        $errorsOnly[] = $key;
    } else {
        $uncalled[] = $key;
    }
}

$mismatching = [];
foreach ($calls as $statusKey => $seen) {
    if ($seen['mismatch'] !== null) {
        $mismatching[$statusKey] = $seen['mismatch'];
    }
}
ksort($mismatching);
sort($uncalled);
sort($errorsOnly);

if ($writeBaseline) {
    $uncovered = array_merge($errorsOnly, $uncalled);
    sort($uncovered);
    file_put_contents($baselinePath, json_encode([
        '//' => 'Contract debt when the checks started (#3083). Only remove entries: scripts/contract-coverage.php --check fails on a stale one, and a test fails on a mismatch that is not listed.',
        'mismatches' => $mismatching,
        'uncovered' => $uncovered,
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n");
    printf("Wrote %s: %d mismatches, %d uncovered operations\n", $baselinePath, count($mismatching), count($uncovered));
    exit(0);
}

if ($check) {
    $baseline = json_decode((string) file_get_contents($baselinePath), true);
    $allowedUncovered = array_flip(is_array($baseline['uncovered'] ?? null) ? $baseline['uncovered'] : []);
    $allowedMismatches = is_array($baseline['mismatches'] ?? null) ? $baseline['mismatches'] : [];
    $problems = [];
    foreach (array_merge($errorsOnly, $uncalled) as $key) {
        if (! isset($allowedUncovered[$key])) {
            $problems[] = "{$key}: no test calls it and gets its success answer (2xx, or 3xx for a redirect). Add a feature test.";
        }
    }
    foreach (array_keys($allowedUncovered) as $key) {
        if (isset($operations[$key]) && $operations[$key]['success'] > 0) {
            $problems[] = "{$key}: covered now. Remove it from `uncovered` in the baseline.";
        } elseif (! isset($operations[$key])) {
            $problems[] = "{$key}: no longer in the contract. Remove it from `uncovered` in the baseline.";
        }
    }
    foreach (array_keys($allowedMismatches) as $statusKey) {
        if (isset($calls[$statusKey]) && $calls[$statusKey]['mismatch'] === null) {
            $problems[] = "{$statusKey}: matches the contract now. Remove it from `mismatches` in the baseline.";
        }
    }
    if ($problems !== []) {
        fwrite(STDERR, "contract-coverage: FAILED\n  ".implode("\n  ", $problems)."\n");
        exit(1);
    }
    printf("contract-coverage: OK (%d of %d operations covered, %d baselined mismatches)\n", count($covered), count($operations), count($allowedMismatches));
    exit(0);
}

if ($json) {
    echo json_encode([
        'operations' => count($operations),
        'covered' => $covered,
        'errorsOnly' => $errorsOnly,
        'uncalled' => $uncalled,
        'mismatches' => $mismatching,
        'notInSpec' => $unknown,
    ], JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES)."\n";
    exit(0);
}

$total = count($operations);
printf("Operations in the contract: %d\n", $total);
printf("  called with success: %d (%.0f%%)\n", count($covered), 100 * count($covered) / max(1, $total));
printf("  only 4xx/5xx:       %d\n", count($errorsOnly));
printf("  never called:       %d\n", count($uncalled));
printf("Status codes answered that do not match the contract: %d\n", count($mismatching));
printf("Routes called that the contract does not list: %d\n", count($unknown));
foreach (['Only 4xx/5xx' => $errorsOnly, 'Never called' => $uncalled] as $title => $list) {
    if ($list !== []) {
        echo "\n{$title}:\n  ".implode("\n  ", $list)."\n";
    }
}
if ($unknown !== []) {
    echo "\nNot in the contract:\n";
    foreach ($unknown as $key => $count) {
        echo "  {$key} ({$count})\n";
    }
}
