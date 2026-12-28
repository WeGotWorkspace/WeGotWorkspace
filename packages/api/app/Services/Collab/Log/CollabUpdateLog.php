<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

use App\Models\CollabEpoch;
use App\Models\CollabEpochArchive;
use App\Models\CollabUpdateLogEntry;
use App\Storage\WgwStorage;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Facades\Log;

/**
 * The append-only Yjs update log of one collab document, its epochs and
 * their archives (#2446). Storage-agnostic: Docs and Sheets (FileNode ids)
 * and Notes and Tasks (text-fields ids) share it. The base state stays with
 * the caller; this class never parses, merges or decompresses a byte.
 *
 * Every write runs under the caller's document lock, so sequence numbers
 * have no gaps. Blobs live on the data disk under `collab/<documentId>/`;
 * the rows decide what exists, and a blob without a row is swept at night.
 */
final class CollabUpdateLog
{
    /** Per-request cap on one update, as received (gzip included). */
    public const MAX_UPDATE_BYTES = 262_144;

    /** The log is full past max(this, 4 × base) bytes. */
    public const LOG_FLOOR_BYTES = 8_388_608;

    public const LOG_BASE_FACTOR = 4;

    /** The log is also full past this many entries: a load lists every entry length in one header. */
    public const MAX_ENTRIES = 4096;

    /** Retention: an archive goes only outside the newest 3 of its document and older than 30 days. */
    public const KEEP_ARCHIVES = 3;

    public const ARCHIVE_MIN_AGE_DAYS = 30;

    private const DOCUMENT_ID = '/^(fn-[0-9a-f]{32}|tf-notes-[0-9]+|tf-tasks-[0-9]+-[0-9a-f]{32})$/';

    public function __construct(private readonly WgwStorage $storage) {}

    /** The phase setting: off (phase 1) refuses appends and compactions. */
    public static function epochsEnabled(): bool
    {
        return (bool) config('wgw.collab.epochs', false);
    }

    /** `fold` in phase 1, `append` in phase 2. */
    public static function mode(): string
    {
        return self::epochsEnabled() ? 'append' : 'fold';
    }

    public static function assertEpochsEnabled(): void
    {
        if (! self::epochsEnabled()) {
            throw new CollabLogProblem(409, 'epochs_disabled');
        }
    }

    public function position(string $documentId): CollabLogPosition
    {
        $row = CollabEpoch::query()->find($documentId);

        return $row === null ? new CollabLogPosition : new CollabLogPosition(
            (string) $row->epoch,
            $row->parent,
            (int) $row->last_seq,
            $row->compacted_bytes,
        );
    }

    /**
     * True while an old client may still load and save this document: `e0`
     * with an empty log.
     */
    public function isLegacyCompatible(string $documentId): bool
    {
        return $this->position($documentId)->epoch === CollabLogPosition::GENESIS
            && ! CollabUpdateLogEntry::query()->where('document_id', $documentId)->exists();
    }

    /** @return Collection<int, CollabUpdateLogEntry> */
    public function entries(string $documentId, string $epoch): Collection
    {
        return CollabUpdateLogEntry::query()
            ->where('document_id', $documentId)
            ->where('epoch', $epoch)
            ->orderBy('seq')
            ->get();
    }

    /**
     * @param  Collection<int, CollabUpdateLogEntry>  $rows
     * @return list<string>
     */
    public function readEntries(Collection $rows): array
    {
        $disk = $this->storage->data();
        $bytes = [];
        foreach ($rows as $row) {
            $contents = $disk->get((string) $row->blob_key);
            if (! is_string($contents)) {
                throw new \RuntimeException('A collab log entry is missing on the data disk.');
            }
            $bytes[] = $contents;
        }

        return $bytes;
    }

    /**
     * `409 epoch_changed` unless `$epoch` is the document's current epoch.
     * `archived` tells the client whether its own epoch can still be fetched.
     */
    public function assertEpoch(string $documentId, string $epoch): CollabLogPosition
    {
        $position = $this->position($documentId);
        if ($position->epoch !== $epoch) {
            throw new CollabLogProblem(409, 'epoch_changed', null, [
                'epoch' => $position->epoch,
                'archived' => CollabEpochArchive::query()->where('document_id', $documentId)->where('epoch', $epoch)->exists(),
            ]);
        }

        return $position;
    }

