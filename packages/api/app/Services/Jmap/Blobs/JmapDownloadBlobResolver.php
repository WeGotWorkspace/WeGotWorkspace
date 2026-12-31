<?php

declare(strict_types=1);

namespace App\Services\Jmap\Blobs;

use App\Services\Contacts\ContactBlobService;
use App\Services\Jmap\Admin\AdminBackupBlobResolver;
use App\Services\Jmap\Admin\AdminBackups;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeBlobResolver;
use App\Services\Jmap\Versions\FileVersionBlobs;

/**
 * Every blobId the envelope surfaces must be downloadable (#438, #450):
 * envelope blobs (`jb-…`), contacts REST blobs (UUID-shaped), and drive
 * content through node-derived `fnb-…` ids, version text through
 * `fvb-…` ids (#3225), and an admin's update backups (`ab-…`, #3231). Shared by the authenticated
 * download route and download tickets, so both run the same rights checks.
 *
 * Not final: feature tests swap in a slow stream to exercise the ticket's
 * sliding expiry during a long response.
 */
class JmapDownloadBlobResolver
{
    public function __construct(
        private readonly JmapBlobService $blobs,
        private readonly ContactBlobService $contactBlobs,
        private readonly FileNodeBlobResolver $fileNodeBlobs,
        private readonly FileVersionBlobs $versionBlobs,
        private readonly FileNodeAccountSupport $accounts,
        private readonly AdminBackupBlobResolver $adminBackups,
    ) {}

    public function resolve(string $username, string $blobId): ?BlobContent
    {
        if (str_starts_with($blobId, AdminBackups::BLOB_PREFIX)) {
            return $this->adminBackups->retrieve($username, $blobId);
        }

        $envelope = $this->blobs->retrieveContent($username, $blobId);
        if ($envelope !== null) {
            return $envelope;
        }

        $contact = $this->contactBlobs->retrieve($username, $blobId);
        if ($contact !== null) {
            return BlobContent::fromString($contact['contents'], $contact['mediaType']);
        }

        if (str_starts_with($blobId, 'fvb-')) {
            return $this->versionBlobs->retrieve($this->accounts->principalFor($username), $blobId);
        }

        return $this->fileNodeBlobs->retrieve($username, $blobId);
    }

    /**
     * A guest share session (#1622) can only read drive files inside its
     * share, so only node-derived `fnb-…` ids resolve, checked for the guest.
     *
     * @param  array{username: string, role: string}  $guest
     */
    public function resolveForGuest(array $guest, string $blobId): ?BlobContent
    {
        return $this->fileNodeBlobs->retrieveAs($guest, $blobId);
    }
}
