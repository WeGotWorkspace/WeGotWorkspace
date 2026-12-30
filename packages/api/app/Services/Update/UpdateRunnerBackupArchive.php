<?php

declare(strict_types=1);

namespace App\Services\Update;

final class UpdateRunnerBackupArchive
{
    /** Update backups kept after an update; older ones are removed (#3039). */
    public const KEEP_BACKUPS = 2;

    /** Name of the .env copy inside archives made before #3039. */
    private const LEGACY_ENV_ENTRY = 'packages-api.env';

    public function __construct(
        private UpdateStateStore $store,
        private UpdateRunnerFilesystem $files,
    ) {}

    /**
     * @return list<array{
     *   name: string,
     *   sizeBytes: int,
     *   modifiedAt: string|null,
     *   fromVersion: string|null,
     *   toVersion: string|null,
     *   format: string,
     *   downloadable: bool
     * }>
     */
    public function listBackups(): array
    {
        $dir = $this->store->absolutePath($this->store->backupDir());
        if (! is_dir($dir)) {
            return [];
        }
        $items = scandir($dir);
        if (! is_array($items)) {
            return [];
        }
        $rows = [];
        foreach ($items as $item) {
            if ($item === '.' || $item === '..' || str_starts_with($item, '.')) {
                continue;
            }
            $path = $dir.'/'.$item;
            $isZip = is_file($path) && str_ends_with($item, '.zip');
            $isLegacyDir = is_dir($path) && str_starts_with($item, 'backup-');
            if (! $isZip && ! $isLegacyDir) {
                continue;
            }
            $meta = $isZip ? self::readBackupMetadata($path) : self::readMetadataFromName($item);
            $mtime = @filemtime($path);
            $rows[] = [
                'name' => $item,
                'sizeBytes' => $isZip
                    ? max(0, (int) (@filesize($path) ?: 0))
                    : self::directorySizeBytes($path),
                'modifiedAt' => is_int($mtime) ? date('c', $mtime) : null,
                'fromVersion' => isset($meta['from_version']) && is_string($meta['from_version']) ? $meta['from_version'] : null,
                'toVersion' => isset($meta['to_version']) && is_string($meta['to_version']) ? $meta['to_version'] : null,
                'format' => $isZip ? 'zip' : 'legacy_dir',
                'downloadable' => $isZip,
            ];
        }
        usort(
            $rows,
            static fn (array $a, array $b): int => strcmp((string) ($b['modifiedAt'] ?? ''), (string) ($a['modifiedAt'] ?? ''))
        );

        return $rows;
    }

    /**
     * A cheap stand-in for {@see listBackups()} to tell whether the list moved: the top-level
     * names with their mtime and size. It opens no archive and walks no directory.
     *
     * @return list<array{string, int|false, int|false}>
     */
    public function listingFingerprint(): array
    {
        $dir = $this->store->absolutePath($this->store->backupDir());
        $items = is_dir($dir) ? scandir($dir) : false;
        if (! is_array($items)) {
            return [];
        }
        $rows = [];
        foreach ($items as $item) {
            if (str_starts_with($item, '.')) {
                continue;
            }
            $path = $dir.'/'.$item;
            $rows[] = [$item, @filemtime($path), @filesize($path)];
        }

        return $rows;
    }

    /**
     * @return array<string, string>
     */
    private function readMetadataFromName(string $name): array
    {
        if (preg_match('/-from-([A-Za-z0-9._-]+)-to-([A-Za-z0-9._-]+)(?:\.zip)?$/', $name, $m) !== 1) {
            return [];
        }

        return [
            'from_version' => $m[1],
            'to_version' => $m[2],
        ];
    }

    private function directorySizeBytes(string $path): int
    {
        if (! is_dir($path)) {
            return 0;
        }
        $size = 0;
        $items = scandir($path);
        if (! is_array($items)) {
            return 0;
        }
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $full = $path.'/'.$item;
            if (is_dir($full)) {
                $size += self::directorySizeBytes($full);

                continue;
            }
            $size += max(0, (int) (@filesize($full) ?: 0));
        }

