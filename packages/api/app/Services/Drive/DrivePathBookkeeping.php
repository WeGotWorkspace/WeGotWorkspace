<?php

declare(strict_types=1);

namespace App\Services\Drive;

use App\Models\JmapFileNode;
use App\Services\Collab\Log\CollabLogNodes;
use App\Services\Docs\DocsThreadPathSync;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Versions\VersionMoves;
use App\Services\Versions\VersionRecorder;
use App\Services\Versions\WriteActor;
use Illuminate\Support\Facades\Log;

/**
 * Every side effect of a Drive move or delete: node index and Yjs sidecars,
 * version history, doc attachments, stars, share paths and docs threads.
 *
 * Every Drive write surface must call this once the change has landed on
 * disk: REST (DriveService), JMAP FileNode/set (FileNodeRelocator) and
 * WebDAV (FileNodeIndexPlugin). WebDAV writes bypass Laravel models, so no
 * model event can do this for them. Add the next move or delete side effect
 * here, never at a call site.
 *
 * Each step is best-effort: the disk change already happened, so a failure
 * never fails the request. It logs at error: the index, sidecars or threads
 * no longer match the disk.
 */
final class DrivePathBookkeeping
{
    public function __construct(
        private readonly FileNodeIndexService $index,
        private readonly DocAttachmentsService $attachments,
        private readonly DriveStarService $stars,
        private readonly DriveShareService $shares,
        private readonly DocsThreadPathSync $threads,
        private readonly VersionMoves $versionMoves,
        private readonly VersionRecorder $versions,
        private readonly CollabLogNodes $collabLogs,
    ) {}

    /**
     * Storage keys, without a leading slash. Returns the moved index node.
     *
     * A save swap is an editor saving a file by renaming it to or from a
     * temporary name. Share paths and threads then stay on the document's
     * path, or the next step of the save (deleting the temporary file) would
     * drop them.
     *
     * A move over an existing file (WebDAV only) or a save swap carries the
     * document's version history to the node now at `$toKey` ({@see VersionMoves}).
     */
    public function afterMove(string $fromKey, string $toKey, bool $saveSwap = false, ?WriteActor $actor = null): ?JmapFileNode
    {
        $fromKey = trim($fromKey, '/');
        $toKey = trim($toKey, '/');

        // #2446: the document a save swap renamed away, read before the version step consumes the ledger.
        $swapped = $saveSwap ? $this->attempt('collab_log_sync_failed', fn (): ?JmapFileNode => $this->versionMoves->swappedDocument($fromKey, $toKey)) : null;
        $afterIndex = $this->attempt(
            'file_version_record_failed',
            fn (): \Closure => $this->versionMoves->afterMove($fromKey, $toKey, $saveSwap, $actor),
        );
        $node = $this->attempt(
            'file_node_index_sync_failed',
            fn (): ?JmapFileNode => $this->index->recordMoveWithSidecar($fromKey, $toKey),
        );
        $this->collabLogs->adoptSwap($swapped, $node, $toKey);
        if ($afterIndex !== null) {
            $this->attempt('file_version_record_failed', fn () => $afterIndex($node));
        }
        $this->attachments->relocateAfterMoveBestEffort($fromKey, $toKey);
        $this->stars->rewritePathPrefix('/'.$fromKey, '/'.$toKey);
        if ($saveSwap) {
            return $node;
        }
        $this->attempt(
            'drive_share_move_rewrite_failed',
            fn (): int => $this->shares->rewritePathPrefix('/'.$fromKey, '/'.$toKey),
        );
        $this->attempt(
            'docs_thread_path_sync_failed',
            fn () => $this->threads->retargetPath('/'.$fromKey, '/'.$toKey),
        );

        return $node;
    }

    /**
     * Storage key, without a leading slash. Reads the index before tombstoning
     * it, so call this after the disk delete and before anything else.
     */
    public function afterDelete(string $key): void
    {
        $key = trim($key, '/');

        $docIds = $this->attempt(
            'doc_attachments_sidecar_failed',
            fn (): array => $this->attachments->docNodeIdsForDestroyKey($key),
        ) ?? [];
        $nodeIds = $this->attempt(
            'file_node_index_sync_failed',
            fn (): array => array_map(static fn (JmapFileNode $node): string => (string) $node->node_id, $this->index->liveSelfAndDescendants($key)),
        ) ?? [];
        $this->attempt(
            'file_node_index_sync_failed',
            fn () => $this->index->recordDeleteWithSidecar($key),
        );
        // A hard delete: the history goes too, unless a replace adopts it.
        $this->versions->forgetDocuments($nodeIds);
        $this->collabLogs->forget($nodeIds);
        $this->attempt(
            'docs_thread_path_sync_failed',
            fn () => $this->threads->dropPath('/'.$key),
        );
        $this->stars->deletePathPrefix('/'.$key);
        $this->attachments->destroyDocsBestEffort($docIds);
    }

    /**
     * @template T
     *
     * @param  callable(): T  $operation
     * @return T|null
     */
    private function attempt(string $event, callable $operation): mixed
    {
        try {
            return $operation();
        } catch (\Throwable $e) {
            Log::error($event, ['error' => $e->getMessage()]);

            return null;
        }
    }
}
