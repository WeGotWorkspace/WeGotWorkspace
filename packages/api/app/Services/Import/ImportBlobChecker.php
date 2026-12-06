<?php

declare(strict_types=1);

namespace App\Services\Import;

use App\Models\ImportJob;
use App\Services\Jmap\Blobs\JmapBlobReferenceCheckerInterface;

/**
 * An open import job keeps its source blob: the garbage collector does not
 * delete it while the job still has items to read (#2388). A finished,
 * replaced or swept job releases it.
 */
final class ImportBlobChecker implements JmapBlobReferenceCheckerInterface
{
    /**
     * Queries the job table directly: the garbage collector builds this checker
     * on blob paths that must not construct the import adapters.
     */
    public function isReferenced(string $username, string $blobId): bool
    {
        return ImportJob::query()
            ->where('username', $username)
            ->where('blob_id', $blobId)
            ->where('status', ImportJobService::STATUS_OPEN)
            ->exists();
    }
}
