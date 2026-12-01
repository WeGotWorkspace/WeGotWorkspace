<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Exceptions\ApiHttpException;
use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Services\Jmap\Blobs\JmapBlobService;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Stores offline checkpoints (Epic #2399, spec § Offline, § API), all or
 * nothing per request:
 *
 * 1. A retry whose checkpoint ids are all stored returns those versions.
 * 2. The open head is sealed, so the base check sees what the browser saw.
 * 3. The base must exist (`base_missing`) and hash to `baseSha256`
 *    (`base_changed`).
 * 4. Each checkpoint is rebuilt (script on the previous one, or the
 *    caller's own blob), capped at {@see VersionLimits::MAX_DIFF_BYTES} and
 *    checked against its sha256, and written as a raw keyframe.
 * 5. The rows go in below the newest sealed version, which stays the file's
 *    own content, so the drift check and the next write see the file. The
 *    batch tip is kept (`pending_merge`) until a merge link names it.
 *
 * Only two contents are held at a time; the deferred step turns the raw
 * keyframes into deltas.
 */
final class VersionCheckpoints
{
    public function __construct(
        private readonly VersionLocks $locks,
        private readonly VersionStore $store,
        private readonly VersionBlobs $blobs,
        private readonly VersionContent $content,
        private readonly VersionRecorder $recorder,
        private readonly JmapBlobService $jmapBlobs,
    ) {}

    /**
     * Throws {@see CheckpointRebase} when the base is gone or changed.
     *
     * @return list<string> the stored version id of each checkpoint, in order
     */
    public function upload(JmapFileNode $node, string $username, CheckpointBatch $batch): array
    {
        $documentId = (string) $node->node_id;

        return $this->locks->with([$documentId], function () use ($node, $username, $batch, $documentId): array {
            $stored = $this->alreadyStored($documentId, $batch);
            if ($stored !== null) {
                $this->linkMerge($documentId, $batch->mergedInto, end($stored));

                return $stored;
            }
            $this->recorder->sealCurrent($node);
            $base = $this->store->byVersionId($batch->baseVersionId);
            if ($base === null || $base->document_id !== $documentId || $base->isOpen()) {
                throw new CheckpointRebase(CheckpointRebase::BASE_MISSING, $this->store->newestSealed($documentId)?->version_id);
            }
            if (! hash_equals($base->content_sha256, $batch->baseSha256)) {
                throw new CheckpointRebase(CheckpointRebase::BASE_CHANGED, $this->store->newestSealed($documentId)?->version_id);
            }
            try {
                $baseContent = $this->content->of($base);
            } catch (VersionCorrupt) {
                throw new CheckpointRebase(CheckpointRebase::BASE_MISSING, $this->store->newestSealed($documentId)?->version_id);
            }
            $written = $this->writeBlobs($documentId, $username, $batch, $baseContent);
            try {
                $ids = $this->insert($documentId, $username, $base, $batch, $written);
            } catch (\Throwable $e) {
                $this->blobs->delete(array_column($written, 'blobKey'));
                throw $e;
            }
            $this->linkMerge($documentId, $batch->mergedInto, end($ids));
            $this->locks->deferFor($documentId);

            return $ids;
        });
    }

    /**
     * The versions of a retry, or null when none of its checkpoints is
     * stored. Some but not all stored cannot come from one request (all or
     * nothing), so that batch is refused.
     *
     * @return non-empty-list<string>|null
     */
    private function alreadyStored(string $documentId, CheckpointBatch $batch): ?array
    {
        $ids = $batch->checkpointIds();
        $rows = FileVersion::query()
            ->where('document_id', $documentId)
            ->whereIn('client_checkpoint_id', $ids)
            ->pluck('version_id', 'client_checkpoint_id')
            ->all();
        if ($rows === []) {
            return null;
        }
        if (count($rows) !== count($ids)) {
            throw new ApiHttpException(422, 'Some of these checkpoints are stored and some are not.', 'checkpoint_mismatch');
        }

        return array_map(static fn (string $id): string => (string) $rows[$id], $ids);
    }

    /**
     * Rebuilds and writes each checkpoint as a raw keyframe. A failure
     * removes the blobs written so far.
     *
     * @return list<array{blobKey: string, versionId: string, size: int}>
     */
    private function writeBlobs(string $documentId, string $username, CheckpointBatch $batch, string $previous): array
    {
        $written = [];
        try {
            foreach ($batch->checkpoints as $checkpoint) {
                $content = $checkpoint['script'] !== null
                    ? $this->applied($previous, $checkpoint['script'])
                    : $this->blobText($username, (string) $checkpoint['blobId']);
                if (! hash_equals($checkpoint['sha256'], hash('sha256', $content))) {
                    throw new ApiHttpException(422, 'A checkpoint does not match its sha256.', 'checkpoint_mismatch');
                }
                $versionId = VersionRecorder::newId();
                $blobKey = VersionBlobs::key($documentId, $versionId, VersionBlobs::RAW_KEYFRAME);
                $size = $this->blobs->putRawKeyframe($blobKey, $content);
                $written[] = ['blobKey' => $blobKey, 'versionId' => $versionId, 'size' => $size];
                $previous = $content;
            }
        } catch (\Throwable $e) {
            $this->blobs->delete(array_column($written, 'blobKey'));
            throw $e;
        }

        return $written;
    }

    /** @param  array<string, mixed>  $script */
    private function applied(string $previous, array $script): string
    {
        try {
            return EditScript::apply($previous, $script, VersionLimits::MAX_DIFF_BYTES);
        } catch (InvalidEditScript $e) {
            if ($e->isTooLarge()) {
                throw new ApiHttpException(422, 'A checkpoint is larger than '.VersionLimits::MAX_DIFF_BYTES.' bytes.', 'checkpoint_too_large');
            }
            throw new ApiHttpException(400, 'A checkpoint script does not apply: '.$e->getMessage(), 'bad_request');
        }
    }

    /** The caller's own uploaded blob, size-checked before it is read. */
    private function blobText(string $username, string $blobId): string
    {
        $row = $this->jmapBlobs->find($username, $blobId);
        if ($row === null || $row->size_bytes > VersionLimits::MAX_DIFF_BYTES) {
            self::invalidBlob();
        }
        $stream = $this->jmapBlobs->openStream($username, $blobId);
        if ($stream === null) {
            self::invalidBlob();
        }
        try {
            $content = stream_get_contents($stream, VersionLimits::MAX_DIFF_BYTES + 1);
        } finally {
            fclose($stream);
        }
        if (! is_string($content) || strlen($content) > VersionLimits::MAX_DIFF_BYTES || ! VersionableText::isTextBytes($content)) {
            self::invalidBlob();
        }

        return $content;
    }

    /**
     * @param  list<array{blobKey: string, versionId: string, size: int}>  $written
     * @return non-empty-list<string>
     */
    private function insert(string $documentId, string $username, FileVersion $base, CheckpointBatch $batch, array $written): array
    {
        $top = $this->store->newestSealed($documentId);
        if ($top === null) {
            throw new \LogicException('A document with a base version has no sealed version.');
        }
        $this->materializeBelow($documentId, (int) $top->seq);
        $count = count($written);
        $firstSeq = (int) $top->seq;
        $now = now();
        $floor = $base->effective_time ?? $base->sealed_at ?? $now;
        $ids = [];
        DB::connection((new FileVersion)->getConnectionName())->transaction(function () use ($top, $count, $firstSeq, $now, $floor, $documentId, $username, $base, $batch, $written, &$ids): void {
            // The newest sealed version stays on top: it is the file's own content.
            $top->seq = $firstSeq + $count;
            $top->save();
            if ($base->pending_merge) {
                // A later batch continues from this tip; only the newest tip waits for its merge.
                $base->pending_merge = false;
                $base->save();
            }
            $parent = (string) $base->version_id;
            foreach ($batch->checkpoints as $i => $checkpoint) {
                $restoredFrom = $this->restoredFrom($documentId, $checkpoint['restoredFrom']);
                $clientTime = $checkpoint['clientTime'];
                FileVersion::query()->create([
                    'version_id' => $written[$i]['versionId'],
                    'document_id' => $documentId,
                    'parent_version_id' => $parent,
                    'seq' => $firstSeq + $i,
                    'kind' => FileVersion::KIND_KEYFRAME,
                    'blob_key' => $written[$i]['blobKey'],
                    'content_sha256' => $checkpoint['sha256'],
                    'size_bytes' => $written[$i]['size'],
                    'stored_bytes' => $written[$i]['size'],
                    'opened_at' => $clientTime,
                    'last_write_at' => $clientTime,
                    'sealed_at' => $now,
                    'client_time' => $clientTime,
                    'effective_time' => self::clamp($clientTime, $floor, $now),
                    'saved_by' => [$username],
                    'name' => $checkpoint['name'],
                    'label' => $restoredFrom === null ? FileVersion::LABEL_OFFLINE : FileVersion::LABEL_RESTORED_FROM,
                    'restored_from_version_id' => $restoredFrom,
                    'client_checkpoint_id' => $checkpoint['checkpointId'],
                    'pending_merge' => $i === $count - 1,
                ]);
                $parent = $written[$i]['versionId'];
                $ids[] = $parent;
            }
        });
        if ($ids === []) {
            throw new \LogicException('A checkpoint batch stored no version.');
        }

        return $ids;
    }

    /**
     * New rows go right below `$seq`. The version below it may be a delta
     * against the version at `$seq`; it becomes a raw keyframe first, so it
     * still rebuilds once the new rows sit between them.
     */
    private function materializeBelow(string $documentId, int $seq): void
    {
        $lower = $this->store->below($documentId, $seq);
        if ($lower === null || $lower->kind !== FileVersion::KIND_DELTA) {
            return;
        }
        $content = $this->content->of($lower);
        $oldBlob = $lower->blob_key;
        $blobKey = VersionBlobs::freshKey($documentId, (string) $lower->version_id, VersionBlobs::RAW_KEYFRAME);
        $lower->stored_bytes = $this->blobs->putRawKeyframe($blobKey, $content);
        $lower->kind = FileVersion::KIND_KEYFRAME;
        $lower->blob_key = $blobKey;
        $lower->save();
        if ($oldBlob !== $blobKey) {
            $this->blobs->delete([$oldBlob]);
        }
    }

    /**
     * An offline restore names its source. A source that is gone (thinned,
     * or of another document) must not block the upload: the checkpoint is
     * stored as a plain offline version, and the miss is logged.
     */
    private function restoredFrom(string $documentId, ?string $versionId): ?string
    {
        if ($versionId === null) {
            return null;
        }
        $source = $this->store->byVersionId($versionId);
        if ($source !== null && $source->document_id === $documentId) {
            return $versionId;
        }
        Log::warning('file_version_restore_source_missing', ['document_id' => $documentId, 'version_id' => $versionId]);

        return null;
    }

    /**
     * `mergedInto`: a collab save that went before the upload merged these
     * edits. The link goes on it when it is this document's and has none
     * yet; otherwise it is skipped and logged, never dropped silently.
     */
    private function linkMerge(string $documentId, ?string $mergedInto, string $tipVersionId): void
    {
        if ($mergedInto === null) {
            return;
        }
        $target = $this->store->byVersionId($mergedInto);
        if ($target === null || $target->document_id !== $documentId || $target->merge_parent_version_id !== null || $target->version_id === $tipVersionId) {
            if ($target?->merge_parent_version_id !== $tipVersionId) {
                Log::warning('file_version_merge_link_skipped', ['document_id' => $documentId, 'merged_into' => $mergedInto, 'tip' => $tipVersionId]);
            }

            return;
        }
        $target->merge_parent_version_id = $tipVersionId;
        $target->save();
        FileVersion::query()->where('version_id', $tipVersionId)->update(['pending_merge' => false]);
    }

    private static function clamp(Carbon $time, Carbon $floor, Carbon $ceiling): Carbon
    {
        if ($time->lt($floor)) {
            return $floor->copy();
        }

        return $time->gt($ceiling) ? $ceiling->copy() : $time->copy();
    }

    private static function invalidBlob(): never
    {
        throw new ApiHttpException(422, 'A checkpoint blob is not usable text of yours.', 'checkpoint_blob_invalid');
    }
}
