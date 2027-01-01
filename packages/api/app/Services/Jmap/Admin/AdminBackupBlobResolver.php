<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Auth\AdminRoleResolver;
use App\Services\Jmap\Blobs\BlobContent;
use App\Services\Update\UpdateStateService;
use App\Services\Update\UpdateStateStore;
use App\Storage\WgwStorage;

/**
 * Resolves an `AdminBackup` blobId (`ab-{name}`) for the download route and download tickets
 * (#3231), with the checks of the old `GET /admin/backups/{name}`: an admin only, a ZIP
 * backup only, and never one that may still hold packages/api/.env. A ticket resolves again
 * on every request, so a revoked admin role or a deleted backup stops the download.
 */
final class AdminBackupBlobResolver
{
    public function __construct(
        private readonly AdminRoleResolver $admins,
        private readonly UpdateStateService $updates,
        private readonly UpdateStateStore $store,
        private readonly WgwStorage $storage,
        private readonly AdminBackups $backups,
    ) {}

    public function retrieve(string $username, string $blobId): ?BlobContent
    {
        if (! str_starts_with($blobId, AdminBackups::BLOB_PREFIX) || ! $this->admins->isAdmin($username)) {
            return null;
        }
        // The name comes from the server's own backup list, never from the client's blobId.
        $name = null;
        foreach ($this->backups->all() as $row) {
            if ($row['blobId'] === $blobId) {
                $name = $row['name'];
                break;
            }
        }
        if ($name === null) {
            return null;
        }
        try {
            // Runs the checks (name, ZIP only, no .env inside); the file is read through the disk.
            $this->updates->backupAbsolutePath($name);
        } catch (\InvalidArgumentException|\RuntimeException) {
            return null;
        }
        $disk = $this->storage->data();
        $key = $this->store->backupDir().'/'.$name;

        return new BlobContent('application/zip', static fn () => $disk->readStream($key));
    }
}
