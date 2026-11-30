<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\FileVersion;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * The deferred step after a seal (spec § Storage, § Thinning, § Request cost):
 * runs after the response, for one document, in its own lock scope.
 *
 * 1. Raw keyframes below the newest one become reverse deltas against the
 *    next higher `seq`, or settle as deflated keyframes (over the cap, over
 *    8 MiB, or when the deltas since the last keyframe pass half the newest
 *    deflated size). Every delta is applied and hash-checked before it is
 *    stored, so the chain is never invalid.
 * 2. Batch tips older than `PENDING_MERGE_DAYS` become ordinary versions.
 * 3. Thinning folds at most `THIN_BATCH` versions into their older neighbour.
 *
 * Both loops check the clock; what is left runs after the next seal.
 */
final class VersionMaintenance
{
    public function __construct(
        private readonly VersionLocks $locks,
        private readonly VersionStore $store,
        private readonly VersionBlobs $blobs,
        private readonly VersionContent $content,
    ) {}

    public function run(string $documentId): void
    {
        if ($this->locks->heldIds() !== []) {
            // The step runs only after the outermost scope exited (spec § Locking).
            throw new \LogicException('The deferred version step started inside a lock scope.');
        }
        try {
            $this->locks->with([$documentId], function () use ($documentId): void {
                $started = hrtime(true);
                $this->settleKeyframes($documentId, $started);
                $this->expirePendingMerges($documentId);
                $this->thin($documentId, $started);
            });
        } catch (\Throwable $e) {
            Log::error('file_version_maintenance_failed', ['document_id' => $documentId, 'error' => $e->getMessage()]);
        }
    }

    private function settleKeyframes(string $documentId, int $started): void
    {
        $top = $this->store->newestSealed($documentId);
        if ($top === null) {
            return;
        }
        $pending = FileVersion::query()
            ->where('document_id', $documentId)
            ->where('kind', FileVersion::KIND_KEYFRAME)
            ->where('seq', '<', (int) $top->seq)
            ->where('blob_key', 'like', '%'.VersionBlobs::RAW_KEYFRAME)
            ->orderByDesc('seq')
            ->get();
        $topDeflated = null;
        foreach ($pending as $version) {
            if (self::elapsedMs($started) > VersionLimits::DIFF_BUDGET_MS) {
                return;
            }
            $topDeflated ??= strlen((string) gzdeflate($this->content->of($top), 6));
            $this->settle($version, $topDeflated);
        }
    }

    /** Turns a raw keyframe into a delta against its upper neighbour, or settles it as a keyframe. */
    private function settle(FileVersion $version, int $topDeflated): void
    {
        $upper = $this->store->above((string) $version->document_id, (int) $version->seq);
        if ($upper === null) {
            return;
        }
        $content = $this->blobs->readKeyframe((string) $version->blob_key);
        if (! hash_equals($version->content_sha256, hash('sha256', $content))) {
            throw new VersionCorrupt('A raw keyframe does not match its hash.');
        }
        $base = $this->content->of($upper);
        $script = LineDiff::script($base, $content);
        if ($script !== null) {
            $stored = strlen(EditScript::encode($script));
            if ($this->deltaBytesUpTo($upper) + $stored > VersionLimits::KEYFRAME_DELTA_RATIO * $topDeflated) {
                $script = null;
            }
        }
        $this->restore($version, $content, $script, $base);
    }

    /**
     * Writes `$version` as a delta from `$base` (its upper neighbour's content)
     * or, with no script, as a settled keyframe; then drops the old blob. The
     * new blob has a fresh key, so the old one stays readable until the row
     * points at the new one. A folded row is deleted in the same transaction.
     *
     * @param  array<string, mixed>|null  $script
     */
    private function restore(FileVersion $version, string $content, ?array $script, ?string $base, ?FileVersion $folded = null): void
    {
        $fresh = (string) $version->version_id.'-'.Str::ulid();
        $oldBlob = $version->blob_key;
        if ($script !== null && $base !== null) {
            if (! hash_equals($version->content_sha256, hash('sha256', EditScript::apply($base, $script)))) {
                throw new VersionCorrupt('A new delta does not rebuild its version.');
            }
            $blobKey = VersionBlobs::key((string) $version->document_id, $fresh, VersionBlobs::DELTA);
            $version->stored_bytes = $this->blobs->putDelta($blobKey, $script);
            $version->kind = FileVersion::KIND_DELTA;
        } else {
            $blobKey = VersionBlobs::key((string) $version->document_id, $fresh, VersionBlobs::KEYFRAME);
            $version->stored_bytes = $this->blobs->putKeyframe($blobKey, $content);
            $version->kind = FileVersion::KIND_KEYFRAME;
        }
        $version->blob_key = $blobKey;
        $this->commitRow($version, $folded);
        $this->blobs->delete([$oldBlob]);
    }