    /**
     * Store one opaque update after the last one. `$baseBytes` is the stored
     * base length, for the log ceiling.
     */
    public function append(string $documentId, string $epoch, string $update, int $baseBytes, ?int $calendarObjectId = null): CollabLogPosition
    {
        self::assertDocumentId($documentId);
        if (strlen($update) > self::MAX_UPDATE_BYTES) {
            throw new CollabLogProblem(413, 'collab_update_too_large');
        }
        $position = $this->assertEpoch($documentId, $epoch);
        $stats = CollabUpdateLogEntry::query()
            ->where('document_id', $documentId)
            ->where('epoch', $epoch)
            ->selectRaw('count(*) as entries, coalesce(sum(bytes), 0) as total')
            ->first();
        $ceiling = max(self::LOG_FLOOR_BYTES, self::LOG_BASE_FACTOR * $baseBytes);
        if ((int) ($stats?->getAttribute('entries') ?? 0) >= self::MAX_ENTRIES
            || (int) ($stats?->getAttribute('total') ?? 0) + strlen($update) > $ceiling) {
            throw new CollabLogProblem(413, 'collab_log_full');
        }

        $seq = $position->lastSeq + 1;
        $key = $this->blobKey($documentId, 'log/'.$epoch.'/'.$seq, '.u');
        $this->write($key, $update);
        CollabUpdateLogEntry::query()->create([
            'document_id' => $documentId,
            'epoch' => $epoch,
            'seq' => $seq,
            'bytes' => strlen($update),
            'blob_key' => $key,
            'calendar_object_id' => $calendarObjectId,
            'created_at' => now(),
        ]);
        $this->saveEpoch($documentId, ['epoch' => $epoch, 'parent' => $position->parent, 'last_seq' => $seq], $calendarObjectId);

        return new CollabLogPosition($epoch, $position->parent, $seq, $position->compactedBytes);
    }

    /**
     * The caller replaced the base with one that holds every entry up to
     * `$foldsThrough`: those entries go, later ones stay, and `lastSeq`
     * keeps its value so the document tag never repeats.
     */
    public function fold(string $documentId, string $epoch, int $foldsThrough, string $baseEtag, ?int $calendarObjectId = null): CollabLogPosition
    {
        self::assertDocumentId($documentId);
        $position = $this->assertEpoch($documentId, $epoch);
        if ($foldsThrough > $position->lastSeq) {
            throw new CollabLogProblem(400, 'invalid_fold', 'foldsThrough is past the last stored entry.');
        }
        $this->dropEntries($documentId, $epoch, $foldsThrough);
        $this->saveEpoch($documentId, ['epoch' => $epoch, 'parent' => $position->parent, 'last_seq' => $position->lastSeq, 'base_etag' => $baseEtag], $calendarObjectId);

        return $position;
    }

    /**
     * Archive the old epoch's final state (its base plus the entries that
     * remained, all of them `≤ $foldsThrough`) and start `$newEpoch` at seq 0.
     * `412` when entries arrived after `$foldsThrough`.
     */
    public function compact(
        string $documentId,
        string $fromEpoch,
        string $newEpoch,
        int $foldsThrough,
        string $oldBase,
        string $newBaseEtag,
        int $compactedBytes,
        ?int $calendarObjectId = null,
    ): CollabLogPosition {
        self::assertDocumentId($documentId);
        $position = $this->assertEpoch($documentId, $fromEpoch);
        if ($foldsThrough !== $position->lastSeq) {
            throw new CollabLogProblem(412, 'precondition_failed', 'Entries were appended after foldsThrough.');
        }
        if ($newEpoch === $fromEpoch || $newEpoch === CollabLogPosition::GENESIS) {
            throw new CollabLogProblem(400, 'invalid_epoch', 'A compaction needs a new epoch id.');
        }
        $rows = $this->entries($documentId, $fromEpoch);
        $frame = CollabLogFrame::encode([
            'epoch' => $fromEpoch,
            'parent' => $position->parent,
            'baseEtag' => $oldBase === '' ? null : '"'.sha1($oldBase).'"',
            'lastSeq' => $foldsThrough,
        ], $oldBase, $this->readEntries($rows));
        $key = $this->blobKey($documentId, 'archive/'.$fromEpoch, '.a');
        $this->write($key, $frame);
        $replaced = CollabEpochArchive::query()->where('document_id', $documentId)->where('epoch', $fromEpoch)->get();
        CollabEpochArchive::query()->whereKey($replaced->modelKeys())->delete();
        CollabEpochArchive::query()->create([
            'document_id' => $documentId,
            'epoch' => $fromEpoch,
            'bytes' => strlen($frame),
            'blob_key' => $key,
            'calendar_object_id' => $calendarObjectId,
            'created_at' => now(),
        ]);
        $this->dropEntries($documentId, $fromEpoch, PHP_INT_MAX);
        $this->saveEpoch($documentId, [
            'epoch' => $newEpoch,
            'parent' => $fromEpoch,
            'last_seq' => 0,
            'base_etag' => $newBaseEtag,
            'compacted_bytes' => $compactedBytes,
        ], $calendarObjectId);

        return new CollabLogPosition($newEpoch, $fromEpoch, 0, $compactedBytes);
    }