        return $size;
    }

    public function buildBackupBaseName(string $fromVersion, string $toVersion): string
    {
        $from = preg_replace('/[^A-Za-z0-9.]+/', '_', trim($fromVersion)) ?: 'unknown';
        $to = preg_replace('/[^A-Za-z0-9.]+/', '_', trim($toVersion)) ?: 'unknown';

        return 'backup-'.date('YmdHis').'-from-'.$from.'-to-'.$to;
    }

    public function finalizeBackupArchive(
        string $backupDir,
        string $archivePath,
        string $fromVersion,
        string $toVersion
    ): void {
        @mkdir(dirname($archivePath), 0775, true);
        self::createZipFromDirectory(
            $backupDir,
            $archivePath,
            [
                'from_version' => $fromVersion,
                'to_version' => $toVersion,
                'created_at' => date('c'),
            ]
        );
        $this->files->rmRecursive($backupDir);
    }

    /** Where the .env copy for the backup named $baseName is kept, outside the archive. */
    public function envCopyPath(string $baseName): string
    {
        return $this->store->absolutePath($this->store->envBackupDir()).'/'.$baseName.'.env';
    }

    /**
     * Runs once an update ends. A successful one prunes old backups and drops
     * every .env copy: the live .env is current. A failed one prunes nothing,
     * so a half-made backup never pushes out a good one. Its .env copy stays
     * for recovery only when files were already being replaced (#3039).
     */
    public function afterUpdate(string $envCopyPath, bool $succeeded, bool $filesTouched): void
    {
        if ($succeeded) {
            $this->pruneBackups();
            $this->removeEnvCopies(static fn (string $base): bool => true);

            return;
        }
        if (! is_file($envCopyPath)) {
            return;
        }
        if ($filesTouched) {
            $this->store->appendLog('Kept the copy of packages/api/.env at '.$envCopyPath
                .' for recovery. It is not part of the downloadable backup.');

            return;
        }
        if (! @unlink($envCopyPath)) {
            $this->store->appendLog('Could not remove the copy of packages/api/.env at '.$envCopyPath.'.');
        }
    }

    /**
     * Keeps the $keep newest backups and removes the rest, with their .env
     * copies. A kept archive from before #3039 loses its .env entry, so no
     * downloadable backup holds APP_KEY.
     */
    public function pruneBackups(int $keep = self::KEEP_BACKUPS): void
    {
        $dir = $this->store->absolutePath($this->store->backupDir());
        try {
            $names = array_map(static fn (array $row): string => $row['name'], $this->listBackups());
            usort($names, fn (string $a, string $b): int => strcmp($this->sortKey($dir, $b), $this->sortKey($dir, $a)));
            foreach (array_slice($names, $keep) as $name) {
                $this->files->rmRecursive($dir.'/'.$name);
                $this->removeEnvCopy($name);
                $this->store->appendLog('Removed old update backup '.$name.'.');
            }
            foreach (array_slice($names, 0, $keep) as $name) {
                $this->removeLegacyEnvEntry($dir.'/'.$name);
            }
            // Copies whose backup is gone (deleted by an admin, or pruned).
            $this->removeEnvCopies(
                static fn (string $base): bool => ! file_exists($dir.'/'.$base.'.zip') && ! is_dir($dir.'/'.$base)
            );
        } catch (\Throwable $e) {
            // The update itself is done; a leftover backup is not a failure.
            $this->store->appendLog('Removing old update backups failed: '.$e->getMessage());
        }
    }

    /** Removes the .env copy that belongs to the backup $backupName, if any. */
    public function removeEnvCopy(string $backupName): void
    {
        $base = str_ends_with($backupName, '.zip') ? substr($backupName, 0, -4) : $backupName;
        $path = $this->envCopyPath($base);
        if (is_file($path)) {
            @unlink($path);
        }
    }

    /** Timestamp from the backup name (newest sorts last); file time when the name has none. */
    private function sortKey(string $dir, string $name): string
    {
        if (preg_match('/^backup-(\d{14})-/', $name, $m) === 1) {
            return $m[1].$name;
        }
        $mtime = @filemtime($dir.'/'.$name);

        return date('YmdHis', is_int($mtime) ? $mtime : 0).$name;
    }

    /**
     * Drops the .env entry that archives made before #3039 hold; also run
     * before a download is served. False when the backup cannot be shown
     * to be free of it: not a readable ZIP, or the entry could not be removed.
     */
    public function removeLegacyEnvEntry(string $path): bool
    {
        if (is_dir($path)) {
            $legacy = $path.'/'.self::LEGACY_ENV_ENTRY;

            return ! is_file($legacy) || @unlink($legacy);
        }
        $zip = new \ZipArchive;
        if ($zip->open($path) !== true) {
            $this->store->appendLog('Could not open the backup '.basename($path).' to check it for packages/api/.env.');

            return false;
        }
        if ($zip->locateName(self::LEGACY_ENV_ENTRY) === false) {
            $zip->close();

            return true;
        }
        $mtime = @filemtime($path);
        $deleted = $zip->deleteName(self::LEGACY_ENV_ENTRY);
        if (! @$zip->close() || ! $deleted) {
            $this->store->appendLog('Could not remove packages/api/.env from the old backup '.basename($path).'.');

            return false;
        }
        if (is_int($mtime)) {
            @touch($path, $mtime);
        }
        $this->store->appendLog('Removed packages/api/.env from the old backup '.basename($path).'.');

        return true;
    }

    /** @param  callable(string): bool  $shouldRemove  gets the backup base name of each copy */
    private function removeEnvCopies(callable $shouldRemove): void
    {
        $copies = glob($this->store->absolutePath($this->store->envBackupDir()).'/*.env');
        foreach (is_array($copies) ? $copies : [] as $copy) {
            if ($shouldRemove(basename($copy, '.env'))) {
                @unlink($copy);
            }
        }
    }

    /**
     * @param  array<string, mixed>  $metadata
     */
    private function createZipFromDirectory(string $sourceDir, string $archivePath, array $metadata): void
    {
        $zip = new \ZipArchive;
        if ($zip->open($archivePath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
            throw new \RuntimeException('Could not create backup ZIP archive.');
        }
        self::addPathToZip($zip, $sourceDir, '');
        $zip->addFromString(
            '.backup-meta.json',
            (string) json_encode($metadata, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT)."\n"
        );
        $zip->close();
    }

    private function addPathToZip(\ZipArchive $zip, string $sourcePath, string $relativePath): void
    {
        if (is_dir($sourcePath)) {
            $items = scandir($sourcePath);
            if (! is_array($items)) {
                return;
            }
            foreach ($items as $item) {
                if ($item === '.' || $item === '..') {
                    continue;
                }
                $childSource = $sourcePath.'/'.$item;
                $childRelative = $relativePath === '' ? $item : $relativePath.'/'.$item;
                self::addPathToZip($zip, $childSource, $childRelative);
            }

            return;
        }
        if (! is_file($sourcePath)) {
            return;
        }
        $zip->addFile($sourcePath, $relativePath);
    }

    /**
     * @return array<string, mixed>
     */
    private function readBackupMetadata(string $archivePath): array
    {
        $zip = new \ZipArchive;
        if ($zip->open($archivePath) !== true) {
            return [];
        }
        $raw = $zip->getFromName('.backup-meta.json');
        $zip->close();
        if (! is_string($raw) || trim($raw) === '') {
            return [];
        }
        $decoded = json_decode($raw, true);

        return is_array($decoded) ? $decoded : [];
    }
}
