<?php

declare(strict_types=1);

namespace App\Services\Versions;

use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Storage\WgwStorage;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Records versions where Drive content is written (Epic #2399, spec §
 * Recording). Two hooks per write, both under the document's lock:
 *
 * - {@see beforeWrite}, before the bytes change: the drift check, the time
 *   seal of an expired head, a forced seal before an outside overwrite, and
 *   genesis for a file without history. Every seal copies the file, because
 *   the open head's content is the file itself.
 * - {@see afterWrite}, after the bytes and the index row changed: updates the
 *   open head, or opens one. No blob and no diff in the request.
 *
 * Recording never fails a write: both hooks catch, log
 * `file_version_record_failed`, and mark a gap on the last good version.
 * Deltas and thinning run in the deferred step ({@see VersionMaintenance}).
 *
 * A scoped binding: replacements held between a destroy and the create that
 * adopts them live for one request.
 */
final class VersionRecorder
{
    /** `meta` key: the kind of the head's last write. */
    private const META_WRITE_KIND = 'write_kind';

    /** @var array<string, string> storage key → document id waiting for the node that replaces it */
    private array $heldForReplace = [];

    public function __construct(
        private readonly WgwStorage $storage,
        private readonly VersionLocks $locks,
        private readonly VersionStore $store,
        private readonly VersionBlobs $blobs,
        private readonly VersionableText $text,
    ) {}

    /**
     * The pre-write hook. `$label` forces a seal with that label
     * (`before_restore`); an outside write forces `before_overwrite`.
     * Returns the version that now holds the content the write replaces.
     */
    public function beforeWrite(JmapFileNode $node, ?WriteActor $actor, WriteKind $kind, ?string $label = null): ?FileVersion
    {
        if ($node->is_dir || ! $kind->recordsVersion() || ! self::recording()) {
            return null;
        }

        return $this->guarded($node, fn (): ?FileVersion => $this->locks->with(
            [(string) $node->node_id],
            fn (): ?FileVersion => $this->sealBefore($node, $kind, $label),
        ));
    }

    /**
     * The post-write hook. `$sha256` is the hash of the bytes just written;
     * `$content` is passed when the caller holds them, which spares a read.
     */
    public function afterWrite(JmapFileNode $node, ?string $sha256, ?WriteActor $actor, WriteKind $kind, ?string $content = null): ?FileVersion
    {
        if ($node->is_dir || ! $kind->recordsVersion() || ! self::recording()) {
            return null;
        }
        $sha256 ??= $node->hash_pending ? null : $node->content_sha256;
        if ($sha256 === null) {
            return null;
        }

        return $this->guarded($node, function () use ($node, $sha256, $actor, $kind, $content): ?FileVersion {
            $adoptFrom = $this->heldForReplace[(string) $node->storage_key] ?? null;
            $ids = $adoptFrom === null ? [(string) $node->node_id] : [(string) $node->node_id, $adoptFrom];

            return $this->locks->with($ids, function () use ($node, $sha256, $actor, $kind, $content, $adoptFrom): ?FileVersion {
                if ($adoptFrom !== null && $adoptFrom !== (string) $node->node_id) {
                    $this->store->adopt($adoptFrom, (string) $node->node_id, dropTarget: true);
                    unset($this->heldForReplace[(string) $node->storage_key]);
                }

                return $this->recordWritten($node, $sha256, $actor, $kind, $content);
            });
        });
    }

    /**
     * Replace on exists, before the existing node is destroyed: its head gets
     * a forced seal (unless the pre-write hook already sealed it and the new
     * bytes are in place), and its history waits for the node created at the same
     * key, which adopts it ({@see afterWrite}). A hard delete in between
     * leaves it alone ({@see forgetDocuments}).
     */
    public function holdForReplace(JmapFileNode $existing, ?WriteActor $actor, bool $sealFirst): void
    {
        if ($existing->is_dir) {
            return;
        }
        if ($sealFirst) {
            $this->beforeWrite($existing, $actor, WriteKind::Outside);
        }
        $this->heldForReplace[(string) $existing->storage_key] = (string) $existing->node_id;
    }

    /** A long-lived worker starts every request without replacements of the last one. */
    public function forgetHeldReplacements(): void
    {
        $this->heldForReplace = [];
    }

