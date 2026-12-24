<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * Opens an Apple SQLite database so its write-ahead log is replayed. A
 * database opened without its `-wal` silently misses the newest edits, so the
 * three files must sit together before the first open.
 */
final class SqliteWal
{
    private static bool $pretendUnavailable = false;

    /** Test hook: behave as a host without pdo_sqlite. */
    public static function pretendUnavailable(bool $on): void
    {
        self::$pretendUnavailable = $on;
    }

    public static function available(): bool
    {
        return ! self::$pretendUnavailable && extension_loaded('pdo_sqlite') && in_array('sqlite', \PDO::getAvailableDrivers(), true);
    }

    public static function assertAvailable(): void
    {
        if (! self::available()) {
            throw new AppleArchiveException(
                AppleArchiveException::SQLITE_UNAVAILABLE,
                'This server cannot read Apple archives (the PHP pdo_sqlite extension is missing). Export the contacts as a vCard file from the Contacts app instead (File > Export > Export vCard) and import that file.',
            );
        }
    }

    /**
     * Copies the database with its -wal and -shm into a fresh folder under
     * $workDir and opens the copy. The original is never touched.
     */
    public static function openCopy(string $databasePath, string $workDir): AppleDatabase
    {
        if (! is_dir($workDir) && ! mkdir($workDir, 0700, true) && ! is_dir($workDir)) {
            throw new AppleArchiveException(AppleArchiveException::UNREADABLE_SOURCE, 'Could not prepare a working folder.');
        }
        $copyDir = $workDir.'/'.bin2hex(random_bytes(8));
        mkdir($copyDir, 0700);
        $base = basename($databasePath);
        foreach (['', '-wal', '-shm'] as $suffix) {
            if (is_file($databasePath.$suffix) && ! copy($databasePath.$suffix, $copyDir.'/'.$base.$suffix)) {
                throw new AppleArchiveException(AppleArchiveException::UNREADABLE_SOURCE, 'Could not copy the database.');
            }
        }

        return self::open($copyDir.'/'.$base);
    }

    /** Opens a database that already is a private copy (its -wal sits beside it). */
    public static function open(string $databasePath): AppleDatabase
    {
        self::assertAvailable();
        if (! is_file($databasePath)) {
            throw new AppleArchiveException(AppleArchiveException::UNREADABLE_SOURCE, 'The database is missing from the archive.');
        }

        return new AppleDatabase($databasePath);
    }
}