    /** The archived epoch as one framed body (the Load layout), or `410 epoch_archive_gone`. */
    public function archive(string $documentId, string $epoch): string
    {
        $row = CollabEpochArchive::query()->where('document_id', $documentId)->where('epoch', $epoch)->first();
        $bytes = $row === null ? null : $this->storage->data()->get((string) $row->blob_key);
        if (! is_string($bytes)) {
            throw new CollabLogProblem(410, 'epoch_archive_gone');
        }

        return $bytes;
    }

    /**
     * Copy the epoch row, the log and the archives onto another document as
     * opaque bytes under the new id: no blob key is shared, so purging one
     * never deletes what the other still needs. What the destination held is
     * replaced.
     */
    public function copy(string $fromId, string $toId, ?int $calendarObjectId = null): void
    {
        self::assertDocumentId($toId);
        if ($fromId === $toId) {
            return;
        }
        $this->purge([$toId]);
        $epoch = CollabEpoch::query()->find($fromId);
        if ($epoch === null) {
            return;
        }
        $disk = $this->storage->data();
        foreach (CollabUpdateLogEntry::query()->where('document_id', $fromId)->orderBy('seq')->get() as $row) {
            $key = $this->blobKey($toId, 'log/'.$row->epoch.'/'.$row->seq, '.u');
            $this->write($key, (string) $disk->get((string) $row->blob_key));
            $copy = $row->replicate();
            $copy->fill(['document_id' => $toId, 'blob_key' => $key, 'calendar_object_id' => $calendarObjectId]);
            $copy->save();
        }
        foreach (CollabEpochArchive::query()->where('document_id', $fromId)->get() as $row) {
            $key = $this->blobKey($toId, 'archive/'.$row->epoch, '.a');
            $this->write($key, (string) $disk->get((string) $row->blob_key));
            $copy = $row->replicate();
            $copy->fill(['document_id' => $toId, 'blob_key' => $key, 'calendar_object_id' => $calendarObjectId]);
            $copy->save();
        }
        $copy = $epoch->replicate();
        $copy->fill(['document_id' => $toId, 'calendar_object_id' => $calendarObjectId]);
        $copy->save();
    }

    /** Re-key the whole log onto another document id. Blob keys stay; rows decide. */
    public function move(string $fromId, string $toId): void
    {
        self::assertDocumentId($toId);
        if ($fromId === $toId || CollabEpoch::query()->find($fromId) === null) {
            return;
        }
        $this->purge([$toId]);
        CollabUpdateLogEntry::query()->where('document_id', $fromId)->update(['document_id' => $toId]);
        CollabEpochArchive::query()->where('document_id', $fromId)->update(['document_id' => $toId]);
        CollabEpoch::query()->where('document_id', $fromId)->update(['document_id' => $toId]);
    }

    /** True when the document has an epoch row (it was folded, appended or compacted at least once). */
    public function exists(string $documentId): bool
    {
        return CollabEpoch::query()->whereKey($documentId)->exists();
    }

    /**
     * Drop every row and blob of these documents.
     *
     * @param  list<string>  $documentIds
     */
    public function purge(array $documentIds): void
    {
        if ($documentIds === []) {
            return;
        }
        $keys = [
            ...CollabUpdateLogEntry::query()->whereIn('document_id', $documentIds)->pluck('blob_key')->all(),
            ...CollabEpochArchive::query()->whereIn('document_id', $documentIds)->pluck('blob_key')->all(),
        ];
        CollabUpdateLogEntry::query()->whereIn('document_id', $documentIds)->delete();
        CollabEpochArchive::query()->whereIn('document_id', $documentIds)->delete();
        CollabEpoch::query()->whereIn('document_id', $documentIds)->delete();
        $this->deleteBlobs($keys);
    }