    /** Saves a re-stored row and deletes the folded row in one transaction. */
    private function commitRow(FileVersion $version, ?FileVersion $folded): void
    {
        DB::connection((new FileVersion)->getConnectionName())->transaction(function () use ($version, $folded): void {
            $version->save();
            if ($folded !== null) {
                FileVersion::query()->whereKey($folded->id)->delete();
            }
        });
    }

    /** Deflated bytes of the deltas from `$version` up to the next keyframe. */
    private function deltaBytesUpTo(FileVersion $version): int
    {
        $sum = 0;
        $rows = FileVersion::query()
            ->where('document_id', $version->document_id)
            ->whereNotNull('seq')
            ->where('seq', '>=', (int) $version->seq)
            ->orderBy('seq')
            ->get(['kind', 'stored_bytes']);
        foreach ($rows as $row) {
            if ($row->kind !== FileVersion::KIND_DELTA) {
                break;
            }
            $sum += (int) $row->stored_bytes;
        }

        return $sum;
    }

    private function expirePendingMerges(string $documentId): void
    {
        FileVersion::query()
            ->where('document_id', $documentId)
            ->where('pending_merge', true)
            ->where('sealed_at', '<', now()->subDays(VersionLimits::PENDING_MERGE_DAYS))
            ->update(['pending_merge' => false]);
    }

    private function thin(string $documentId, int $started): void
    {
        $sealed = FileVersion::query()->where('document_id', $documentId)->whereNotNull('seq')->get();
        $mergeTargets = [];
        foreach (FileVersion::query()->where('document_id', $documentId)->whereNotNull('merge_parent_version_id')->pluck('merge_parent_version_id') as $id) {
            $mergeTargets[(string) $id] = true;
        }
        foreach (VersionThinning::select($sealed, now(), $mergeTargets) as $version) {
            if (self::elapsedMs($started) > 2 * VersionLimits::DIFF_BUDGET_MS) {
                return;
            }
            $this->fold($version->refresh());
        }
    }

    /**
     * Removes a version from the chain. Its lower neighbour, a delta against
     * it, is rebuilt first and re-stored against the upper neighbour (or as
     * the newest keyframe when there is none), so every other version still
     * rebuilds.
     */
    public function fold(FileVersion $version): void
    {
        $documentId = (string) $version->document_id;
        $lower = $this->store->below($documentId, (int) $version->seq);
        $rowDeleted = false;
        if ($lower !== null && $lower->kind === FileVersion::KIND_DELTA) {
            $lowerContent = $this->content->of($lower);
            $upper = $this->store->above($documentId, (int) $version->seq);
            if ($upper === null) {
                $oldBlob = $lower->blob_key;
                $blobKey = VersionBlobs::key($documentId, $lower->version_id.'-'.Str::ulid(), VersionBlobs::RAW_KEYFRAME);
                $lower->stored_bytes = $this->blobs->putRawKeyframe($blobKey, $lowerContent);
                $lower->kind = FileVersion::KIND_KEYFRAME;
                $lower->blob_key = $blobKey;
                $this->commitRow($lower, $version);
                $this->blobs->delete([$oldBlob]);
            } else {
                $base = $this->content->of($upper);
                $this->restore($lower, $lowerContent, LineDiff::script($base, $lowerContent), $base, $version);
            }
            $rowDeleted = true;
        }
        if (! $rowDeleted) {
            FileVersion::query()->whereKey($version->id)->delete();
        }
        $this->blobs->delete([$version->blob_key]);
    }

    private static function elapsedMs(int $started): float
    {
        return (hrtime(true) - $started) / 1e6;
    }
}