    /**
     * A hard delete that is not adopted: the versions and blobs go too.
     *
     * @param  list<string>  $documentIds
     */
    public function forgetDocuments(array $documentIds): void
    {
        $held = array_values($this->heldForReplace);
        $ids = array_values(array_filter($documentIds, static fn (string $id): bool => ! in_array($id, $held, true)));
        if ($ids === []) {
            return;
        }
        try {
            $this->locks->with($ids, fn (): int => $this->store->deleteDocuments($ids));
        } catch (\Throwable $e) {
            Log::error('file_version_delete_failed', ['documents' => $ids, 'error' => $e->getMessage()]);
        }
    }

    /**
     * Seals the open head now, or labels the newest sealed version when no
     * head is open. For named versions and before a checkpoint upload.
     */
    public function sealCurrent(JmapFileNode $node, ?string $label = null): ?FileVersion
    {
        return $this->locks->with([(string) $node->node_id], fn (): ?FileVersion => $this->sealBefore($node, WriteKind::Collab, $label, force: true));
    }

    /**
     * A read found the open head's file changed outside WGW (its hash no
     * longer matches): the drift is stored as `after_gap` first, as the next
     * write would, so "Current" always reads as recorded text.
     */
    public function settleDrift(JmapFileNode $node): void
    {
        $this->guarded($node, fn (): ?FileVersion => $this->locks->with([(string) $node->node_id], function () use ($node): ?FileVersion {
            $reference = $this->store->current((string) $node->node_id);

            return $reference !== null && $this->drifted($reference, $node) ? $this->sealBefore($node, WriteKind::Collab, null) : null;
        }));
    }

    private function sealBefore(JmapFileNode $node, WriteKind $kind, ?string $label, bool $force = false): ?FileVersion
    {
        $documentId = (string) $node->node_id;
        $head = $this->store->openHead($documentId);
        $newest = $this->store->newestSealed($documentId);
        if ($head === null && $newest === null) {
            return $this->sealFile($node, FileVersion::LABEL_GENESIS, null);
        }
        $reference = $head ?? $newest;
        if ($this->drifted($reference, $node)) {
            if ($newest !== null) {
                $newest->gap_after = true;
                $newest->save();
            }
            if ($head !== null) {
                $head->saved_by = [];
                $head->edited_by = null;

                return $this->sealHead($head, $node, FileVersion::LABEL_AFTER_GAP, replaceLabel: true);
            }

            return $this->sealFile($node, FileVersion::LABEL_AFTER_GAP, $newest);
        }
        $forced = $force || $label !== null || $kind->forcesSeal();
        if ($head !== null) {
            if ($forced) {
                return $this->sealHead($head, $node, $label ?? ($force ? null : FileVersion::LABEL_BEFORE_OVERWRITE));
            }

            // An outside overwrite stays its own version: a collab save does not join its head.
            $afterOutside = $kind === WriteKind::Collab && ($head->meta[self::META_WRITE_KIND] ?? null) === WriteKind::Outside->value;

            return $this->expired($head) || $afterOutside ? $this->sealHead($head, $node, null) : null;
        }
        // No open head here, so a sealed version exists (genesis returned above).
        if ($forced && $label !== null && $newest->label === null) {
            $newest->label = $label;
            $newest->save();
        } elseif ($forced && ! $force && $newest->label === null && $newest->name === null) {
            $newest->label = FileVersion::LABEL_BEFORE_OVERWRITE;
            $newest->save();
        }

        return $newest;
    }

