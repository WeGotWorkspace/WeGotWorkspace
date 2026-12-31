<?php

declare(strict_types=1);

namespace App\Services\Update;

use App\Services\Installer\ApiRuntimeEnvService;
use App\Support\WgwEnvLocation;
use App\Support\WgwInstallConfig;
use Illuminate\Support\Facades\DB;

final class UpdateRunnerPackageIo
{
    /** Suffix of a release path's new copy while it is built beside the live one. */
    public const STAGED_SUFFIX = '.wgw-new';

    /** Suffix of the live copy while the new one is renamed into its place. */
    public const RETIRED_SUFFIX = '.wgw-old';

    private ?UpdateRunner $runner = null;

    public function __construct(
        private UpdateStateStore $store,
        private WgwInstallConfig $install,
        private ApiRuntimeEnvService $apiEnv,
        private UpdateRunnerFilesystem $files,
        private ?string $publicKeyPath = null,
    ) {}

    public function bindRunner(UpdateRunner $runner): void
    {
        $this->runner = $runner;
    }

    private function runner(): UpdateRunner
    {
        $runner = $this->runner;
        if (! $runner instanceof UpdateRunner) {
            throw new \LogicException('Update runner is not bound.');
        }

        return $runner;
    }

    public function downloadPackage(string $url, string $target, string $fromVersion, string $toVersion): void
    {
        $ctx = stream_context_create([
            'http' => [
                'method' => 'GET',
                'timeout' => 60,
                'ignore_errors' => true,
                'header' => "User-Agent: WeGotWorkspace-Updater/1.0\r\n",
            ],
        ]);
        $input = @fopen($url, 'rb', false, $ctx);
        if (! is_resource($input)) {
            throw new \RuntimeException('Could not download release package.');
        }
        $tmpTarget = $target.'.part';
        $output = @fopen($tmpTarget, 'wb');
        if (! is_resource($output)) {
            fclose($input);
            throw new \RuntimeException('Could not write downloaded package.');
        }
        $meta = stream_get_meta_data($input);
        $totalBytes = $this->runner()->parseContentLength($this->httpResponseHeaders($meta['wrapper_data'] ?? null));
        $downloadedBytes = 0;
        $lastProgressWriteAt = 0.0;
        $this->runner()->writeDownloadProgress($fromVersion, $toVersion, $downloadedBytes, $totalBytes);

        try {
            while (! feof($input)) {
                $this->runner()->throwIfCancelRequested();
                $chunk = fread($input, 1024 * 1024);
                if ($chunk === false) {
                    throw new \RuntimeException('Could not download release package.');
                }
                if ($chunk === '') {
                    continue;
                }
                $written = fwrite($output, $chunk);
                if ($written === false) {
                    throw new \RuntimeException('Could not write downloaded package.');
                }
                $downloadedBytes += $written;
                $now = microtime(true);
                if (($now - $lastProgressWriteAt) >= 0.2 || ($totalBytes !== null && $downloadedBytes >= $totalBytes)) {
                    $this->runner()->writeDownloadProgress($fromVersion, $toVersion, $downloadedBytes, $totalBytes);
                    $lastProgressWriteAt = $now;
                }
            }
        } finally {
            fclose($input);
            fclose($output);
        }

        if ($downloadedBytes <= 0) {
            @unlink($tmpTarget);
            throw new \RuntimeException('Could not download release package.');
        }
        if ($totalBytes !== null && $downloadedBytes < $totalBytes) {
            @unlink($tmpTarget);
            throw new \RuntimeException('Downloaded package is incomplete.');
        }
        $this->runner()->throwIfCancelRequested();
        if (! @rename($tmpTarget, $target)) {
            @unlink($tmpTarget);
            throw new \RuntimeException('Could not write downloaded package.');
        }
        $this->runner()->writeDownloadProgress($fromVersion, $toVersion, $downloadedBytes, $downloadedBytes);
    }

    public function verifyChecksum(string $path, string $expected): void
    {
        $actual = hash_file('sha256', $path);
        if (! is_string($actual) || ! hash_equals(strtolower($expected), strtolower($actual))) {
            throw new \RuntimeException('Release checksum verification failed.');
        }
    }

