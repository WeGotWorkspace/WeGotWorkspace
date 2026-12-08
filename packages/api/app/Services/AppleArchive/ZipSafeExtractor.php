<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

use App\Storage\Local\LocalScratchFiles;

/**
 * Extracts only the entries an Apple archive profile needs, never anything
 * else, and refuses an archive that could write outside the target folder.
 *
 * Checks, on every entry (wanted or not): no `..` segment, no absolute or
 * drive path, no backslash, no NUL byte, no symlink. Limits: entry count,
 * declared and actually written bytes per file and in total (a zip can lie
 * about its sizes, so the copy is counted, not trusted).
 */
final class ZipSafeExtractor
{
    public const MAX_ENTRIES = 200_000;

    public const MAX_FILES = 20_000;

    public const MAX_FILE_BYTES = 268_435_456;

    public const MAX_TOTAL_BYTES = 536_870_912;

    /** Files in the support folder are photos; a larger one is skipped, not unpacked. */
    public const MAX_SUPPORT_FILE_BYTES = 16_777_216;

    /**
     * @return list<string> extracted paths relative to $targetDir
     */
    public function extract(
        string $zipPath,
        string $targetDir,
        ArchiveProfile $profile,
        int $maxTotalBytes = self::MAX_TOTAL_BYTES,
        int $maxFileBytes = self::MAX_FILE_BYTES,
        int $maxFiles = self::MAX_FILES,
        int $maxEntries = self::MAX_ENTRIES,
    ): array {
        if (! class_exists(\ZipArchive::class)) {
            throw new AppleArchiveException(AppleArchiveException::NOT_AN_ARCHIVE, 'The server cannot read zip files (the PHP zip extension is missing).');
        }
        $zip = new \ZipArchive;
        if ($zip->open($zipPath, \ZipArchive::RDONLY) !== true) {
            throw new AppleArchiveException(AppleArchiveException::NOT_AN_ARCHIVE, 'The file is not a readable zip archive.');
        }

        try {
            if ($zip->numFiles > $maxEntries) {
                throw new AppleArchiveException(AppleArchiveException::ARCHIVE_TOO_LARGE, 'The archive has too many files.');
            }
            $entries = $this->entries($zip);
            $strip = $this->wrapperPrefix($entries);

            $written = [];
            $total = 0;
            foreach ($entries as $index => $name) {
                $relative = $this->relative($name, $strip);
                if ($relative === null || ! $this->wanted($relative, $profile)) {
                    continue;
                }
                if (count($written) >= $maxFiles) {
                    throw new AppleArchiveException(AppleArchiveException::ARCHIVE_TOO_LARGE, 'The archive has too many files to import.');
                }
                $stat = $zip->statIndex($index);
                $isSupport = $profile->supportDir !== null && str_contains($relative, $profile->supportDir.'/');
                $fileCap = $isSupport ? min($maxFileBytes, self::MAX_SUPPORT_FILE_BYTES) : $maxFileBytes;
                if ($stat !== false && $stat['size'] > $fileCap) {
                    if ($isSupport) {
                        continue;
                    }
                    throw new AppleArchiveException(AppleArchiveException::ARCHIVE_TOO_LARGE, 'A file in the archive is too large.');
                }
                $total += $this->copyEntry($zip, $index, $targetDir.'/'.$relative, $fileCap, $maxTotalBytes - $total);
                $written[] = $relative;
            }

            return $written;
        } finally {
            $zip->close();
        }
    }

    /**
     * Validates every entry name and rejects links; returns the names by index.
     *
     * @return array<int, string>
     */
    private function entries(\ZipArchive $zip): array
    {
        $entries = [];
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $name = $zip->getNameIndex($i);
            if (! is_string($name)) {
                continue;
            }
            $this->assertSafeName($name);
            if ($this->isSymlink($zip, $i)) {
                throw new AppleArchiveException(AppleArchiveException::UNSAFE_ARCHIVE, 'The archive contains a symbolic link.');
            }
            $entries[$i] = $name;
        }