    private function recordWritten(JmapFileNode $node, string $sha256, ?WriteActor $actor, WriteKind $kind, ?string $content): ?FileVersion
    {
        $documentId = (string) $node->node_id;
        $observed = $this->observe((string) $node->storage_key);
        if ($observed === null) {
            return null;
        }
        $head = $this->store->openHead($documentId);
        if ($head !== null && $head->content_sha256 === $sha256) {
            return $this->touchObserved($head, $observed);
        }
        if ($head !== null) {
            if (! $this->isText($node, $content)) {
                // Binary bytes over an open head: the head's text is gone with them.
                $head->delete();
                $this->markGap($documentId);

                return null;
            }
            $head->content_sha256 = $sha256;
            $head->size_bytes = $observed['size'];
            $head->last_write_at = now();
            $head->saved_by = self::withActor($head->saved_by, $actor);
            $head->observed_size = $observed['size'];
            $head->observed_mtime = $observed['mtime'];
            $head->meta = self::withWriteKind($head->meta, $kind);
            $head->save();

            return $head;
        }
        $newest = $this->store->newestSealed($documentId);
        if ($newest !== null && $newest->content_sha256 === $sha256) {
            return $this->touchObserved($newest, $observed);
        }
        if (! $this->isText($node, $content)) {
            return null;
        }

        return FileVersion::query()->create([
            'version_id' => self::newId(),
            'document_id' => $documentId,
            'parent_version_id' => $newest?->version_id,
            'kind' => FileVersion::KIND_OPEN,
            'content_sha256' => $sha256,
            'size_bytes' => $observed['size'],
            'opened_at' => now(),
            'last_write_at' => now(),
            'saved_by' => self::withActor([], $actor),
            'label' => $newest !== null && $newest->gap_after ? FileVersion::LABEL_AFTER_GAP : null,
            'observed_size' => $observed['size'],
            'observed_mtime' => $observed['mtime'],
            'meta' => self::withWriteKind(null, $kind),
        ]);
    }

    /** Copies the file to a new sealed version (genesis, or a drift found with no open head). */
    private function sealFile(JmapFileNode $node, string $label, ?FileVersion $parent): ?FileVersion
    {
        $key = (string) $node->storage_key;
        if (! $this->text->hasTextName($key) || ! $this->storage->files()->fileExists($key)) {
            return null;
        }
        $documentId = (string) $node->node_id;
        $versionId = self::newId();
        $blobKey = VersionBlobs::key($documentId, $versionId, VersionBlobs::RAW_KEYFRAME);
        $copy = $this->blobs->copyFromDrive($key, $blobKey);
        if ($copy === null || ! $copy['text']) {
            return null;
        }
        $now = now();
        $version = FileVersion::query()->create([
            'version_id' => $versionId,
            'document_id' => $documentId,
            'parent_version_id' => $parent?->version_id,
            'seq' => $this->store->nextSeq($documentId),
            'kind' => FileVersion::KIND_KEYFRAME,
            'blob_key' => $blobKey,
            'content_sha256' => $copy['sha256'],
            'size_bytes' => $copy['size'],
            'stored_bytes' => $copy['size'],
            'opened_at' => $now,
            'last_write_at' => $now,
            'sealed_at' => $now,
            'effective_time' => $now,
            'saved_by' => [],
            'label' => $label,
            'observed_size' => $copy['size'],
            'observed_mtime' => $this->observe($key)['mtime'] ?? null,
        ]);
        $this->locks->deferFor($documentId);

        return $version;
    }

    private function sealHead(FileVersion $head, JmapFileNode $node, ?string $label, bool $replaceLabel = false): ?FileVersion
    {
        $key = (string) $node->storage_key;
        $blobKey = VersionBlobs::key((string) $head->document_id, (string) $head->version_id, VersionBlobs::RAW_KEYFRAME);
        $copy = $this->text->hasTextName($key) ? $this->blobs->copyFromDrive($key, $blobKey) : null;
        if ($copy === null || ! $copy['text']) {
            // The file is gone or no longer text: the head's content is lost with it.
            $head->delete();
            $this->markGap((string) $head->document_id);

            return null;
        }
        $now = now();
        $head->kind = FileVersion::KIND_KEYFRAME;
        $head->seq = $this->store->nextSeq((string) $head->document_id);
        $head->blob_key = $blobKey;
        $head->content_sha256 = $copy['sha256'];
        $head->size_bytes = $copy['size'];
        $head->stored_bytes = $copy['size'];
        $head->sealed_at = $now;
        $head->effective_time = $now;
        $head->label = $replaceLabel ? $label : ($head->label ?? $label);
        $head->observed_size = $copy['size'];
        $head->observed_mtime = $this->observe($key)['mtime'] ?? null;
        $head->save();
        $this->locks->deferFor((string) $head->document_id);

        return $head;
    }