    public function verifyChecksumSignature(string $checksum, string $signature): void
    {
        if (! function_exists('openssl_verify')) {
            throw new \RuntimeException('OpenSSL extension is required for signature verification.');
        }
        $publicKeyPath = $this->updatePublicKeyPath();
        if (! is_readable($publicKeyPath)) {
            throw new \RuntimeException('Missing update public key for signature verification.');
        }
        $publicKey = trim((string) file_get_contents($publicKeyPath));
        if ($publicKey === '' || str_contains($publicKey, 'REPLACE_WITH_RELEASE_SIGNING_PUBLIC_KEY')) {
            throw new \RuntimeException('Update public key is not configured.');
        }
        $decodedSig = base64_decode($signature, true);
        if ($decodedSig === false) {
            throw new \RuntimeException('Invalid update signature format.');
        }
        $ok = openssl_verify($checksum, $decodedSig, $publicKey, OPENSSL_ALGO_SHA256);
        if ($ok !== 1) {
            throw new \RuntimeException('Release signature verification failed.');
        }
    }

    private function updatePublicKeyPath(): string
    {
        if (is_string($this->publicKeyPath) && trim($this->publicKeyPath) !== '') {
            return trim($this->publicKeyPath);
        }

        return dirname(__DIR__, 3).'/resources/update/update-public-key.pem';
    }

    /**
     * PHP's HTTP wrapper sets wrapper_data to the response header list.
     * A user-space wrapper sets it to the wrapper object; that object may
     * carry the same list on wrapper_data for tests.
     */
    private function httpResponseHeaders(mixed $wrapperData): mixed
    {
        if (is_array($wrapperData)) {
            return $wrapperData;
        }
        if (! is_object($wrapperData) || ! property_exists($wrapperData, 'wrapper_data')) {
            return null;
        }
        $headers = $wrapperData->wrapper_data;

        return is_array($headers) ? $headers : null;
    }

    /**
     * @return array{version: string, package_url: string, checksum_sha256: string, checksum_signature: string}
     */
    public function latestFromState(): array
    {
        $state = $this->store->read();
        $latest = isset($state['latest']) && is_array($state['latest']) ? $state['latest'] : null;
        if ($latest === null) {
            throw new \RuntimeException('No checked update metadata found. Run Check now first.');
        }

        return $this->runner()->normalizeRequiredReleaseMetadata($latest);
    }

    public function extractPackage(string $zipPath, string $targetDir, string $fromVersion, string $toVersion): void
    {
        $this->files->rmRecursive($targetDir);
        @mkdir($targetDir, 0775, true);
        $zip = new \ZipArchive;
        if ($zip->open($zipPath) !== true) {
            throw new \RuntimeException('Could not open release ZIP.');
        }
        $total = $zip->numFiles;
        if ($total <= 0) {
            $zip->close();
            throw new \RuntimeException('Release ZIP is empty.');
        }
        $this->runner()->writePhaseProgress('extracting', $fromVersion, $toVersion, 0, $total);
        $done = 0;
        for ($i = 0; $i < $total; $i++) {
            $this->runner()->throwIfCancelRequested();
            $name = $zip->getNameIndex($i);
            if (! is_string($name) || $name === '') {
                continue;
            }
            if (! $zip->extractTo($targetDir, [$name])) {
                $zip->close();
                throw new \RuntimeException('Could not extract release ZIP.');
            }
            $done++;
            $this->runner()->writePhaseProgress('extracting', $fromVersion, $toVersion, $done, $total);
        }
        $zip->close();
    }

    public function resolveReleaseRoot(string $stagingDir): string
    {
        $items = scandir($stagingDir);
        if (! is_array($items)) {
            return $stagingDir;
        }
        $entries = array_values(array_filter($items, static fn (string $v): bool => $v !== '.' && $v !== '..'));
        if (count($entries) === 1) {
            $only = $stagingDir.'/'.$entries[0];
            if (is_dir($only)) {
                return $only;
            }
        }

        return $stagingDir;
    }

