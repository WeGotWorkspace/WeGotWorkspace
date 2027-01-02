<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\FileVersion;
use Illuminate\Support\Facades\DB;

/**
 * Version rows per document identity (spec § Storage, § Data model). The
 * storage chain runs by `seq`: the sealed version with the highest `seq` is a
 * keyframe, and each older one is a keyframe or a delta back from the next
 * higher `seq`. Callers hold the document's {@see VersionLocks} lock.
 */
final class VersionStore
{
    public function __construct(private readonly VersionBlobs $blobs) {}

    public function openHead(string $documentId): ?FileVersion
    {
        return FileVersion::query()
            ->where('document_id', $documentId)
            ->where('kind', FileVersion::KIND_OPEN)
            ->first();
    }

    public function newestSealed(string $documentId): ?FileVersion
    {
        return FileVersion::query()
            ->where('document_id', $documentId)
            ->whereNotNull('seq')
            ->orderByDesc('seq')
            ->first();
    }

    public function byVersionId(string $versionId): ?FileVersion
    {
        return FileVersion::query()->where('version_id', $versionId)->first();
    }

    /** The open head, or the newest sealed version when no head is open. */
    public function current(string $documentId): ?FileVersion
    {
        return $this->openHead($documentId) ?? $this->newestSealed($documentId);
    }

    public function nextSeq(string $documentId): int
    {
        return (int) FileVersion::query()->where('document_id', $documentId)->max('seq') + 1;
    }

    /** The sealed version right below `$seq` in the storage chain. */
    public function below(string $documentId, int $seq): ?FileVersion
    {
        return FileVersion::query()
            ->where('document_id', $documentId)
            ->whereNotNull('seq')
            ->where('seq', '<', $seq)
            ->orderByDesc('seq')
            ->first();
    }

    /** The sealed version right above `$seq` in the storage chain. */
    public function above(string $documentId, int $seq): ?FileVersion
    {
        return FileVersion::query()
            ->where('document_id', $documentId)
            ->whereNotNull('seq')
            ->where('seq', '>', $seq)
            ->orderBy('seq')
            ->first();
    }

    /**
     * Re-points the versions of `$fromDocumentId` to `$toDocumentId` (save swap,
     * replace on exists, a DAV MOVE over a file). Blobs never move.
     *
     * With `$dropTarget` the target's own versions go first (a temp file's
     * history in a save swap). Otherwise both histories are kept: the adopted
     * versions slot in below the target's in the storage chain, and each
     * side's chain stays valid on its own because an adopted chain ends in
     * its own keyframe.
     */
    public function adopt(string $fromDocumentId, string $toDocumentId, bool $dropTarget): void
    {
        if ($fromDocumentId === $toDocumentId) {
            return;
        }
        DB::connection((new FileVersion)->getConnectionName())->transaction(function () use ($fromDocumentId, $toDocumentId, $dropTarget): void {
            if ($dropTarget) {
                $this->deleteDocuments([$toDocumentId]);
            }
            $adoptedTop = (int) FileVersion::query()->where('document_id', $fromDocumentId)->max('seq');
            // An open head is the file's own bytes, and the adopted file is gone. Callers seal it
            // before the overwrite (forced seal), so this only drops a head left by a failure.
            $this->openHead($fromDocumentId)?->delete();
            if ($adoptedTop > 0) {
                // Lift the target's chain above the adopted one; negate first so the unique key never collides.
                FileVersion::query()->where('document_id', $toDocumentId)->whereNotNull('seq')
                    ->update(['seq' => DB::raw('0 - seq')]);
                FileVersion::query()->where('document_id', $toDocumentId)->whereNotNull('seq')
                    ->update(['seq' => DB::raw('0 - seq + '.$adoptedTop)]);
            }
            FileVersion::query()->where('document_id', $fromDocumentId)->update(['document_id' => $toDocumentId]);
        });
        // Bulk updates fire no model event: the target's history changed (#3225).
        app(VersionMarkers::class)->touch($toDocumentId);
    }

    /**
     * Deletes the versions and blobs of documents that are gone for good (a
     * hard delete that was not adopted, a pruned tombstone).
     *
     * @param  list<string>  $documentIds
     */
    public function deleteDocuments(array $documentIds): int
    {
        if ($documentIds === []) {
            return 0;
        }
        $deleted = 0;
        FileVersion::query()->whereIn('document_id', $documentIds)->select(['id', 'blob_key'])
            ->chunkById(500, function ($rows) use (&$deleted): void {
                $this->blobs->delete(array_values(array_map(
                    static fn (FileVersion $row): ?string => $row->blob_key,
                    $rows->all(),
                )));
                $deleted += FileVersion::query()->whereIn('id', $rows->pluck('id'))->delete();
            });

        return $deleted;
    }
}