    /**
     * The drift check: the index hash first; the bytes are hashed only when
     * the file's size or mtime differs from what the version observed.
     */
    private function drifted(FileVersion $reference, JmapFileNode $node): bool
    {
        if (! $node->hash_pending && $node->content_sha256 !== null && $node->content_sha256 !== $reference->content_sha256) {
            return true;
        }
        $key = (string) $node->storage_key;
        $observed = $this->observe($key);
        if ($observed === null) {
            return false;
        }
        if ($observed['size'] === $reference->observed_size && $observed['mtime'] === $reference->observed_mtime) {
            return false;
        }
        $stream = $this->storage->files()->readStream($key);
        if (! is_resource($stream)) {
            return false;
        }
        try {
            $hash = hash_init('sha256');
            hash_update_stream($hash, $stream);
            $drifted = hash_final($hash) !== $reference->content_sha256;
        } finally {
            fclose($stream);
        }
        if (! $drifted) {
            $this->touchObserved($reference, $observed);
        }

        return $drifted;
    }

    private function expired(FileVersion $head): bool
    {
        $now = now();

        return ($head->opened_at !== null && $head->opened_at->copy()->addSeconds(VersionLimits::HEAD_WINDOW_S)->lte($now))
            || ($head->last_write_at !== null && $head->last_write_at->copy()->addSeconds(VersionLimits::HEAD_IDLE_S)->lte($now));
    }

    private function isText(JmapFileNode $node, ?string $content): bool
    {
        $key = (string) $node->storage_key;
        if (! $this->text->hasTextName($key)) {
            return false;
        }

        return $content !== null
            ? VersionableText::isTextBytes($content)
            : $this->text->isTextFile($this->storage->files(), $key);
    }

    /** @return array{size: int, mtime: int}|null */
    private function observe(string $key): ?array
    {
        $disk = $this->storage->files();
        if (! $disk->fileExists($key)) {
            return null;
        }

        return ['size' => (int) $disk->size($key), 'mtime' => (int) $disk->lastModified($key)];
    }

    /** @param  array{size: int, mtime: int}  $observed */
    private function touchObserved(FileVersion $version, array $observed): FileVersion
    {
        if ($version->observed_size !== $observed['size'] || $version->observed_mtime !== $observed['mtime']) {
            $version->observed_size = $observed['size'];
            $version->observed_mtime = $observed['mtime'];
            $version->save();
        }

        return $version;
    }

    /**
     * @template T
     *
     * @param  callable(): T  $fn
     * @return T|null
     */
    private function guarded(JmapFileNode $node, callable $fn): mixed
    {
        try {
            return $fn();
        } catch (\Throwable $e) {
            Log::error('file_version_record_failed', ['node_id' => (string) $node->node_id, 'error' => $e->getMessage()]);
            try {
                $this->markGap((string) $node->node_id);
            } catch (\Throwable) {
                // The gap mark is best effort too; the log line above is the record.
            }

            return null;
        }
    }

    /**
     * The next recorded version is labelled `after_gap`: a head still open
     * now holds only what comes after the gap.
     */
    private function markGap(string $documentId): void
    {
        $head = $this->store->openHead($documentId);
        $last = $this->store->newestSealed($documentId) ?? $head;
        if ($last !== null && ! $last->gap_after) {
            $last->gap_after = true;
            $last->save();
        }
        if ($head !== null && $head !== $last && $head->label !== FileVersion::LABEL_AFTER_GAP) {
            $head->label = FileVersion::LABEL_AFTER_GAP;
            $head->save();
        }
    }

    /**
     * @param  list<string>|null  $ids
     * @return list<string>
     */
    private static function withActor(?array $ids, ?WriteActor $actor): array
    {
        $ids ??= [];
        if ($actor !== null && ! in_array($actor->principalId, $ids, true)) {
            $ids[] = $actor->principalId;
        }

        return $ids;
    }

    /**
     * @param  array<string, mixed>|null  $meta
     * @return array<string, mixed>
     */
    private static function withWriteKind(?array $meta, WriteKind $kind): array
    {
        return [...($meta ?? []), self::META_WRITE_KIND => $kind->value];
    }

    public static function recording(): bool
    {
        return (bool) config('wgw.versions.record', true);
    }

    public static function newId(): string
    {
        return strtoupper((string) Str::ulid());
    }
}