    /**
     * Nightly: delete archives outside the newest 3 of their document that
     * are also older than 30 days, then blobs no row names (a write that
     * failed half way, or rows a cascade dropped with a note or task).
     *
     * @return int archives deleted
     */
    public function prune(): int
    {
        $cutoff = now()->subDays(self::ARCHIVE_MIN_AGE_DAYS);
        $documents = CollabEpochArchive::query()
            ->where('created_at', '<', $cutoff)
            ->distinct()
            ->pluck('document_id')
            ->all();
        $deleted = 0;
        foreach ($documents as $documentId) {
            $expired = CollabEpochArchive::query()
                ->where('document_id', $documentId)
                ->orderByDesc('created_at')
                ->orderByDesc('id')
                ->skip(self::KEEP_ARCHIVES)
                ->take(PHP_INT_MAX)
                ->get()
                ->filter(static fn (CollabEpochArchive $row): bool => $row->created_at !== null && $row->created_at->lt($cutoff));
            if ($expired->isEmpty()) {
                continue;
            }
            CollabEpochArchive::query()->whereKey($expired->modelKeys())->delete();
            $this->deleteBlobs($expired->pluck('blob_key')->all());
            $deleted += $expired->count();
        }
        $this->sweepOrphanBlobs();

        return $deleted;
    }

    private function sweepOrphanBlobs(): void
    {
        $disk = $this->storage->data();
        if (! $disk->directoryExists('collab')) {
            return;
        }
        $cutoff = now()->subDay()->getTimestamp();
        foreach (array_chunk($disk->allFiles('collab'), 500) as $keys) {
            $named = [
                ...CollabUpdateLogEntry::query()->whereIn('blob_key', $keys)->pluck('blob_key')->all(),
                ...CollabEpochArchive::query()->whereIn('blob_key', $keys)->pluck('blob_key')->all(),
            ];
            // A blob younger than a day may belong to a write still in flight.
            $orphans = array_filter(
                array_diff($keys, $named),
                static fn (string $key): bool => $disk->lastModified($key) < $cutoff,
            );
            $this->deleteBlobs(array_values($orphans));
        }
    }

    private function dropEntries(string $documentId, string $epoch, int $throughSeq): void
    {
        $rows = CollabUpdateLogEntry::query()
            ->where('document_id', $documentId)
            ->where('epoch', $epoch)
            ->where('seq', '<=', $throughSeq)
            ->get(['id', 'blob_key']);
        if ($rows->isEmpty()) {
            return;
        }
        // The blobs stay: if the caller's write fails after this, its rollback restores rows that still name them. The nightly sweep removes unnamed blobs.
        CollabUpdateLogEntry::query()->whereKey($rows->modelKeys())->delete();
    }

    /**
     * @param  array<string, mixed>  $columns
     */
    private function saveEpoch(string $documentId, array $columns, ?int $calendarObjectId): void
    {
        CollabEpoch::query()->updateOrCreate(
            ['document_id' => $documentId],
            [...$columns, 'calendar_object_id' => $calendarObjectId],
        );
    }

    /** A fresh key per write: a retried or copied write never lands on a blob another row names. */
    private function blobKey(string $documentId, string $stem, string $suffix): string
    {
        return 'collab/'.$documentId.'/'.$stem.'-'.bin2hex(random_bytes(6)).$suffix;
    }

    private function write(string $key, string $bytes): void
    {
        if (! $this->storage->data()->put($key, $bytes)) {
            throw new \RuntimeException('Could not write a collab log blob.');
        }
    }

    /** @param  array<mixed>  $keys */
    private function deleteBlobs(array $keys): void
    {
        $disk = $this->storage->data();
        foreach ($keys as $key) {
            try {
                $disk->delete((string) $key);
            } catch (\Throwable $e) {
                Log::error('collab_log_blob_delete_failed', ['key' => $key, 'error' => $e->getMessage()]);
            }
        }
    }

    private static function assertDocumentId(string $documentId): void
    {
        if (preg_match(self::DOCUMENT_ID, $documentId) !== 1) {
            throw new \InvalidArgumentException('Not a collab document id.');
        }
    }
}
