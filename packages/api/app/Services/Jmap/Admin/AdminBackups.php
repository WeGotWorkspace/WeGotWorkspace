<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Update\UpdateRunnerBackupArchive;

/**
 * The `AdminBackup` objects (#3231): the backups the updater keeps, id = file name. A ZIP
 * backup that may be downloaded has a `blobId` (`ab-{name}`): a download ticket for it serves
 * the file, so the browser downloads it natively ({@see AdminBackupBlobResolver}).
 */
final class AdminBackups
{
    public const BLOB_PREFIX = 'ab-';

    public function __construct(private readonly UpdateRunnerBackupArchive $archive) {}

    /**
     * @return list<array<string, mixed>>
     */
    public function all(): array
    {
        return array_map(static function (array $row): array {
            $name = $row['name'];
            $blobId = $row['downloadable'] ? self::BLOB_PREFIX.$name : null;

            return ['id' => $name] + $row + ['blobId' => $blobId];
        }, $this->archive->listBackups());
    }

    /** Cheap on purpose: the push check runs it every few seconds; it reads no archive. */
    public function state(): string
    {
        return AdminStates::digest($this->archive->listingFingerprint());
    }
}