        return $entries;
    }

    private function assertSafeName(string $name): void
    {
        $unsafe = str_contains($name, "\0")
            || str_contains($name, '\\')
            || str_starts_with($name, '/')
            || preg_match('#^[A-Za-z]:#', $name) === 1
            || in_array('..', explode('/', $name), true);
        if ($unsafe) {
            throw new AppleArchiveException(AppleArchiveException::UNSAFE_ARCHIVE, 'The archive contains an unsafe path.');
        }
    }

    private function isSymlink(\ZipArchive $zip, int $index): bool
    {
        $opsys = 0;
        $attr = 0;
        if (! $zip->getExternalAttributesIndex($index, $opsys, $attr)) {
            return false;
        }

        return $opsys === \ZipArchive::OPSYS_UNIX && (($attr >> 16) & 0170000) === 0120000;
    }

    /**
     * macOS zips wrap the .abbu folder in one top-level folder, and add a
     * __MACOSX sibling. When every real entry sits under one folder, that
     * folder is the wrapper.
     *
     * @param  array<int, string>  $entries
     */
    private function wrapperPrefix(array $entries): string
    {
        $top = null;
        foreach ($entries as $name) {
            if ($this->ignored($name)) {
                continue;
            }
            $first = explode('/', $name, 2);
            if (count($first) < 2) {
                return '';
            }
            if ($top === null) {
                $top = $first[0];
            } elseif ($top !== $first[0]) {
                return '';
            }
        }

        return $top === null ? '' : $top.'/';
    }

    private function ignored(string $name): bool
    {
        return str_starts_with($name, '__MACOSX/') || str_contains($name, '/._') || str_starts_with(basename($name), '._');
    }

    private function relative(string $name, string $strip): ?string
    {
        if (str_ends_with($name, '/') || $this->ignored($name)) {
            return null;
        }
        if ($strip !== '' && ! str_starts_with($name, $strip)) {
            return null;
        }

        return substr($name, strlen($strip));
    }

    private function wanted(string $relative, ArchiveProfile $profile): bool
    {
        $db = preg_quote($profile->databaseName, '#');
        $patterns = ['#^'.$db.'(-wal|-shm)?$#'];
        $sources = $profile->sourcesDir === null ? null : preg_quote($profile->sourcesDir, '#');
        $support = $profile->supportDir === null ? null : preg_quote($profile->supportDir, '#');
        if ($sources !== null) {
            $patterns[] = '#^'.$sources.'/[A-Za-z0-9._-]+/'.$db.'(-wal|-shm)?$#';
        }
        if ($support !== null) {
            $patterns[] = '#^'.$support.'/[A-Za-z0-9._-]+$#';
            if ($sources !== null) {
                $patterns[] = '#^'.$sources.'/[A-Za-z0-9._-]+/'.$support.'/[A-Za-z0-9._-]+$#';
            }
        }
        foreach ($patterns as $pattern) {
            if (preg_match($pattern, $relative) === 1) {
                return true;
            }
        }

        return false;
    }

    /** Copies one entry, counting the bytes actually written. @return int bytes written */
    private function copyEntry(\ZipArchive $zip, int $index, string $dest, int $maxFileBytes, int $totalLeft): int
    {
        $in = $zip->getStreamIndex($index);
        if ($in === false) {
            throw new AppleArchiveException(AppleArchiveException::UNREADABLE_SOURCE, 'Could not read a file from the archive.');
        }
        try {
            $bytes = LocalScratchFiles::copyCapped($in, $dest, min($maxFileBytes, $totalLeft));
        } catch (\RuntimeException $e) {
            throw new AppleArchiveException(AppleArchiveException::UNREADABLE_SOURCE, 'Could not unpack a file from the archive.', $e);
        } finally {
            fclose($in);
        }
        if ($bytes === null) {
            throw new AppleArchiveException(AppleArchiveException::ARCHIVE_TOO_LARGE, 'The archive is too large once unpacked.');
        }

        return $bytes;
    }
}
