<?php

declare(strict_types=1);

/**
 * Helpers for running the done gate's PHPUnit step in several processes with ParaTest.
 * Included by scripts/done-gate.php; dependency-free, like scripts/phpunit-shard.php.
 *
 * One PHPUnit process uses one CPU core. ParaTest runs test files in N processes,
 * each with its own in-memory SQLite database, so a CI runner or a laptop uses
 * all of its cores.
 */

/** The default never goes above this, so a laptop with many cores keeps room for other work. */
const WGW_PARALLEL_DEFAULT_MAX = 8;

/**
 * Number of test processes: DONE_GATE_PROCESSES when set, else the CPU count
 * (at most WGW_PARALLEL_DEFAULT_MAX). 1 means one plain PHPUnit process.
 */
function wgw_test_processes(): int
{
    $configured = getenv('DONE_GATE_PROCESSES');
    if ($configured !== false && trim($configured) !== '') {
        if (! preg_match('/^\s*\d+\s*$/', $configured) || (int) $configured < 1) {
            throw new InvalidArgumentException("DONE_GATE_PROCESSES must be a whole number of at least 1, got '{$configured}'.");
        }

        return (int) $configured;
    }

    return max(1, min(WGW_PARALLEL_DEFAULT_MAX, wgw_cpu_count()));
}

function wgw_cpu_count(): int
{
    foreach (['nproc 2>/dev/null', 'sysctl -n hw.ncpu 2>/dev/null'] as $command) {
        $out = shell_exec($command);
        if (is_string($out) && preg_match('/^\s*(\d+)\s*$/', $out, $m) && (int) $m[1] > 0) {
            return (int) $m[1];
        }
    }

    return 1;
}

/**
 * Test files that talk to the one Dovecot IMAP test server share its seeded
 * mailboxes (tests/Support/InteractsWithImapTestServer.php), so they run one
 * after another in a single process. Everything else can run in parallel.
 *
 * @param  list<string>  $files
 * @return array{0: list<string>, 1: list<string>} [parallel, oneProcess]
 */
function wgw_split_files_for_parallel(array $files): array
{
    $parallel = [];
    $oneProcess = [];
    foreach ($files as $file) {
        $source = (string) file_get_contents($file);
        if (preg_match('/\bImapTestServer\b|\bInteractsWithMailAccounts\b|->imapTestServer\(|WGW_TEST_(IMAP|SMTP)_/', $source)) {
            $oneProcess[] = $file;
        } else {
            $parallel[] = $file;
        }
    }

    return [$parallel, $oneProcess];
}

/**
 * Writes a copy of the PHPUnit config whose only test suite lists $files.
 * ParaTest takes one path, not a file list, so a shard's slice goes in through
 * a config. The copy sits next to the original: relative paths in it
 * (bootstrap, source) resolve from the config's own folder.
 *
 * @param  list<string>  $files  Absolute paths.
 */
function wgw_write_files_config(string $configPath, array $files, string $targetPath): void
{
    $document = new DOMDocument;
    $document->preserveWhiteSpace = false;
    $document->formatOutput = true;
    if (! $document->load($configPath)) {
        throw new RuntimeException("Could not read {$configPath}.");
    }

    $root = $document->documentElement;
    if ($root === null) {
        throw new RuntimeException("{$configPath} has no root element.");
    }
    foreach (iterator_to_array($document->getElementsByTagName('testsuites')) as $old) {
        $old->parentNode?->removeChild($old);
    }

    $suites = $document->createElement('testsuites');
    $suite = $document->createElement('testsuite');
    $suite->setAttribute('name', 'done-gate');
    foreach ($files as $file) {
        $suite->appendChild($document->createElement('file', htmlspecialchars($file, ENT_XML1)));
    }
    $suites->appendChild($suite);
    $root->insertBefore($suites, $root->firstChild);

    if ($document->save($targetPath) === false) {
        throw new RuntimeException("Could not write {$targetPath}.");
    }
}