    public function backupDatabase(
        string $backupRoot,
        string $fromVersion,
        string $toVersion
    ): void {
        $this->runner()->writePhaseProgress('backing_up', $fromVersion, $toVersion, 0, 1);
        $driver = $this->wgwDriver();
        if ($driver === 'sqlite') {
            $pdo = DB::connection('wgw')->getPdo();
            $sqlitePath = self::resolveSqlitePathFromPdo($pdo);
            if ($sqlitePath === null || ! is_file($sqlitePath)) {
                throw new \RuntimeException('Could not locate SQLite database file for backup.');
            }
            $dest = $backupRoot.'/database.sqlite';
            $this->snapshotSqlite($pdo, $sqlitePath, $dest);
            $this->runner()->writePhaseProgress('backing_up', $fromVersion, $toVersion, 1, 1);

            return;
        }
        if ($driver === 'mysql') {
            $dest = $backupRoot.'/database.sql';
            self::exportMysqlDatabase(DB::connection('wgw')->getPdo(), $dest);
            $this->runner()->writePhaseProgress('backing_up', $fromVersion, $toVersion, 1, 1);

            return;
        }
        throw new \RuntimeException('Database backup is not supported for PDO driver: '.$driver);
    }

    /**
     * A consistent copy of the live database. In WAL mode the newest commits
     * sit in the `-wal` file next to the database (#2157), so copying the
     * database file alone could miss them. `VACUUM INTO` writes one complete
     * file from a single read snapshot while others keep working.
     */
    private function snapshotSqlite(\PDO $pdo, string $sqlitePath, string $dest): void
    {
        if (is_file($dest)) {
            @unlink($dest);
        }
        try {
            $pdo->prepare('VACUUM INTO ?')->execute([$dest]);

            return;
        } catch (\Throwable) {
            // Older SQLite, or a transaction is open: fall back to a file copy.
            @unlink($dest);
        }

        try {
            // Move the WAL's commits into the database file first.
            $pdo->exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch (\Throwable) {
            // Not in WAL mode, or busy: the copy below is still the best we have.
        }
        if (! @copy($sqlitePath, $dest)) {
            $reason = $this->files->lastFilesystemError();
            throw new \RuntimeException(
                'Could not create SQLite backup: '.$sqlitePath.' -> '.$dest.($reason !== '' ? ' ('.$reason.')' : '')
            );
        }
    }

    public function wgwDriver(): string
    {
        return DB::connection('wgw')->getDriverName();
    }

    private function resolveSqlitePathFromPdo(\PDO $pdo): ?string
    {
        $stmt = $pdo->query('PRAGMA database_list');
        if (! $stmt instanceof \PDOStatement) {
            return null;
        }
        $rows = $stmt->fetchAll(\PDO::FETCH_ASSOC);
        foreach ($rows as $row) {
            $name = isset($row['name']) && is_string($row['name']) ? $row['name'] : '';
            $file = isset($row['file']) && is_string($row['file']) ? trim($row['file']) : '';
            if ($name === 'main' && $file !== '') {
                return $file;
            }
        }

        return null;
    }

    private function exportMysqlDatabase(\PDO $pdo, string $destPath): void
    {
        $dbNameStmt = $pdo->query('SELECT DATABASE()');
        $dbName = $dbNameStmt instanceof \PDOStatement ? (string) ($dbNameStmt->fetchColumn() ?: '') : '';
        if ($dbName === '') {
            throw new \RuntimeException('Could not determine current MySQL database name for backup.');
        }
        $out = @fopen($destPath, 'wb');
        if (! is_resource($out)) {
            $reason = $this->files->lastFilesystemError();
            throw new \RuntimeException(
                'Could not create MySQL backup file: '.$destPath.($reason !== '' ? ' ('.$reason.')' : '')
            );
        }
        try {
            fwrite($out, "-- WeGotWorkspace MySQL backup\n");
            fwrite($out, '-- Generated at '.date('c')."\n");
            fwrite($out, '-- Database: '.$dbName."\n\n");
            fwrite($out, "SET FOREIGN_KEY_CHECKS=0;\n\n");

            $tablesStmt = $pdo->query('SHOW FULL TABLES WHERE Table_type = "BASE TABLE"');
            if (! $tablesStmt instanceof \PDOStatement) {
                throw new \RuntimeException('Could not enumerate MySQL tables for backup.');
            }
            $tables = $tablesStmt->fetchAll(\PDO::FETCH_NUM);
            foreach ($tables as $tableRow) {
                $table = isset($tableRow[0]) ? (string) $tableRow[0] : '';
                if ($table === '') {
                    continue;
                }
                $tableIdent = self::quoteMysqlIdentifier($table);
                $createStmt = $pdo->query('SHOW CREATE TABLE '.$tableIdent);
                if (! $createStmt instanceof \PDOStatement) {
                    throw new \RuntimeException('Could not read CREATE TABLE for '.$table);
                }
                $createRow = $createStmt->fetch(\PDO::FETCH_NUM);
                $createSql = isset($createRow[1]) && is_string($createRow[1]) ? $createRow[1] : '';
                if ($createSql === '') {
                    throw new \RuntimeException('Could not parse CREATE TABLE statement for '.$table);
                }
                fwrite($out, '-- Table: '.$table."\n");
                fwrite($out, 'DROP TABLE IF EXISTS '.$tableIdent.";\n");
                fwrite($out, $createSql.";\n\n");

                $rowsStmt = $pdo->query('SELECT * FROM '.$tableIdent);
                if (! $rowsStmt instanceof \PDOStatement) {
                    throw new \RuntimeException('Could not read rows from '.$table.' for backup.');
                }
                while (($row = $rowsStmt->fetch(\PDO::FETCH_ASSOC)) !== false) {
                    $columns = array_map(
                        static fn (string $column): string => self::quoteMysqlIdentifier($column),
                        array_keys($row)
                    );
                    $values = array_map(
                        static fn ($value): string => self::sqlLiteral($pdo, $value),
                        array_values($row)
                    );
                    fwrite(
                        $out,
                        'INSERT INTO '.$tableIdent.' ('.implode(', ', $columns).') VALUES ('.implode(', ', $values).");\n"
                    );
                }
                fwrite($out, "\n");
            }

            fwrite($out, "SET FOREIGN_KEY_CHECKS=1;\n");
        } finally {
            fclose($out);
        }
    }

    private static function quoteMysqlIdentifier(string $value): string
    {
        return '`'.str_replace('`', '``', $value).'`';
    }

    private static function sqlLiteral(\PDO $pdo, mixed $value): string
    {
        if ($value === null) {
            return 'NULL';
        }
        if (is_bool($value)) {
            return $value ? '1' : '0';
        }
        if (is_int($value) || is_float($value)) {
            return (string) $value;
        }
        if (is_resource($value)) {
            $value = stream_get_contents($value);
        }
        $quoted = $pdo->quote((string) $value);

        return is_string($quoted) ? $quoted : "''";
    }

    /**
     * @param  list<string>  $paths
     */
    public function applyPaths(string $sourceRoot, string $targetRoot, array $paths): void
    {
        $this->files->captureErrors(fn () => $this->applyPathsCapturingErrors($sourceRoot, $targetRoot, $paths));
    }

    /**
     * @param  list<string>  $paths
     */
    private function applyPathsCapturingErrors(string $sourceRoot, string $targetRoot, array $paths): void
    {
        // Before the snapshot: a path an interrupted update moved aside has to
        // be back, or the snapshot would miss packages/api/.env.
        foreach ($paths as $relative) {
            $this->recoverInterruptedSwap($targetRoot.'/'.$relative, $relative);
        }
        $preservation = new ApiPackageLocalPreservation;
        $empty = ['files' => [], 'dirs' => [], 'tempBase' => null];
        // Taken before any path is touched: when .env cannot be put aside the
        // update stops with every file still the installed release's.
        $apiSnapshot = in_array('packages/api', $paths, true) && file_exists($sourceRoot.'/packages/api')
            ? $preservation->snapshot($targetRoot.'/packages/api')
            : $empty;

        try {
            $this->applyPathsWithSnapshot($sourceRoot, $targetRoot, $paths, $preservation, $apiSnapshot);
        } catch (\Throwable $e) {
            if (($apiSnapshot['removed'] ?? false) !== true) {
                // packages/api was never touched: its own .env is still there.
                $preservation->cleanupSnapshot($apiSnapshot);
            } elseif (($apiSnapshot['restored'] ?? false) !== true && $apiSnapshot['files'] !== []) {
                $this->store->appendLog('Kept install-local packages/api files at '
                    .implode(', ', array_values($apiSnapshot['files'])).' (a copy of .env is also kept until the update succeeds).');
            }
            throw $e;
        }
    }

    /**
     * @param  list<string>  $paths
     * @param  array{files: array<string, string>, dirs: array<string, string>, tempBase: ?string, removed?: bool, restored?: bool}  $apiSnapshot
     */
    private function applyPathsWithSnapshot(
        string $sourceRoot,
        string $targetRoot,
        array $paths,
        ApiPackageLocalPreservation $preservation,
        array &$apiSnapshot,
    ): void {
        foreach ($paths as $relative) {
            $src = $sourceRoot.'/'.$relative;
            $dest = $targetRoot.'/'.$relative;
            if (! file_exists($src)) {
                continue;
            }
            $preserved = $relative === 'packages/api'
                ? $apiSnapshot
                : ['files' => [], 'dirs' => [], 'tempBase' => null];
            $hadLocalState = $preserved['files'] !== [] || $preserved['dirs'] !== [];
            // The new copy is built beside the live one and only then renamed
            // into place. A request that dies while copying (a host time
            // limit, a killed worker) leaves the installed release serving,
            // instead of a site without index.php or packages/api.
            $staged = $dest.self::STAGED_SUFFIX;
            try {
                self::copyRecursive($src, $staged);
                if ($relative === 'packages/api' && $hadLocalState) {
                    $preservation->restore($staged, $preserved);
                    $apiSnapshot['restored'] = true;
                }
            } catch (\Throwable $e) {
                $this->files->rmRecursive($staged);
                throw $e;
            }
            if ($relative === 'packages/api') {
                $apiSnapshot['removed'] = true;
            }
            $this->swapIntoPlace($staged, $dest, $relative);
            if ($relative === 'packages/api') {
                if ($hadLocalState) {
                    $this->store->appendLog('Preserved install-local packages/api state (.env, logs, sessions).');
                } else {
                    $preservation->cleanupSnapshot($preserved);
                }
                $envResult = $this->apiEnv->ensure($targetRoot, null);
                if ($envResult['createdEnv']) {
                    $this->store->appendLog('Created packages/api/.env from .env.example.');
                }
                if ($envResult['generatedKey']) {
                    $this->store->appendLog('Generated APP_KEY in packages/api/.env.');
                }
            }
        }
    }

    /**
     * Puts the staged copy where the live one is. A file is renamed over the
     * old one in one step. A directory cannot be renamed onto a full one, so
     * the old one moves aside first; the gap is two renames, not a copy.
     */
    private function swapIntoPlace(string $staged, string $dest, string $relative): void
    {
        $retired = $dest.self::RETIRED_SUFFIX;
        if (is_file($staged) && ! is_dir($dest)) {
            if (! @rename($staged, $dest)) {
                $reason = $this->files->lastFilesystemError();
                $this->files->rmRecursive($staged);
                throw new \RuntimeException(
                    'Could not put '.$relative.' in place'.($reason !== '' ? ' ('.$reason.')' : '').'.'
                );
            }

            return;
        }
        if ((file_exists($dest) || is_link($dest)) && ! @rename($dest, $retired)) {
            $reason = $this->files->lastFilesystemError();
            $this->files->rmRecursive($staged);
            throw new \RuntimeException(
                'Could not move the installed '.$relative.' aside'.($reason !== '' ? ' ('.$reason.')' : '').'.'
            );
        }
        if (! @rename($staged, $dest)) {
            $reason = $this->files->lastFilesystemError();
            if (file_exists($retired) || is_link($retired)) {
                @rename($retired, $dest);
            }
            $this->files->rmRecursive($staged);
            throw new \RuntimeException(
                'Could not put '.$relative.' in place'.($reason !== '' ? ' ('.$reason.')' : '').'.'
            );
        }
        $this->files->rmRecursive($retired);
        if (file_exists($retired) || is_link($retired)) {
            $this->store->appendLog('Could not remove the old '.$relative.' at '.$retired.'. The next update removes it.');
        }
    }

    /**
     * Cleans up after an update that stopped part-way: an old copy that was
     * moved aside comes back when nothing replaced it, and half-built or
     * leftover copies go.
     */
    private function recoverInterruptedSwap(string $dest, string $relative): void
    {
        $staged = $dest.self::STAGED_SUFFIX;
        $retired = $dest.self::RETIRED_SUFFIX;
        $retiredExists = file_exists($retired) || is_link($retired);
        if ($retiredExists && ! file_exists($dest) && ! is_link($dest)) {
            if (@rename($retired, $dest)) {
                $this->store->appendLog('Put back '.$relative.' that an interrupted update had moved aside.');
                $retiredExists = false;
            } else {
                throw new \RuntimeException(
                    'Could not put back '.$relative.' that an interrupted update moved aside. The copy is kept at '.$retired.'.'
                );
            }
        }
        if ($retiredExists) {
            $this->files->rmRecursive($retired);
        }
        if (file_exists($staged) || is_link($staged)) {
            $this->files->rmRecursive($staged);
        }
    }

    /**
     * Workbox runtime files carry a content hash in their name. Drop the old
     * ones at the install root once the release's own are in place, so the
     * root does not collect a copy per update.
     */
    public function removeStaleWorkboxFiles(string $sourceRoot, string $targetRoot): void
    {
        $shipped = glob($sourceRoot.'/workbox-*.js');
        if (! is_array($shipped) || $shipped === []) {
            return;
        }
        $keep = array_map('basename', $shipped);
        $installed = glob($targetRoot.'/workbox-*.js');
        foreach (is_array($installed) ? $installed : [] as $file) {
            if (! in_array(basename($file), $keep, true)) {
                @unlink($file);
            }
        }
    }

    /**
     * Copies packages/api/.env to $destPath, outside the backup archive: the
     * .env holds APP_KEY, which unlocks the secrets in the database dump
     * (#3039). Owner-only, as the original.
     */
    public function backupApiEnvFile(string $destPath): void
    {
        $apiRoot = $this->apiEnv->apiPackageRoot($this->install->installRoot());
        if ($apiRoot === null) {
            return;
        }
        $env = WgwEnvLocation::envFile($apiRoot);
        if (! is_file($env)) {
            return;
        }
        $dir = dirname($destPath);
        if (! is_dir($dir)) {
            @mkdir($dir, 0700, true);
        }
        $this->files->clearLastFilesystemError();
        if ($this->files->captureErrors(static fn (): bool => @copy($env, $destPath))) {
            @chmod($destPath, 0600);
            $this->store->appendLog('Copied packages/api/.env aside until the update finishes (not part of the backup archive).');

            return;
        }
        $reason = $this->files->lastFilesystemError();
        $this->store->appendLog('Could not copy packages/api/.env aside'.($reason !== '' ? ' ('.$reason.')' : '')
            .'. If file replacement fails, restore it from your own backup.');
    }

    private function copyRecursive(string $source, string $dest, bool $allowCancellation = false): void
    {
        if ($allowCancellation) {
            $this->runner()->throwIfCancelRequested();
        }
        $this->files->clearLastFilesystemError();
        if (is_dir($source)) {
            if (! is_dir($dest) && ! @mkdir($dest, 0775, true)) {
                $reason = $this->files->lastFilesystemError();
                throw new \RuntimeException(
                    'Could not create destination directory: '.$dest.($reason !== '' ? ' ('.$reason.')' : '')
                );
            }
            $items = scandir($source);
            if (! is_array($items)) {
                throw new \RuntimeException('Could not read directory: '.$source);
            }
            foreach ($items as $item) {
                if ($item === '.' || $item === '..') {
                    continue;
                }
                self::copyRecursive($source.'/'.$item, $dest.'/'.$item, $allowCancellation);
            }

            return;
        }
        $destDir = dirname($dest);
        if (! is_dir($destDir) && ! @mkdir($destDir, 0775, true)) {
            $reason = $this->files->lastFilesystemError();
            throw new \RuntimeException(
                'Could not create destination directory: '.$destDir.($reason !== '' ? ' ('.$reason.')' : '')
            );
        }
        if (! is_writable($destDir)) {
            throw new \RuntimeException('Destination directory is not writable: '.$destDir);
        }
        if (! @copy($source, $dest)) {
            $reason = $this->files->lastFilesystemError();
            throw new \RuntimeException(
                'Could not copy file: '.$source.' -> '.$dest.($reason !== '' ? ' ('.$reason.')' : '')
            );
        }
    }

    public function removeLegacySourceTrees(string $appRoot): void
    {
        foreach (['wgw-src', 'src', 'resources', 'composer.json', 'composer.lock', 'vendor'] as $relative) {
            $path = $appRoot.'/'.$relative;
            if (! file_exists($path)) {
                continue;
            }
            $this->files->rmRecursive($path);
        }
    }
}
