<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * What one Apple app's archive looks like: the database file name, and the
 * extra files (beside the database) the mapper needs. Only these entries are
 * ever extracted; everything else in the zip is ignored.
 */
final class ArchiveProfile
{
    /**
     * @param  string  $databaseName  file name of the SQLite database, e.g. AddressBook-v22.abcddb
     * @param  string|null  $sourcesDir  folder of per-account databases, e.g. Sources; null when the archive has no accounts
     * @param  string|null  $supportDir  hidden folder beside a database with extra files, e.g. .AddressBook-v22_SUPPORT/_EXTERNAL_DATA
     */
    public function __construct(
        public readonly string $databaseName,
        public readonly ?string $sourcesDir,
        public readonly ?string $supportDir,
    ) {}
}
